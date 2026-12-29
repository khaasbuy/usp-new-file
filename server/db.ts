import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SQLiteDatabase = DatabaseSync;

function resolveDefaultDbPath(): string {
  if (process.env.DB_PATH) {
    return path.resolve(process.cwd(), process.env.DB_PATH);
  }
  const rootDb = path.resolve(process.cwd(), 'database.db');
  if (fs.existsSync(rootDb)) {
    return rootDb;
  }
  return path.resolve(process.cwd(), 'data/usprintings.sqlite');
}

export const DB_PATH = resolveDefaultDbPath();
export const BACKUP_DIR = path.resolve(path.dirname(DB_PATH), 'backups');

let dbInstance: SQLiteDatabase | null = null;

export function getDb(): SQLiteDatabase {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  initializeSchema(db);
  migrateSchema(db);
  dbInstance = db;
  return db;
}

export function withTransaction<T>(fn: (db: SQLiteDatabase) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
  }
}

export function getDbFileSize(): number {
  let total = 0;
  try {
    total += fs.statSync(DB_PATH).size;
  } catch {
    // ignore missing file
  }
  try {
    total += fs.statSync(`${DB_PATH}-wal`).size;
  } catch {
    // ignore missing wal
  }
  return total;
}

export function verifyLiveDatabaseIntegrity(): { ok: boolean; status: string; checked_at: string; size_bytes: number } {
  const db = getDb();
  const row = db.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
  const status = String(row?.integrity_check || 'unknown');
  return {
    ok: status === 'ok',
    status,
    checked_at: new Date().toISOString(),
    size_bytes: getDbFileSize(),
  };
}

export function verifyBackupFile(filePath: string): {
  ok: boolean;
  status: string;
  size_bytes: number;
  tables: string[];
  counts: Record<string, number>;
} {
  if (!fs.existsSync(filePath)) {
    throw new Error('Backup file not found.');
  }
  const size_bytes = fs.statSync(filePath).size;
  const header = Buffer.alloc(16);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
    return { ok: false, status: 'Invalid SQLite file header', size_bytes, tables: [], counts: {} };
  }

  const checkDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const ic = checkDb.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
    const status = String(ic?.integrity_check || 'unknown');
    const tableRows = checkDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`)
      .all();
    const tables = tableRows.map((r) => String(r.name));
    const required = ['users', 'customers', 'job_orders', 'invoices', 'payments', 'company_settings'];
    const missing = required.filter((t) => !tables.includes(t));
    if (status !== 'ok' || missing.length > 0) {
      return {
        ok: false,
        status: status !== 'ok' ? status : `Missing required tables: ${missing.join(', ')}`,
        size_bytes,
        tables,
        counts: {},
      };
    }
    const counts: Record<string, number> = {};
    for (const t of ['customers', 'job_orders', 'invoices', 'payments', 'expenses', 'suppliers', 'employees', 'users']) {
      if (tables.includes(t)) {
        const c = checkDb.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).get() as { cnt?: number } | undefined;
        counts[t] = Number(c?.cnt ?? 0);
      }
    }
    return { ok: true, status: 'ok', size_bytes, tables, counts };
  } finally {
    checkDb.close();
  }
}

function addColumnIfMissing(db: SQLiteDatabase, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = cols.some((c) => String(c.name) === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function initializeSchema(db: SQLiteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      module TEXT NOT NULL,
      label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id INTEGER NOT NULL,
      permission_id INTEGER NOT NULL,
      PRIMARY KEY (role_id, permission_id),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role_id INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (role_id) REFERENCES roles(id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS company_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      company_name TEXT NOT NULL DEFAULT '',
      mobile TEXT NOT NULL,
      whatsapp TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      customer_type TEXT NOT NULL DEFAULT 'Commercial',
      opening_balance REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      registration_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_company ON customers(company_name);
    CREATE INDEX IF NOT EXISTS idx_customers_mobile ON customers(mobile);
    CREATE INDEX IF NOT EXISTS idx_customers_active ON customers(is_active);

    CREATE TABLE IF NOT EXISTS machine_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS machines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER,
      model TEXT NOT NULL DEFAULT '',
      capacity TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Operational',
      assigned_operator TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES machine_categories(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER,
      unit TEXT NOT NULL DEFAULT 'pcs',
      base_rate REAL NOT NULL DEFAULT 0,
      default_paper_type TEXT NOT NULL DEFAULT '',
      default_gsm TEXT NOT NULL DEFAULT '',
      default_paper_size TEXT NOT NULL DEFAULT '',
      default_colour TEXT NOT NULL DEFAULT '',
      default_finishing TEXT NOT NULL DEFAULT '',
      default_printing_sides TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      extra_fields_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES product_categories(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS paper_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS gsm_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      gsm_value INTEGER NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS paper_sizes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      dimensions TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS printing_colours (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS finishing_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      base_rate REAL NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_methods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS job_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      product_id INTEGER,
      product_category TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL,
      paper_type TEXT NOT NULL DEFAULT '',
      gsm TEXT NOT NULL DEFAULT '',
      paper_size TEXT NOT NULL DEFAULT '',
      colour TEXT NOT NULL DEFAULT '',
      printing_sides TEXT NOT NULL DEFAULT '',
      custom_width TEXT NOT NULL DEFAULT '',
      custom_height TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'pcs',
      finishing TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      advance_received REAL NOT NULL DEFAULT 0,
      remaining_balance REAL NOT NULL DEFAULT 0,
      machine_id INTEGER,
      assigned_operator TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending',
      priority TEXT NOT NULL DEFAULT 'Normal',
      order_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_job_orders_customer ON job_orders(customer_id);
    CREATE INDEX IF NOT EXISTS idx_job_orders_status ON job_orders(status);
    CREATE INDEX IF NOT EXISTS idx_job_orders_date ON job_orders(order_date);

    CREATE TABLE IF NOT EXISTS job_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_order_id INTEGER NOT NULL,
      product_id INTEGER,
      product_category TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      custom_width TEXT NOT NULL DEFAULT '',
      custom_height TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'pcs',
      paper_type TEXT NOT NULL DEFAULT '',
      gsm TEXT NOT NULL DEFAULT '',
      paper_size TEXT NOT NULL DEFAULT '',
      printing_colours TEXT NOT NULL DEFAULT '',
      printing_sides TEXT NOT NULL DEFAULT '',
      machine_id INTEGER,
      machine_name TEXT NOT NULL DEFAULT '',
      finishing TEXT NOT NULL DEFAULT '',
      special_instructions TEXT NOT NULL DEFAULT '',
      unit_rate REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      extra_fields_json TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_job_order_items_order ON job_order_items(job_order_id);

    CREATE TABLE IF NOT EXISTS machine_slips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slip_number TEXT NOT NULL UNIQUE,
      job_order_id INTEGER NOT NULL,
      machine_id INTEGER,
      machine_name TEXT NOT NULL DEFAULT '',
      operator_name TEXT NOT NULL DEFAULT '',
      slip_date TEXT NOT NULL,
      production_notes TEXT NOT NULL DEFAULT '',
      reprint_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE RESTRICT,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_machine_slips_order ON machine_slips(job_order_id);

    CREATE TABLE IF NOT EXISTS production_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_order_id INTEGER NOT NULL,
      previous_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL,
      machine_id INTEGER,
      machine_name TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT 'system',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_production_history_order ON production_history(job_order_id);

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      job_order_id INTEGER,
      invoice_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Unpaid',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date);
    CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      product_id INTEGER,
      product_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'pcs',
      unit_rate REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      invoice_id INTEGER,
      job_order_id INTEGER,
      payment_type TEXT NOT NULL DEFAULT 'Payment',
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT 'Bank Transfer',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id);
    CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
    CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);

    CREATE TABLE IF NOT EXISTS ledger_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      adjustment_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      adjustment_date TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('Debit', 'Credit')),
      amount REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_adj_customer ON ledger_adjustments(customer_id);

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_number TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      vendor TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      expense_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
    CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category);

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      company_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Paper & Board',
      address TEXT NOT NULL DEFAULT '',
      opening_balance REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL,
      item_description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_cost REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      remaining_amount REAL NOT NULL DEFAULT 0,
      purchase_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Received',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL,
      purchase_id INTEGER,
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT 'Bank Transfer',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT,
      FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      designation TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT 'Production',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      monthly_salary REAL NOT NULL DEFAULT 0,
      salary_type TEXT NOT NULL DEFAULT 'Monthly',
      emergency_contact TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      joining_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS salary_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      month_label TEXT NOT NULL,
      base_salary REAL NOT NULL DEFAULT 0,
      advance_amount REAL NOT NULL DEFAULT 0,
      deductions REAL NOT NULL DEFAULT 0,
      bonus REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL,
      remaining_salary REAL NOT NULL DEFAULT 0,
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'Bank Transfer',
      status TEXT NOT NULL DEFAULT 'Paid',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL UNIQUE,
      size_bytes INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS document_sequences (
      seq_key TEXT PRIMARY KEY,
      prefix TEXT NOT NULL,
      padding INTEGER NOT NULL DEFAULT 4,
      separator TEXT NOT NULL DEFAULT '-',
      include_year INTEGER NOT NULL DEFAULT 0,
      last_value INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS custom_production_fields (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL UNIQUE COLLATE NOCASE,
      field_type TEXT NOT NULL DEFAULT 'text',
      placeholder TEXT NOT NULL DEFAULT '',
      options_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_job_orders_order_no ON job_orders(order_number);
    CREATE INDEX IF NOT EXISTS idx_invoices_invoice_no ON invoices(invoice_number);
    CREATE INDEX IF NOT EXISTS idx_payments_receipt_no ON payments(receipt_number);
    CREATE INDEX IF NOT EXISTS idx_machine_slips_slip_no ON machine_slips(slip_number);
    CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(purchase_date);
    CREATE INDEX IF NOT EXISTS idx_salary_payments_emp ON salary_payments(employee_id);
    CREATE INDEX IF NOT EXISTS idx_salary_payments_date ON salary_payments(payment_date);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
  `);
}

/**
 * Safely migrates existing Part 1 SQLite databases in-place without losing any records.
 */
function migrateSchema(db: SQLiteDatabase): void {
  // Machines
  addColumnIfMissing(db, 'machines', 'assigned_operator', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'machines', 'notes', `TEXT NOT NULL DEFAULT ''`);

  // Products
  addColumnIfMissing(db, 'products', 'default_paper_type', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_gsm', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_paper_size', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_colour', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_finishing', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_printing_sides', `TEXT NOT NULL DEFAULT ''`);

  // Job Orders
  addColumnIfMissing(db, 'job_orders', 'product_category', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'printing_sides', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'custom_width', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'custom_height', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'unit', `TEXT NOT NULL DEFAULT 'pcs'`);
  addColumnIfMissing(db, 'job_orders', 'subtotal', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'discount_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'advance_received', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'remaining_balance', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'machine_id', `INTEGER`);
  addColumnIfMissing(db, 'job_orders', 'assigned_operator', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_order_items', 'extra_fields_json', `TEXT NOT NULL DEFAULT '[]'`);
  addColumnIfMissing(db, 'products', 'extra_fields_json', `TEXT NOT NULL DEFAULT '[]'`);

  // Payments — central link to Job Orders & payment type (Advance / Payment)
  addColumnIfMissing(db, 'payments', 'job_order_id', `INTEGER REFERENCES job_orders(id) ON DELETE SET NULL`);
  addColumnIfMissing(db, 'payments', 'payment_type', `TEXT NOT NULL DEFAULT 'Payment'`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_payments_job_order ON payments(job_order_id);
  `);

  // Suppliers & Purchases
  addColumnIfMissing(db, 'suppliers', 'notes', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'purchases', 'paid_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'purchases', 'remaining_amount', `REAL NOT NULL DEFAULT 0`);

  // Employees & Salaries
  addColumnIfMissing(db, 'employees', 'address', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'salary_type', `TEXT NOT NULL DEFAULT 'Monthly'`);
  addColumnIfMissing(db, 'employees', 'emergency_contact', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'notes', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'salary_payments', 'base_salary', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'advance_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'deductions', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'bonus', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'remaining_salary', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'payment_method', `TEXT NOT NULL DEFAULT 'Bank Transfer'`);

  // Normalize legacy Part 1 status labels to Part 2 exact workflow statuses
  db.exec(`
    UPDATE job_orders SET status = 'Assigned' WHERE status = 'In Pre-Press';
    UPDATE job_orders SET status = 'In Production' WHERE status IN ('Printing', 'Finishing');
    UPDATE job_orders SET status = 'Ready for Delivery' WHERE status = 'Ready';
    UPDATE invoices SET status = 'Partially Paid' WHERE status = 'Partial';
    UPDATE invoices SET status = 'Cancelled' WHERE status = 'Void';
    UPDATE job_orders SET subtotal = total_amount WHERE subtotal = 0 AND total_amount > 0;
    UPDATE job_orders SET remaining_balance = total_amount - advance_received WHERE remaining_balance = 0 AND total_amount > advance_received;
    UPDATE purchases SET remaining_amount = total_amount - paid_amount WHERE remaining_amount = 0 AND total_amount > paid_amount;
    UPDATE salary_payments SET base_salary = amount WHERE base_salary = 0 AND amount > 0;
  `);

  // Backfill unique index safely on salary_payments (employee_id, month_label)
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_salary_unique_emp_month
    ON salary_payments(employee_id, month_label);
  `);
}

export function writeAuditLog(
  user: { id?: number | null; username: string },
  action: string,
  entityType: string,
  entityId: string | number,
  details: string
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(user.id ?? null, user.username, action, entityType, String(entityId), details);
}

export function createDatabaseBackup(createdBy: string, notes = ''): {
  id: number;
  filename: string;
  size_bytes: number;
  created_by: string;
  notes: string;
  created_at: string;
} {
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `usprintings-backup-${stamp}.sqlite`;
  const targetPath = path.resolve(BACKUP_DIR, filename);

  if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
    throw new Error('Invalid backup target path');
  }

  const escapedPath = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);

  const stats = fs.statSync(targetPath);
  const info = db
    .prepare(
      `INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`
    )
    .run(filename, stats.size, createdBy, notes);

  const row = db.prepare(`SELECT * FROM backups WHERE id = ?`).get(Number(info.lastInsertRowid));
  return row as {
    id: number;
    filename: string;
    size_bytes: number;
    created_by: string;
    notes: string;
    created_at: string;
  };
}

export function restoreDatabaseFromBackup(
  sourceFilePath: string,
  restoredBy: string,
  sourceLabel: string
): { safetyBackupFilename: string; restoredTables: number; verificationStatus: string } {
  const verification = verifyBackupFile(sourceFilePath);
  if (!verification.ok) {
    throw new Error(`Backup verification failed: ${verification.status}`);
  }

  // Always create a safety backup of the current live database before overwriting
  const safety = createDatabaseBackup(restoredBy, `Auto safety backup before restoring ${sourceLabel}`);

  // Checkpoint WAL and close active connection cleanly before replacing the database file
  const currentDb = getDb();
  try {
    currentDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // proceed if checkpoint not required
  }
  closeDb();

  // Remove stale WAL/SHM sidecar files before swapping
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${DB_PATH}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.unlinkSync(sidecar);
    }
  }

  // Replace live DB atomically via copy + rename
  const tmpTarget = `${DB_PATH}.restoring`;
  fs.copyFileSync(sourceFilePath, tmpTarget);
  fs.renameSync(tmpTarget, DB_PATH);

  // Reopen, run migrations, record audit entry
  const reopened = getDb();
  const ic = verifyLiveDatabaseIntegrity();
  if (!ic.ok) {
    throw new Error(`Restored database failed integrity check: ${ic.status}`);
  }
  reopened
    .prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'RESTORE', 'Database', ?, ?)`
    )
    .run(restoredBy, sourceLabel, `Restored from ${sourceLabel}. Safety backup saved as ${safety.filename}`);

  return {
    safetyBackupFilename: safety.filename,
    restoredTables: verification.tables.length,
    verificationStatus: ic.status,
  };
}

export function syncDocumentSequences(dbOverride?: SQLiteDatabase): void {
  const db = dbOverride || getDb();
  const specs: Array<{ key: string; settingPrefix: string; defaultPrefix: string; table: string; column: string }> = [
    { key: 'customer', settingPrefix: 'prefix_customer', defaultPrefix: 'CUST', table: 'customers', column: 'customer_code' },
    { key: 'job_order', settingPrefix: 'prefix_job_order', defaultPrefix: 'JO', table: 'job_orders', column: 'order_number' },
    { key: 'invoice', settingPrefix: 'prefix_invoice', defaultPrefix: 'INV', table: 'invoices', column: 'invoice_number' },
    { key: 'machine_slip', settingPrefix: 'prefix_machine_slip', defaultPrefix: 'MS', table: 'machine_slips', column: 'slip_number' },
    { key: 'payment', settingPrefix: 'prefix_payment', defaultPrefix: 'REC', table: 'payments', column: 'receipt_number' },
    { key: 'expense', settingPrefix: 'prefix_expense', defaultPrefix: 'EXP', table: 'expenses', column: 'expense_number' },
    { key: 'purchase', settingPrefix: 'prefix_purchase', defaultPrefix: 'PO', table: 'purchases', column: 'purchase_number' },
    { key: 'supplier', settingPrefix: 'prefix_supplier', defaultPrefix: 'SUP', table: 'suppliers', column: 'supplier_code' },
    { key: 'employee', settingPrefix: 'prefix_employee', defaultPrefix: 'EMP', table: 'employees', column: 'employee_code' },
    { key: 'adjustment', settingPrefix: 'prefix_adjustment', defaultPrefix: 'ADJ', table: 'ledger_adjustments', column: 'adjustment_number' },
    { key: 'supplier_payment', settingPrefix: 'prefix_supplier_payment', defaultPrefix: 'SPY', table: 'supplier_payments', column: 'payment_number' },
  ];

  const getSetting = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = ?`);
  const upsert = db.prepare(`
    INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value)
    VALUES (?, ?, 4, '-', 0, ?)
    ON CONFLICT(seq_key) DO UPDATE SET
      last_value = MAX(document_sequences.last_value, excluded.last_value)
  `);

  for (const s of specs) {
    const prefRow = getSetting.get(s.settingPrefix) as { setting_value?: string } | undefined;
    const prefix = String(prefRow?.setting_value || s.defaultPrefix).trim() || s.defaultPrefix;
    const rows = db.prepare(`SELECT ${s.column} AS code FROM ${s.table}`).all();
    let maxNum = 0;
    for (const r of rows) {
      const m = String(r.code || '').match(/(\d+)$/);
      if (m) {
        const val = parseInt(m[1], 10);
        if (Number.isFinite(val) && val > maxNum) maxNum = val;
      }
    }
    const maxIdRow = db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${s.table}`).get() as { m?: number } | undefined;
    upsert.run(s.key, prefix, Math.max(maxNum, Number(maxIdRow?.m ?? 0)));
  }
}

export function allocateDocumentNumber(
  seqKey: string,
  table: string,
  column: string,
  fallbackPrefix: string,
  dbOverride?: SQLiteDatabase
): string {
  const db = dbOverride || getDb();
  let row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) as
    | { seq_key: string; prefix: string; padding: number; separator: string; include_year: number; last_value: number }
    | undefined;

  if (!row) {
    syncDocumentSequences(db);
    row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) as typeof row;
  }

  const prefix = row?.prefix || fallbackPrefix;
  const padding = Math.max(3, Math.min(8, Number(row?.padding ?? 4)));
  const separator = row?.separator ?? '-';
  const includeYear = Number(row?.include_year ?? 0) === 1;
  const yearPart = includeYear ? `${new Date().getFullYear()}${separator}` : '';

  let nextVal = Number(row?.last_value ?? 0) + 1;
  let candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, '0')}`;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(candidate)) {
    nextVal += 1;
    candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, '0')}`;
  }

  db.prepare(
    `INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(seq_key) DO UPDATE SET last_value = excluded.last_value, updated_at = datetime('now')`
  ).run(seqKey, prefix, padding, separator, includeYear ? 1 : 0, nextVal);

  return candidate;
}
