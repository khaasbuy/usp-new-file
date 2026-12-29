// server.ts
import dotenv from "dotenv";
import fs3 from "node:fs";
import path3 from "node:path";
import express from "express";

// server/db.ts
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
function resolveDefaultDbPath() {
  if (process.env.DB_PATH) {
    return path.resolve(process.cwd(), process.env.DB_PATH);
  }
  const rootDb = path.resolve(process.cwd(), "database.db");
  if (fs.existsSync(rootDb)) {
    return rootDb;
  }
  return path.resolve(process.cwd(), "data/usprintings.sqlite");
}
var DB_PATH = resolveDefaultDbPath();
var BACKUP_DIR = path.resolve(path.dirname(DB_PATH), "backups");
var dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  initializeSchema(db);
  migrateSchema(db);
  dbInstance = db;
  return db;
}
function withTransaction(fn) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn(db);
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}
function closeDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
    }
    dbInstance = null;
  }
}
function getDbFileSize() {
  let total = 0;
  try {
    total += fs.statSync(DB_PATH).size;
  } catch {
  }
  try {
    total += fs.statSync(`${DB_PATH}-wal`).size;
  } catch {
  }
  return total;
}
function verifyLiveDatabaseIntegrity() {
  const db = getDb();
  const row = db.prepare("PRAGMA integrity_check;").get();
  const status = String(row?.integrity_check || "unknown");
  return {
    ok: status === "ok",
    status,
    checked_at: (/* @__PURE__ */ new Date()).toISOString(),
    size_bytes: getDbFileSize()
  };
}
function verifyBackupFile(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error("Backup file not found.");
  }
  const size_bytes = fs.statSync(filePath).size;
  const header = Buffer.alloc(16);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (header.toString("utf8", 0, 15) !== "SQLite format 3") {
    return { ok: false, status: "Invalid SQLite file header", size_bytes, tables: [], counts: {} };
  }
  const checkDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const ic = checkDb.prepare("PRAGMA integrity_check;").get();
    const status = String(ic?.integrity_check || "unknown");
    const tableRows = checkDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`).all();
    const tables = tableRows.map((r) => String(r.name));
    const required = ["users", "customers", "job_orders", "invoices", "payments", "company_settings"];
    const missing = required.filter((t) => !tables.includes(t));
    if (status !== "ok" || missing.length > 0) {
      return {
        ok: false,
        status: status !== "ok" ? status : `Missing required tables: ${missing.join(", ")}`,
        size_bytes,
        tables,
        counts: {}
      };
    }
    const counts = {};
    for (const t of ["customers", "job_orders", "invoices", "payments", "expenses", "suppliers", "employees", "users"]) {
      if (tables.includes(t)) {
        const c = checkDb.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).get();
        counts[t] = Number(c?.cnt ?? 0);
      }
    }
    return { ok: true, status: "ok", size_bytes, tables, counts };
  } finally {
    checkDb.close();
  }
}
function addColumnIfMissing(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = cols.some((c) => String(c.name) === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}
function initializeSchema(db) {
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
function migrateSchema(db) {
  addColumnIfMissing(db, "machines", "assigned_operator", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "machines", "notes", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_paper_type", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_gsm", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_paper_size", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_colour", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_finishing", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_printing_sides", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "product_category", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "printing_sides", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "custom_width", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "custom_height", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "unit", `TEXT NOT NULL DEFAULT 'pcs'`);
  addColumnIfMissing(db, "job_orders", "subtotal", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "discount_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "advance_received", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "remaining_balance", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "machine_id", `INTEGER`);
  addColumnIfMissing(db, "job_orders", "assigned_operator", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "payments", "job_order_id", `INTEGER REFERENCES job_orders(id) ON DELETE SET NULL`);
  addColumnIfMissing(db, "payments", "payment_type", `TEXT NOT NULL DEFAULT 'Payment'`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_payments_job_order ON payments(job_order_id);
  `);
  addColumnIfMissing(db, "suppliers", "notes", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "purchases", "paid_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "purchases", "remaining_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "employees", "address", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "salary_type", `TEXT NOT NULL DEFAULT 'Monthly'`);
  addColumnIfMissing(db, "employees", "emergency_contact", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "notes", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "salary_payments", "base_salary", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "advance_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "deductions", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "bonus", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "remaining_salary", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "payment_method", `TEXT NOT NULL DEFAULT 'Bank Transfer'`);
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
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_salary_unique_emp_month
    ON salary_payments(employee_id, month_label);
  `);
}
function writeAuditLog(user, action, entityType, entityId, details) {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(user.id ?? null, user.username, action, entityType, String(entityId), details);
}
function createDatabaseBackup(createdBy, notes = "") {
  const db = getDb();
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const filename = `usprintings-backup-${stamp}.sqlite`;
  const targetPath = path.resolve(BACKUP_DIR, filename);
  if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
    throw new Error("Invalid backup target path");
  }
  const escapedPath = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);
  const stats = fs.statSync(targetPath);
  const info = db.prepare(
    `INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`
  ).run(filename, stats.size, createdBy, notes);
  const row = db.prepare(`SELECT * FROM backups WHERE id = ?`).get(Number(info.lastInsertRowid));
  return row;
}
function restoreDatabaseFromBackup(sourceFilePath, restoredBy, sourceLabel) {
  const verification = verifyBackupFile(sourceFilePath);
  if (!verification.ok) {
    throw new Error(`Backup verification failed: ${verification.status}`);
  }
  const safety = createDatabaseBackup(restoredBy, `Auto safety backup before restoring ${sourceLabel}`);
  const currentDb = getDb();
  try {
    currentDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
  }
  closeDb();
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${DB_PATH}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.unlinkSync(sidecar);
    }
  }
  const tmpTarget = `${DB_PATH}.restoring`;
  fs.copyFileSync(sourceFilePath, tmpTarget);
  fs.renameSync(tmpTarget, DB_PATH);
  const reopened = getDb();
  const ic = verifyLiveDatabaseIntegrity();
  if (!ic.ok) {
    throw new Error(`Restored database failed integrity check: ${ic.status}`);
  }
  reopened.prepare(
    `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'RESTORE', 'Database', ?, ?)`
  ).run(restoredBy, sourceLabel, `Restored from ${sourceLabel}. Safety backup saved as ${safety.filename}`);
  return {
    safetyBackupFilename: safety.filename,
    restoredTables: verification.tables.length,
    verificationStatus: ic.status
  };
}
function syncDocumentSequences(dbOverride) {
  const db = dbOverride || getDb();
  const specs = [
    { key: "customer", settingPrefix: "prefix_customer", defaultPrefix: "CUST", table: "customers", column: "customer_code" },
    { key: "job_order", settingPrefix: "prefix_job_order", defaultPrefix: "JO", table: "job_orders", column: "order_number" },
    { key: "invoice", settingPrefix: "prefix_invoice", defaultPrefix: "INV", table: "invoices", column: "invoice_number" },
    { key: "machine_slip", settingPrefix: "prefix_machine_slip", defaultPrefix: "MS", table: "machine_slips", column: "slip_number" },
    { key: "payment", settingPrefix: "prefix_payment", defaultPrefix: "REC", table: "payments", column: "receipt_number" },
    { key: "expense", settingPrefix: "prefix_expense", defaultPrefix: "EXP", table: "expenses", column: "expense_number" },
    { key: "purchase", settingPrefix: "prefix_purchase", defaultPrefix: "PO", table: "purchases", column: "purchase_number" },
    { key: "supplier", settingPrefix: "prefix_supplier", defaultPrefix: "SUP", table: "suppliers", column: "supplier_code" },
    { key: "employee", settingPrefix: "prefix_employee", defaultPrefix: "EMP", table: "employees", column: "employee_code" },
    { key: "adjustment", settingPrefix: "prefix_adjustment", defaultPrefix: "ADJ", table: "ledger_adjustments", column: "adjustment_number" },
    { key: "supplier_payment", settingPrefix: "prefix_supplier_payment", defaultPrefix: "SPY", table: "supplier_payments", column: "payment_number" }
  ];
  const getSetting = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = ?`);
  const upsert = db.prepare(`
    INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value)
    VALUES (?, ?, 4, '-', 0, ?)
    ON CONFLICT(seq_key) DO UPDATE SET
      last_value = MAX(document_sequences.last_value, excluded.last_value)
  `);
  for (const s of specs) {
    const prefRow = getSetting.get(s.settingPrefix);
    const prefix = String(prefRow?.setting_value || s.defaultPrefix).trim() || s.defaultPrefix;
    const rows = db.prepare(`SELECT ${s.column} AS code FROM ${s.table}`).all();
    let maxNum = 0;
    for (const r of rows) {
      const m = String(r.code || "").match(/(\d+)$/);
      if (m) {
        const val = parseInt(m[1], 10);
        if (Number.isFinite(val) && val > maxNum) maxNum = val;
      }
    }
    const maxIdRow = db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${s.table}`).get();
    upsert.run(s.key, prefix, Math.max(maxNum, Number(maxIdRow?.m ?? 0)));
  }
}
function allocateDocumentNumber(seqKey, table, column, fallbackPrefix, dbOverride) {
  const db = dbOverride || getDb();
  let row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey);
  if (!row) {
    syncDocumentSequences(db);
    row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey);
  }
  const prefix = row?.prefix || fallbackPrefix;
  const padding = Math.max(3, Math.min(8, Number(row?.padding ?? 4)));
  const separator = row?.separator ?? "-";
  const includeYear = Number(row?.include_year ?? 0) === 1;
  const yearPart = includeYear ? `${(/* @__PURE__ */ new Date()).getFullYear()}${separator}` : "";
  let nextVal = Number(row?.last_value ?? 0) + 1;
  let candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, "0")}`;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(candidate)) {
    nextVal += 1;
    candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, "0")}`;
  }
  db.prepare(
    `INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(seq_key) DO UPDATE SET last_value = excluded.last_value, updated_at = datetime('now')`
  ).run(seqKey, prefix, padding, separator, includeYear ? 1 : 0, nextVal);
  return candidate;
}

// server/seed.ts
var DEFAULT_PERMISSIONS = [
  { code: "dashboard.view", module: "Dashboard", label: "View business dashboard & KPIs" },
  { code: "customers.view", module: "Customers", label: "View customers and profiles" },
  { code: "customers.manage", module: "Customers", label: "Add, edit, export & archive customers" },
  { code: "customers.delete", module: "Customers", label: "Delete unlinked customers" },
  { code: "orders.manage", module: "Job Orders", label: "Create and update job orders & slips" },
  { code: "invoices.manage", module: "Invoices", label: "Create and manage invoices" },
  { code: "payments.manage", module: "Payments", label: "Record customer payments & adjustments" },
  { code: "expenses.manage", module: "Expenses", label: "Record expenses, suppliers & purchases" },
  { code: "employees.manage", module: "HR & Payroll", label: "Manage employees and HR records" },
  { code: "salaries.view", module: "HR & Payroll", label: "View & process employee salaries" },
  { code: "reports.view", module: "Reports", label: "View and export financial reports" },
  { code: "settings.manage", module: "Settings", label: "Configure company settings & master data" },
  { code: "backups.manage", module: "Backup & Restore", label: "Create and download database backups" },
  { code: "users.manage", module: "Users & Permissions", label: "Manage user accounts and roles" }
];
var DEFAULT_SETTINGS = {
  company_name: "US PRINTINGS",
  tagline: "Customized Printing Solutions",
  logo_url: "",
  address: "Plot 14-B, Industrial Printing Market, Lahore, Pakistan",
  phone: "+92 42 3578 4410",
  whatsapp: "+92 300 845 2190",
  email: "info@usprintings.com.pk",
  ntn_number: "4182904-6",
  invoice_footer: "Thank you for choosing US Printings. Goods once printed to approved proof cannot be returned.",
  currency: "PKR",
  date_format: "DD MMM YYYY",
  prefix_customer: "CUST",
  prefix_job_order: "JO",
  prefix_invoice: "INV",
  prefix_payment: "REC",
  prefix_expense: "EXP",
  prefix_purchase: "PO",
  prefix_machine_slip: "MS",
  prefix_adjustment: "ADJ",
  prefix_supplier_payment: "SPY",
  theme: "light",
  default_printer: "HP LaserJet Pro M404dn (Office)",
  db_mode: "SQLite Central Service (LAN-Ready)",
  lan_server_port: "3000",
  auto_backup_enabled: "0",
  auto_backup_interval_hours: "24",
  auto_backup_last_run: ""
};
var DEFAULT_EXPENSE_CATEGORIES = [
  ["Raw Materials", "Paper, board, inks, plates, and lamination rolls"],
  ["Utilities", "Electricity, gas, water, and generator fuel"],
  ["Maintenance", "Press servicing, rollers, blankets, and spare parts"],
  ["Salaries", "Staff wages, payroll, and bonuses"],
  ["Rent", "Press floor lease and storage warehouse rent"],
  ["Delivery", "Local cargo, rider dispatch, and freight charges"],
  ["Office & Admin", "Stationery, software, and internet bills"]
];
var DEFAULT_PAYMENT_METHODS = ["Cash", "Bank Transfer", "JazzCash", "Easypaisa", "Cheque", "Online"];
function seedInitialData() {
  const db = getDb();
  withTransaction((tx) => {
    const insertPerm = tx.prepare(
      `INSERT OR IGNORE INTO permissions (code, module, label) VALUES (?, ?, ?)`
    );
    for (const p of DEFAULT_PERMISSIONS) {
      insertPerm.run(p.code, p.module, p.label);
    }
    const insertRole = tx.prepare(
      `INSERT OR IGNORE INTO roles (name, description, is_system) VALUES (?, ?, ?)`
    );
    insertRole.run("Administrator", "Full system access across all ERP modules, settings, backups, and user controls.", 1);
    insertRole.run("Manager", "Supervises operations, customers, job orders, invoices, expenses, staff, and reports.", 1);
    insertRole.run("Accountant", "Manages invoices, payments, customer ledgers, expenses, purchases, salaries, and reports.", 1);
    insertRole.run("Sales & Front Desk", "Manages customers, job orders, invoices, and customer payment intake.", 1);
    insertRole.run("Machine Operator", "Views assigned production jobs, machines, and shop-floor slips without financial data.", 1);
    insertRole.run("Production Operator", "Views job orders, machines, paper specs, machine slips, and updates production stages.", 1);
    insertRole.run("Employee", "Limited self-service access to dashboard and own operational tasks.", 1);
    const allPerms = tx.prepare(`SELECT id, code FROM permissions`).all();
    const permByCode = /* @__PURE__ */ new Map();
    for (const p of allPerms) permByCode.set(String(p.code), Number(p.id));
    const grant = tx.prepare(
      `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`
    );
    const getRoleId = (name) => {
      const row = tx.prepare(`SELECT id FROM roles WHERE name = ?`).get(name);
      return Number(row?.id);
    };
    const adminId = getRoleId("Administrator");
    for (const pid of permByCode.values()) grant.run(adminId, pid);
    const managerId = getRoleId("Manager");
    for (const code of ["dashboard.view", "customers.view", "customers.manage", "orders.manage", "invoices.manage", "payments.manage", "expenses.manage", "employees.manage", "reports.view"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(managerId, pid);
    }
    const accountantId = getRoleId("Accountant");
    for (const code of ["dashboard.view", "customers.view", "invoices.manage", "payments.manage", "expenses.manage", "employees.manage", "salaries.view", "reports.view"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(accountantId, pid);
    }
    const salesId = getRoleId("Sales & Front Desk");
    for (const code of ["dashboard.view", "customers.view", "customers.manage", "orders.manage", "invoices.manage", "payments.manage"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(salesId, pid);
    }
    const machineOpId = getRoleId("Machine Operator");
    for (const code of ["dashboard.view", "orders.manage"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(machineOpId, pid);
    }
    const prodId = getRoleId("Production Operator");
    for (const code of ["dashboard.view", "customers.view", "orders.manage"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(prodId, pid);
    }
    const empId = getRoleId("Employee");
    for (const code of ["dashboard.view"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(empId, pid);
    }
    const insertSetting = tx.prepare(
      `INSERT OR IGNORE INTO company_settings (setting_key, setting_value) VALUES (?, ?)`
    );
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      insertSetting.run(k, v);
    }
    syncDocumentSequences(tx);
    const insertExpCat = tx.prepare(
      `INSERT OR IGNORE INTO expense_categories (name, description) VALUES (?, ?)`
    );
    for (const [name, desc] of DEFAULT_EXPENSE_CATEGORIES) {
      insertExpCat.run(name, desc);
    }
    const insertPayMethod = tx.prepare(
      `INSERT OR IGNORE INTO payment_methods (name) VALUES (?)`
    );
    for (const method of DEFAULT_PAYMENT_METHODS) {
      insertPayMethod.run(method);
    }
    const ensureCount = (table) => Number(tx.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get()?.c ?? 0);
    if (ensureCount("machine_categories") === 0) {
      const mCatStmt = tx.prepare(`INSERT INTO machine_categories (name, description) VALUES (?, ?)`);
      mCatStmt.run("Offset Printing", "Sheet-fed multi-colour commercial offset presses");
      mCatStmt.run("Digital Printing", "Short-run laser and variable data presses");
      mCatStmt.run("Finishing & Binding", "Cutting, lamination, die-cutting, and binding equipment");
      mCatStmt.run("Wide Format", "Flex, vinyl, and banner solvent/UV printers");
    }
    if (ensureCount("product_categories") === 0) {
      const pCatStmt = tx.prepare(`INSERT INTO product_categories (name, description) VALUES (?, ?)`);
      pCatStmt.run("Commercial Print", "Brochures, flyers, catalogues, and letterheads");
      pCatStmt.run("Packaging & Boxes", "Folding cartons, mono cartons, and rigid boxes");
      pCatStmt.run("Corporate Stationery", "Business cards, envelopes, folders, and diaries");
      pCatStmt.run("Books & Publishing", "Annual reports, magazines, calendars, and notebooks");
      pCatStmt.run("Labels & Stickers", "Die-cut product labels, vinyl decals, and barcodes");
    }
    if (ensureCount("paper_types") === 0) {
      const paperStmt = tx.prepare(`INSERT INTO paper_types (name, description) VALUES (?, ?)`);
      for (const [name, desc] of [
        ["Art Paper (Gloss/Matte)", "Coated smooth stock for brochures and catalogues"],
        ["Art Card", "Heavy coated card for covers, folders, and cards"],
        ["Bleach Board (FBB)", "Food & pharma grade folding box board"],
        ["Offset Paper (Woodfree)", "Uncoated bright white writing/letterhead paper"],
        ["Kraft Board", "Natural brown eco-friendly packaging board"],
        ["Sticker Paper (Mirror Coat)", "Adhesive-backed label stock"]
      ]) paperStmt.run(name, desc);
    }
    if (ensureCount("gsm_options") === 0) {
      const gsmStmt = tx.prepare(`INSERT INTO gsm_options (name, gsm_value, description) VALUES (?, ?, ?)`);
      for (const [name, val, desc] of [
        ["80 GSM", 80, "Standard letterhead and inner text pages"],
        ["100 GSM", 100, "Premium stationery and invoice books"],
        ["128 GSM", 128, "Flyers, leaflets, and light brochures"],
        ["150 GSM", 150, "High-grade brochures and magazine spreads"],
        ["250 GSM", 250, "Light box covers and catalogue jackets"],
        ["300 GSM", 300, "Heavy cartons, invitations, and table tents"],
        ["350 GSM", 350, "Premium business cards and presentation folders"]
      ]) gsmStmt.run(name, val, desc);
    }
    if (ensureCount("paper_sizes") === 0) {
      const sizeStmt = tx.prepare(`INSERT INTO paper_sizes (name, dimensions, description) VALUES (?, ?, ?)`);
      for (const [name, dim, desc] of [
        ["A4", "210 \xD7 297 mm", "Standard letterhead and flyer size"],
        ["A3", "297 \xD7 420 mm", "Posters and spread proofs"],
        ["A5", "148 \xD7 210 mm", "Handbills, booklets, and pads"],
        ["20 \xD7 30 in", "508 \xD7 762 mm", "Standard commercial offset sheet"],
        ["23 \xD7 36 in", "584 \xD7 914 mm", "Large press packaging sheet"],
        ["25 \xD7 36 in", "635 \xD7 914 mm", "Extended box & catalogue sheet"]
      ]) sizeStmt.run(name, dim, desc);
    }
    if (ensureCount("printing_colours") === 0) {
      const colStmt = tx.prepare(`INSERT INTO printing_colours (name, description) VALUES (?, ?)`);
      for (const [name, desc] of [
        ["4+4 CMYK (Double Side)", "Full process colour front and back"],
        ["4+0 CMYK (Single Side)", "Full process colour one side only"],
        ["4+4 CMYK + Pantone Spot", "Process colour plus brand spot ink"],
        ["2+0 Two Colour", "Cost-effective corporate stationery run"],
        ["1+1 Black & White", "Single black ink double-sided run"]
      ]) colStmt.run(name, desc);
    }
    if (ensureCount("finishing_options") === 0) {
      const finStmt = tx.prepare(`INSERT INTO finishing_options (name, base_rate, description) VALUES (?, ?, ?)`);
      for (const [name, rate, desc] of [
        ["Matte Lamination", 4.5, "Velvet non-reflective protective film"],
        ["Gloss Lamination", 4, "High-shine moisture-resistant coating"],
        ["Spot UV + Matte", 8, "Raised glossy highlights over matte stock"],
        ["Die-Cutting & Creasing", 3.5, "Custom contour cutting and fold scoring"],
        ["Gold / Silver Foil Stamping", 11, "Metallic hot foil brand accents"],
        ["Perfect Binding", 22, "Glued spine book and catalogue finishing"],
        ["Saddle Stitching", 6.5, "Center-stapled booklet binding"]
      ]) finStmt.run(name, rate, desc);
    }
  });
}

// server/auth.ts
import crypto from "node:crypto";
var SESSION_DURATION_HOURS = 24;
function hashPassword(password, existingSalt) {
  const salt = existingSalt || crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return { hash: derived, salt };
}
function verifyPassword(password, storedHash, salt) {
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(storedHash, "hex");
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}
function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function createSession(userId) {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_HOURS * 60 * 60 * 1e3).toISOString();
  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run((/* @__PURE__ */ new Date()).toISOString());
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`
  ).run(tokenHash, userId, expiresAt);
  return rawToken;
}
function revokeSession(tokenHash) {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}
function revokeUserSessions(userId) {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
}
function loadUserWithPermissions(userId) {
  const db = getDb();
  const userRow = db.prepare(
    `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
              u.is_active, u.last_login_at, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`
  ).get(userId);
  if (!userRow) return null;
  const permRows = db.prepare(
    `SELECT p.code
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?
       ORDER BY p.code ASC`
  ).all(Number(userRow.role_id));
  return {
    id: Number(userRow.id),
    username: String(userRow.username),
    full_name: String(userRow.full_name),
    email: String(userRow.email),
    role_id: Number(userRow.role_id),
    role_name: String(userRow.role_name),
    permissions: permRows.map((p) => String(p.code)),
    is_active: Number(userRow.is_active),
    last_login_at: userRow.last_login_at ? String(userRow.last_login_at) : null,
    created_at: String(userRow.created_at)
  };
}
function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const rawToken = match[1].trim();
  const tokenHash = hashSessionToken(rawToken);
  const db = getDb();
  const session = db.prepare(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`).get(tokenHash);
  if (!session || String(session.expires_at) <= (/* @__PURE__ */ new Date()).toISOString()) {
    if (session) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    }
    res.status(401).json({ error: "Session expired. Please sign in again." });
    return;
  }
  const user = loadUserWithPermissions(Number(session.user_id));
  if (!user || user.is_active !== 1) {
    res.status(403).json({ error: "Account is disabled or unavailable" });
    return;
  }
  req.authUser = user;
  req.sessionTokenHash = tokenHash;
  next();
}
function requirePermission(permissionCode) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (user.role_name === "Administrator" || user.permissions.includes(permissionCode)) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: requires ${permissionCode}` });
  };
}
function requireAnyPermission(permissionCodes) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (user.role_name === "Administrator" || permissionCodes.some((code) => user.permissions.includes(code))) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: requires one of ${permissionCodes.join(", ")}` });
  };
}
function syncEnvAdminAccount() {
  const envPassword = process.env.ADMIN_PASSWORD?.trim();
  if (!envPassword) return;
  const envUsername = (process.env.ADMIN_USERNAME?.trim() || "admin").toLowerCase();
  const db = getDb();
  const adminRole = db.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
  if (!adminRole) return;
  const { hash, salt } = hashPassword(envPassword);
  const existing = db.prepare(`SELECT id FROM users WHERE lower(username) = ?`).get(envUsername);
  if (existing) {
    db.prepare(
      `UPDATE users SET password_hash = ?, password_salt = ?, role_id = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?`
    ).run(hash, salt, Number(adminRole.id), Number(existing.id));
  } else {
    db.prepare(
      `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(envUsername, "System Administrator", "", hash, salt, Number(adminRole.id));
  }
}

// server/routes.ts
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
import { Router } from "express";
import { z as z2 } from "zod";

// server/demoData.ts
import crypto2 from "node:crypto";

// src/lib/erpMath.ts
function calculatePendingBalance(openingBalance, totalInvoiced, totalPaid, debitAdjustments = 0, creditAdjustments = 0) {
  const result = (Number(openingBalance) || 0) + (Number(totalInvoiced) || 0) + (Number(debitAdjustments) || 0) - (Number(creditAdjustments) || 0) - (Number(totalPaid) || 0);
  return Math.round(result * 100) / 100;
}
function calculateProfit(sales, expenses) {
  return Math.round(((Number(sales) || 0) - (Number(expenses) || 0)) * 100) / 100;
}
function deriveInvoiceStatus(totalAmount, paidAmount, cancelled = false) {
  if (cancelled) return "Cancelled";
  const total = Number(totalAmount) || 0;
  const paid = Number(paidAmount) || 0;
  if (total <= 0) return "Paid";
  if (paid >= total - 5e-3) return "Paid";
  if (paid > 0) return "Partially Paid";
  return "Unpaid";
}
function calculateSalaryTotals(input) {
  const base = Math.max(0, Number(input.baseSalary) || 0);
  const bonus = Math.max(0, Number(input.bonus) || 0);
  const advance = Math.max(0, Number(input.advanceAmount) || 0);
  const deductions = Math.max(0, Number(input.deductions) || 0);
  const paid = Math.max(0, Number(input.paidAmount) || 0);
  const netPayable = Math.max(0, Math.round((base + bonus - advance - deductions) * 100) / 100);
  const remainingSalary = Math.max(0, Math.round((netPayable - paid) * 100) / 100);
  let status = "Pending";
  if (netPayable <= 0 || paid >= netPayable - 5e-3) {
    status = "Paid";
  } else if (paid > 0) {
    status = "Partially Paid";
  }
  return { netPayable, remainingSalary, status };
}
function buildCustomerLedger(openingBalance, registrationDate, invoices, payments, adjustments = [], jobOrders = []) {
  const rawEvents = [];
  rawEvents.push({
    id: "opening",
    date: registrationDate || "2026-01-01",
    sortOrder: 0,
    ref_number: "OPEN-BAL",
    entry_type: "Opening Balance",
    description: "Brought forward opening account balance",
    debit: openingBalance > 0 ? openingBalance : 0,
    credit: openingBalance < 0 ? Math.abs(openingBalance) : 0
  });
  for (const jo of jobOrders) {
    if (jo.status === "Cancelled") continue;
    rawEvents.push({
      id: `jo-${jo.id}`,
      date: jo.order_date,
      sortOrder: 1,
      ref_number: jo.order_number,
      entry_type: "Job Order",
      description: `Order booked (memo): ${jo.product_name} \xB7 ${jo.status} (Est. ${jo.total_amount.toLocaleString()})`,
      debit: 0,
      credit: 0,
      is_memo: true
    });
  }
  for (const inv of invoices) {
    if (inv.status === "Cancelled" || inv.status === "Void") continue;
    rawEvents.push({
      id: `inv-${inv.id}`,
      date: inv.invoice_date,
      sortOrder: 2,
      ref_number: inv.invoice_number,
      entry_type: "Invoice",
      description: inv.notes?.trim() ? `Sales invoice \u2014 ${inv.notes.trim()}` : "Sales invoice issued",
      debit: Number(inv.total_amount) || 0,
      credit: 0
    });
  }
  for (const adj of adjustments) {
    const amt = Math.max(0, Number(adj.amount) || 0);
    rawEvents.push({
      id: `adj-${adj.id}`,
      date: adj.adjustment_date,
      sortOrder: 3,
      ref_number: adj.adjustment_number,
      entry_type: adj.type === "Debit" ? "Debit Adjustment" : "Credit Adjustment",
      description: adj.reason?.trim() || `${adj.type} adjustment posted`,
      debit: adj.type === "Debit" ? amt : 0,
      credit: adj.type === "Credit" ? amt : 0
    });
  }
  for (const pay of payments) {
    rawEvents.push({
      id: `pay-${pay.id}`,
      date: pay.payment_date,
      sortOrder: 4,
      ref_number: pay.receipt_number,
      entry_type: "Payment",
      description: `Payment via ${pay.method}${pay.reference_no ? ` (${pay.reference_no})` : ""}`,
      debit: 0,
      credit: Number(pay.amount) || 0
    });
  }
  rawEvents.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.ref_number.localeCompare(b.ref_number);
  });
  let running = 0;
  return rawEvents.map((ev) => {
    running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
    return {
      id: ev.id,
      date: ev.date,
      ref_number: ev.ref_number,
      entry_type: ev.entry_type,
      description: ev.description,
      debit: ev.debit,
      credit: ev.credit,
      balance: running,
      is_memo: ev.is_memo
    };
  });
}
function buildSupplierLedger(openingBalance, createdDate, purchases, payments) {
  const events = [];
  events.push({
    id: "sup-open",
    date: createdDate.slice(0, 10) || "2026-01-01",
    sortOrder: 0,
    ref_number: "OPEN-BAL",
    entry_type: "Opening Balance",
    description: "Brought forward payable balance",
    debit: openingBalance > 0 ? openingBalance : 0,
    credit: openingBalance < 0 ? Math.abs(openingBalance) : 0
  });
  for (const pu of purchases) {
    if (pu.status === "Cancelled") continue;
    events.push({
      id: `pu-${pu.id}`,
      date: pu.purchase_date,
      sortOrder: 1,
      ref_number: pu.purchase_number,
      entry_type: "Purchase",
      description: pu.item_description,
      debit: Number(pu.total_amount) || 0,
      credit: 0
    });
  }
  for (const pay of payments) {
    events.push({
      id: `spay-${pay.id}`,
      date: pay.payment_date,
      sortOrder: 2,
      ref_number: pay.payment_number,
      entry_type: "Payment",
      description: `Paid via ${pay.method}${pay.reference_no ? ` (${pay.reference_no})` : ""}`,
      debit: 0,
      credit: Number(pay.amount) || 0
    });
  }
  events.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.ref_number.localeCompare(b.ref_number);
  });
  let running = 0;
  return events.map((ev) => {
    running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
    return {
      id: ev.id,
      date: ev.date,
      ref_number: ev.ref_number,
      entry_type: ev.entry_type,
      description: ev.description,
      debit: ev.debit,
      credit: ev.credit,
      balance: running
    };
  });
}
function calculateJobOrderTotal(quantity, unitPrice) {
  const q = Math.max(0, Number(quantity) || 0);
  const p = Math.max(0, Number(unitPrice) || 0);
  return Math.round(q * p * 100) / 100;
}
function calculateOrderFinancials(items, discountAmount, advanceReceived) {
  const subtotal = Math.round(
    items.reduce((sum, it) => sum + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100
  ) / 100;
  const discount = Math.max(0, Math.min(subtotal, Number(discountAmount) || 0));
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
  const advance = Math.max(0, Number(advanceReceived) || 0);
  const remaining = Math.round((total - advance) * 100) / 100;
  return { subtotal, discount, total, advance, remaining };
}
function canSafelyDeleteCustomer(linkedCounts) {
  const total = linkedCounts.jobOrders + linkedCounts.invoices + linkedCounts.payments;
  if (total === 0) {
    return { allowed: true, reason: "" };
  }
  const parts = [];
  if (linkedCounts.jobOrders > 0) parts.push(`${linkedCounts.jobOrders} job order(s)`);
  if (linkedCounts.invoices > 0) parts.push(`${linkedCounts.invoices} invoice(s)`);
  if (linkedCounts.payments > 0) parts.push(`${linkedCounts.payments} payment(s)`);
  return {
    allowed: false,
    reason: `Cannot delete customer with linked ${parts.join(", ")}. Mark the customer as Inactive instead to preserve accounting history.`
  };
}

// server/demoData.ts
var DEMO_TRACKED_TABLES = [
  "payments",
  "machine_slips",
  "production_history",
  "invoice_items",
  "invoices",
  "job_order_items",
  "job_orders",
  "supplier_payments",
  "purchases",
  "expenses",
  "salary_payments",
  "employees",
  "suppliers",
  "customers",
  "products",
  "machines"
];
function isoDateDaysAgo(daysAgo) {
  const d = /* @__PURE__ */ new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}
function monthLabelDaysAgo(daysAgo) {
  const d = /* @__PURE__ */ new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toLocaleString("en-US", { month: "long", year: "numeric" });
}
function ensureDemoTrackingTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_records (
      table_name TEXT NOT NULL,
      row_id INTEGER NOT NULL,
      batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (table_name, row_id)
    );
    CREATE INDEX IF NOT EXISTS idx_demo_records_table ON demo_records(table_name);
  `);
}
function tableExists(db, name) {
  const row = db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
  return Boolean(row);
}
function getDemoDataStatus(db = getDb()) {
  ensureDemoTrackingTable(db);
  const counts = {};
  let total = 0;
  for (const tbl of DEMO_TRACKED_TABLES) {
    if (!tableExists(db, tbl)) {
      counts[tbl] = 0;
      continue;
    }
    const row = db.prepare(
      `SELECT COUNT(*) AS c
         FROM demo_records dr
         JOIN ${tbl} t ON t.id = dr.row_id
         WHERE dr.table_name = ?`
    ).get(tbl);
    const c = Number(row?.c ?? 0);
    counts[tbl] = c;
    total += c;
  }
  return {
    loaded: total > 0,
    total_records: total,
    counts
  };
}
function seedDemoData(actorUsername = "system") {
  const db = getDb();
  ensureDemoTrackingTable(db);
  const current = getDemoDataStatus(db);
  if (current.loaded) {
    return { already_loaded: true, batch_id: null, status: current };
  }
  const batchId = `DEMO-${crypto2.randomBytes(4).toString("hex").toUpperCase()}`;
  withTransaction((tx) => {
    ensureDemoTrackingTable(tx);
    const trackStmt = tx.prepare(
      `INSERT OR REPLACE INTO demo_records (table_name, row_id, batch_id) VALUES (?, ?, ?)`
    );
    const track = (table, id) => {
      trackStmt.run(table, id, batchId);
    };
    const getCatId = (table, name) => {
      const r = tx.prepare(`SELECT id FROM ${table} WHERE lower(name) = lower(?) LIMIT 1`).get(name);
      return r ? Number(r.id) : null;
    };
    const machineDefs = [
      { code: "MCH-DEMO-01", name: "Heidelberg Speedmaster XL 75 [DEMO]", cat: "Offset Printing", model: "XL 75-4P", cap: "15,000 sheets/hr", status: "Running", op: "Imran Qureshi" },
      { code: "MCH-DEMO-02", name: "Konica Minolta AccurioPress C4080 [DEMO]", cat: "Digital Printing", model: "C4080", cap: "81 ppm SRA3", status: "Operational", op: "Bilal Ahmed" },
      { code: "MCH-DEMO-03", name: "Polar 115 Guillotine Cutter [DEMO]", cat: "Finishing & Binding", model: "N 115 PLUS", cap: "115 cm width", status: "Operational", op: "Naveed Akhtar" },
      { code: "MCH-DEMO-04", name: "Auto Thermal Laminator 390 [DEMO]", cat: "Finishing & Binding", model: "YDFM-390", cap: "1,200 sheets/hr", status: "Running", op: "Waqas Raza" },
      { code: "MCH-DEMO-05", name: "Heidelberg Die-Cutting Press [DEMO]", cat: "Finishing & Binding", model: "SBB 57x82", cap: "3,500 sheets/hr", status: "Maintenance", op: "Kamran Siddiqui" }
    ];
    const machineIds = [];
    const insMachine = tx.prepare(`
      INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const m of machineDefs) {
      const info = insMachine.run(
        m.code,
        m.name,
        getCatId("machine_categories", m.cat),
        m.model,
        m.cap,
        m.status,
        m.op,
        "DEMO test machine record"
      );
      const id = Number(info.lastInsertRowid);
      machineIds.push(id);
      track("machines", id);
    }
    const productDefs = [
      { code: "PRD-DEMO-01", name: "Visiting Cards [DEMO]", cat: "Corporate Stationery", unit: "pcs", rate: 4.5, paper: "Art Card", gsm: "300 GSM", size: "3.5x2 in", color: "4+4 CMYK", finish: "Matte Lamination", sides: "Double Side" },
      { code: "PRD-DEMO-02", name: "Letterheads [DEMO]", cat: "Corporate Stationery", unit: "pcs", rate: 12, paper: "Offset Paper", gsm: "100 GSM", size: "A4", color: "4+0 CMYK", finish: "Cutting", sides: "Single Side" },
      { code: "PRD-DEMO-03", name: "Envelopes [DEMO]", cat: "Corporate Stationery", unit: "pcs", rate: 18, paper: "Offset Paper", gsm: "120 GSM", size: "DL / 9x4 in", color: "4+0 CMYK", finish: "Die-Cut & Pasting", sides: "Single Side" },
      { code: "PRD-DEMO-04", name: "Brochures [DEMO]", cat: "Commercial Print", unit: "pcs", rate: 32, paper: "Art Paper", gsm: "170 GSM", size: "A4 Tri-Fold", color: "4+4 CMYK", finish: "Creasing & Folding", sides: "Double Side" },
      { code: "PRD-DEMO-05", name: "Flyers [DEMO]", cat: "Commercial Print", unit: "pcs", rate: 8, paper: "Art Paper", gsm: "128 GSM", size: "A5", color: "4+4 CMYK", finish: "Trimming", sides: "Double Side" },
      { code: "PRD-DEMO-06", name: "Stickers [DEMO]", cat: "Labels & Stickers", unit: "pcs", rate: 6.5, paper: "Sticker Paper", gsm: "115 GSM", size: "3x3 in", color: "4+0 CMYK", finish: "Kiss-Cut", sides: "Single Side" },
      { code: "PRD-DEMO-07", name: "Paper Bags [DEMO]", cat: "Packaging & Boxes", unit: "pcs", rate: 65, paper: "Kraft Board", gsm: "250 GSM", size: "10x12x4 in", color: "2+0 Spot", finish: "Rope Handle & Eyelet", sides: "Single Side" },
      { code: "PRD-DEMO-08", name: "Packaging Boxes [DEMO]", cat: "Packaging & Boxes", unit: "pcs", rate: 48, paper: "Box Board", gsm: "350 GSM", size: "6x4x2 in", color: "4+0 CMYK", finish: "Die-Cut & Spot UV", sides: "Single Side" },
      { code: "PRD-DEMO-09", name: "Product Catalogues [DEMO]", cat: "Books & Publishing", unit: "pcs", rate: 145, paper: "Matt Paper", gsm: "150 GSM", size: "A4 (16 Pages)", color: "4+4 CMYK", finish: "Saddle Stitch", sides: "Double Side" },
      { code: "PRD-DEMO-10", name: "Restaurant Menu Cards [DEMO]", cat: "Commercial Print", unit: "pcs", rate: 85, paper: "Art Card", gsm: "350 GSM", size: "A4 Folded", color: "4+4 CMYK", finish: "Gloss Lamination", sides: "Double Side" }
    ];
    const productIds = [];
    const insProduct = tx.prepare(`
      INSERT INTO products (
        code, name, category_id, unit, base_rate, default_paper_type, default_gsm,
        default_paper_size, default_colour, default_finishing, default_printing_sides, description, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const p of productDefs) {
      const info = insProduct.run(
        p.code,
        p.name,
        getCatId("product_categories", p.cat),
        p.unit,
        p.rate,
        p.paper,
        p.gsm,
        p.size,
        p.color,
        p.finish,
        p.sides,
        "DEMO printing product preset"
      );
      const id = Number(info.lastInsertRowid);
      productIds.push(id);
      track("products", id);
    }
    const customerDefs = [
      { code: "CUST-DEMO-01", name: "Tariq Mahmood [DEMO]", company: "Crescent Textiles Ltd", mobile: "0300-4112201", addr: "Gulberg III, Lahore", type: "Corporate", opening: 12e3 },
      { code: "CUST-DEMO-02", name: "Ayesha Siddiqui [DEMO]", company: "MedCore Pharma", mobile: "0301-5223302", addr: "Clifton Block 5, Karachi", type: "Corporate", opening: 0 },
      { code: "CUST-DEMO-03", name: "Usman Farooq [DEMO]", company: "Artisan Bakehouse", mobile: "0321-6334403", addr: "F-7 Markaz, Islamabad", type: "Commercial", opening: 5e3 },
      { code: "CUST-DEMO-04", name: "Sana Khalid [DEMO]", company: "Vertex Marketing Agency", mobile: "0333-7445504", addr: "DHA Phase 5, Lahore", type: "Agency", opening: 0 },
      { code: "CUST-DEMO-05", name: "Hamza Sheikh [DEMO]", company: "Royal Sweets & Bakers", mobile: "0302-8556605", addr: "Model Town, Multan", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-06", name: "Hina Rashid [DEMO]", company: "Noor Cosmetics", mobile: "0312-9667706", addr: "PECHS Block 2, Karachi", type: "Commercial", opening: 8e3 },
      { code: "CUST-DEMO-07", name: "Faisal Nadeem [DEMO]", company: "Horizon Academy", mobile: "0345-1778807", addr: "Saddar, Rawalpindi", type: "Corporate", opening: 0 },
      { code: "CUST-DEMO-08", name: "Zainab Tariq [DEMO]", company: "Olive Tree Bistro", mobile: "0304-2889908", addr: "MM Alam Road, Lahore", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-09", name: "Salman Javed [DEMO]", company: "Nova Electronics", mobile: "0322-3990009", addr: "Hall Road, Lahore", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-10", name: "Maham Riaz [DEMO]", company: "Bloom Floral Studio", mobile: "0331-4001110", addr: "F-10, Islamabad", type: "Walk-in", opening: 0 },
      { code: "CUST-DEMO-11", name: "Adnan Qaiser [DEMO]", company: "Summit Real Estate", mobile: "0305-5112211", addr: "Bahria Town, Rawalpindi", type: "Corporate", opening: 0 },
      { code: "CUST-DEMO-12", name: "Rabia Iqbal [DEMO]", company: "Pulse Fitness Club", mobile: "0313-6223312", addr: "Johar Town, Lahore", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-13", name: "Junaid Anwar [DEMO]", company: "Metro Auto Parts", mobile: "0344-7334413", addr: "Korangi Industrial, Karachi", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-14", name: "Nadia Hassan [DEMO]", company: "Pearl Dental Clinic", mobile: "0306-8445514", addr: "G-9, Islamabad", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-15", name: "Omair Zubair [DEMO]", company: "Spark Events & PR", mobile: "0323-9556615", addr: "Zamzama, Karachi", type: "Agency", opening: 0 }
    ];
    const customerIds = [];
    const insCustomer = tx.prepare(`
      INSERT INTO customers (
        customer_code, name, company_name, mobile, whatsapp, address,
        customer_type, opening_balance, notes, registration_date, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    customerDefs.forEach((c, idx) => {
      const info = insCustomer.run(
        c.code,
        c.name,
        c.company,
        c.mobile,
        c.mobile,
        c.addr,
        c.type,
        c.opening,
        "DEMO customer record for testing only",
        isoDateDaysAgo(160 - idx * 6)
      );
      const id = Number(info.lastInsertRowid);
      customerIds.push(id);
      track("customers", id);
    });
    const supplierDefs = [
      { code: "SUP-DEMO-01", name: "Aslam Pervez [DEMO]", company: "Pak Paper Mills Supply", phone: "0300-1122001", cat: "Paper & Board", addr: "Urdu Bazar, Lahore", opening: 15e3 },
      { code: "SUP-DEMO-02", name: "Shoaib Malik [DEMO]", company: "ColorJet Inks Co.", phone: "0321-2233002", cat: "Inks & Chemicals", addr: "Brandreth Road, Lahore", opening: 0 },
      { code: "SUP-DEMO-03", name: "Rizwan Gill [DEMO]", company: "CTP Plate Works", phone: "0333-3344003", cat: "Pre-Press & Plates", addr: "Royal Park, Lahore", opening: 0 },
      { code: "SUP-DEMO-04", name: "Farhan Butt [DEMO]", company: "Prime Lamination Films", phone: "0301-4455004", cat: "Finishing Supplies", addr: "Shah Alam, Lahore", opening: 6e3 },
      { code: "SUP-DEMO-05", name: "Tahir Hussain [DEMO]", company: "National Kraft Board", phone: "0312-5566005", cat: "Paper & Board", addr: "SITE Area, Karachi", opening: 0 },
      { code: "SUP-DEMO-06", name: "Kashif Mehmood [DEMO]", company: "Eagle Die & Moulds", phone: "0345-6677006", cat: "Finishing Supplies", addr: "Kot Lakhpat, Lahore", opening: 0 },
      { code: "SUP-DEMO-07", name: "Arif Saeed [DEMO]", company: "Glaze UV Varnish Traders", phone: "0302-7788007", cat: "Inks & Chemicals", addr: "Paper Market, Karachi", opening: 0 },
      { code: "SUP-DEMO-08", name: "Zahid Latif [DEMO]", company: "QuickBox Packaging Stock", phone: "0322-8899008", cat: "Packaging Materials", addr: "I-9 Industrial, Islamabad", opening: 0 }
    ];
    const supplierIds = [];
    const insSupplier = tx.prepare(`
      INSERT INTO suppliers (supplier_code, name, company_name, phone, category, address, opening_balance, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const s of supplierDefs) {
      const info = insSupplier.run(
        s.code,
        s.name,
        s.company,
        s.phone,
        s.cat,
        s.addr,
        s.opening,
        "DEMO supplier record for testing only"
      );
      const id = Number(info.lastInsertRowid);
      supplierIds.push(id);
      track("suppliers", id);
    }
    const empDefs = [
      { code: "EMP-DEMO-01", name: "Imran Qureshi [DEMO]", desig: "Offset Press Operator", dept: "Production", phone: "0300-7001001", salary: 75e3, joined: 650 },
      { code: "EMP-DEMO-02", name: "Bilal Ahmed [DEMO]", desig: "Digital Press Operator", dept: "Production", phone: "0301-7001002", salary: 55e3, joined: 520 },
      { code: "EMP-DEMO-03", name: "Sajid Hussain [DEMO]", desig: "Senior Graphic Designer", dept: "Pre-Press", phone: "0321-7001003", salary: 85e3, joined: 700 },
      { code: "EMP-DEMO-04", name: "Naveed Akhtar [DEMO]", desig: "Cutting Machine Operator", dept: "Finishing", phone: "0333-7001004", salary: 42e3, joined: 410 },
      { code: "EMP-DEMO-05", name: "Waqas Raza [DEMO]", desig: "Lamination Operator", dept: "Finishing", phone: "0302-7001005", salary: 38e3, joined: 340 },
      { code: "EMP-DEMO-06", name: "Kamran Siddiqui [DEMO]", desig: "Die-Cutting Specialist", dept: "Finishing", phone: "0312-7001006", salary: 48e3, joined: 480 },
      { code: "EMP-DEMO-07", name: "Amina Noor [DEMO]", desig: "Accounts Officer", dept: "Finance", phone: "0345-7001007", salary: 65e3, joined: 300 },
      { code: "EMP-DEMO-08", name: "Hamad Ali [DEMO]", desig: "Sales Executive", dept: "Sales", phone: "0304-7001008", salary: 6e4, joined: 260 },
      { code: "EMP-DEMO-09", name: "Rashid Khan [DEMO]", desig: "Quality Inspector", dept: "Quality Control", phone: "0322-7001009", salary: 5e4, joined: 290 },
      { code: "EMP-DEMO-10", name: "Irfan Butt [DEMO]", desig: "Dispatch & Delivery Rider", dept: "Logistics", phone: "0331-7001010", salary: 32e3, joined: 180 }
    ];
    const employeeIds = [];
    const insEmp = tx.prepare(`
      INSERT INTO employees (
        employee_code, full_name, designation, department, phone, address,
        monthly_salary, salary_type, emergency_contact, notes, joining_date, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Monthly', '', ?, ?, 1)
    `);
    for (const e of empDefs) {
      const info = insEmp.run(
        e.code,
        e.name,
        e.desig,
        e.dept,
        e.phone,
        "Lahore (DEMO)",
        e.salary,
        "DEMO employee record",
        isoDateDaysAgo(e.joined)
      );
      const id = Number(info.lastInsertRowid);
      employeeIds.push(id);
      track("employees", id);
    }
    const salarySpecs = [
      { empIdx: 0, daysAgo: 35, bonus: 5e3, adv: 1e4, ded: 0, paid: 7e4, method: "Bank Transfer" },
      { empIdx: 1, daysAgo: 35, bonus: 2e3, adv: 0, ded: 1e3, paid: 56e3, method: "Bank Transfer" },
      { empIdx: 2, daysAgo: 34, bonus: 0, adv: 15e3, ded: 0, paid: 7e4, method: "Bank Transfer" },
      { empIdx: 3, daysAgo: 33, bonus: 1500, adv: 5e3, ded: 0, paid: 38500, method: "Cash" },
      { empIdx: 4, daysAgo: 32, bonus: 0, adv: 0, ded: 0, paid: 38e3, method: "Cash" },
      { empIdx: 5, daysAgo: 31, bonus: 3e3, adv: 0, ded: 500, paid: 50500, method: "Bank Transfer" },
      { empIdx: 6, daysAgo: 5, bonus: 0, adv: 0, ded: 0, paid: 65e3, method: "Bank Transfer" },
      { empIdx: 7, daysAgo: 4, bonus: 8e3, adv: 0, ded: 0, paid: 4e4, method: "Bank Transfer" },
      // Partially Paid
      { empIdx: 8, daysAgo: 3, bonus: 0, adv: 1e4, ded: 0, paid: 2e4, method: "JazzCash" },
      // Partially Paid
      { empIdx: 9, daysAgo: 2, bonus: 1e3, adv: 0, ded: 0, paid: 0, method: "Cash" },
      // Pending
      { empIdx: 0, daysAgo: 2, bonus: 0, adv: 5e3, ded: 0, paid: 0, method: "Bank Transfer" },
      // Pending
      { empIdx: 1, daysAgo: 2, bonus: 0, adv: 0, ded: 0, paid: 3e4, method: "Easypaisa" },
      // Partially Paid
      { empIdx: 2, daysAgo: 1, bonus: 5e3, adv: 0, ded: 0, paid: 0, method: "Bank Transfer" },
      // Pending
      { empIdx: 3, daysAgo: 1, bonus: 0, adv: 0, ded: 0, paid: 42e3, method: "Cash" }
    ];
    const insSalary = tx.prepare(`
      INSERT INTO salary_payments (
        employee_id, month_label, base_salary, advance_amount, deductions, bonus,
        amount, remaining_salary, payment_date, payment_method, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of salarySpecs) {
      const emp = empDefs[s.empIdx];
      const calc = calculateSalaryTotals({
        baseSalary: emp.salary,
        bonus: s.bonus,
        advanceAmount: s.adv,
        deductions: s.ded,
        paidAmount: s.paid
      });
      const info = insSalary.run(
        employeeIds[s.empIdx],
        monthLabelDaysAgo(s.daysAgo),
        emp.salary,
        s.adv,
        s.ded,
        s.bonus,
        s.paid,
        calc.remainingSalary,
        isoDateDaysAgo(s.daysAgo),
        s.method,
        calc.status,
        "[DEMO] Sample salary record"
      );
      track("salary_payments", Number(info.lastInsertRowid));
    }
    const expenseDefs = [
      { no: "EXP-DEMO-001", cat: "Utilities", title: "Three-Phase Electricity Bill [DEMO]", vendor: "LESCO", amt: 48500, method: "Bank Transfer", days: 118 },
      { no: "EXP-DEMO-002", cat: "Rent", title: "Press Floor Monthly Lease [DEMO]", vendor: "Gulberg Properties", amt: 95e3, method: "Cheque", days: 110 },
      { no: "EXP-DEMO-003", cat: "Maintenance", title: "Heidelberg Blanket Replacement [DEMO]", vendor: "PressCare Tech", amt: 22400, method: "Cash", days: 98 },
      { no: "EXP-DEMO-004", cat: "Raw Materials", title: "Urgent Art Card Reams [DEMO]", vendor: "Local Paper Mart", amt: 18600, method: "Cash", days: 85 },
      { no: "EXP-DEMO-005", cat: "Utilities", title: "Diesel Generator Fuel [DEMO]", vendor: "PSO Station", amt: 14500, method: "Cash", days: 74 },
      { no: "EXP-DEMO-006", cat: "Office", title: "Internet & Telephone Fiber [DEMO]", vendor: "Nayatel", amt: 8500, method: "Online", days: 65 },
      { no: "EXP-DEMO-007", cat: "Transport", title: "Client Delivery Fuel & Toll [DEMO]", vendor: "Logistics Expense", amt: 6800, method: "JazzCash", days: 52 },
      { no: "EXP-DEMO-008", cat: "Maintenance", title: "Guillotine Blade Sharpening [DEMO]", vendor: "SharpEdge Tools", amt: 7200, method: "Cash", days: 44 },
      { no: "EXP-DEMO-009", cat: "Utilities", title: "Electricity Bill [DEMO]", vendor: "LESCO", amt: 51200, method: "Bank Transfer", days: 34 },
      { no: "EXP-DEMO-010", cat: "Rent", title: "Press Floor Monthly Lease [DEMO]", vendor: "Gulberg Properties", amt: 95e3, method: "Bank Transfer", days: 29 },
      { no: "EXP-DEMO-011", cat: "Office", title: "Staff Tea & Hospitality [DEMO]", vendor: "Cash Petty Box", amt: 5400, method: "Cash", days: 21 },
      { no: "EXP-DEMO-012", cat: "Raw Materials", title: "Binding Glue & Stitching Wire [DEMO]", vendor: "Royal Park Traders", amt: 11200, method: "Easypaisa", days: 14 },
      { no: "EXP-DEMO-013", cat: "Transport", title: "Carton Dispatch Van Rental [DEMO]", vendor: "City Cargo", amt: 9600, method: "Cash", days: 8 },
      { no: "EXP-DEMO-014", cat: "Maintenance", title: "Roller Wash Chemical & Rags [DEMO]", vendor: "ColorJet Inks", amt: 6300, method: "Cash", days: 3 },
      { no: "EXP-DEMO-015", cat: "Utilities", title: "Backup Generator Service [DEMO]", vendor: "PowerFix", amt: 13800, method: "Bank Transfer", days: 1 }
    ];
    const insExpense = tx.prepare(`
      INSERT INTO expenses (expense_number, category, title, vendor, amount, payment_method, expense_date, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ex of expenseDefs) {
      const info = insExpense.run(
        ex.no,
        ex.cat,
        ex.title,
        ex.vendor,
        ex.amt,
        ex.method,
        isoDateDaysAgo(ex.days),
        "[DEMO] Sample operating expense"
      );
      track("expenses", Number(info.lastInsertRowid));
    }
    const purchaseDefs = [
      { no: "PO-DEMO-001", supIdx: 0, item: "Art Card 300 GSM (23x36) [DEMO]", qty: 20, cost: 6800, paidFrac: 1, days: 120, method: "Bank Transfer" },
      { no: "PO-DEMO-002", supIdx: 1, item: "CMYK Offset Ink Set (4kg tins) [DEMO]", qty: 12, cost: 3200, paidFrac: 1, days: 102, method: "Cheque" },
      { no: "PO-DEMO-003", supIdx: 2, item: "Thermal CTP Plates 745x605 [DEMO]", qty: 50, cost: 950, paidFrac: 0.6, days: 84, method: "Bank Transfer" },
      { no: "PO-DEMO-004", supIdx: 3, item: "Matte Thermal Lamination Rolls [DEMO]", qty: 8, cost: 5400, paidFrac: 0.5, days: 68, method: "Cash" },
      { no: "PO-DEMO-005", supIdx: 4, item: "Kraft Paper Board 250 GSM [DEMO]", qty: 15, cost: 7200, paidFrac: 0.4, days: 55, method: "Bank Transfer" },
      { no: "PO-DEMO-006", supIdx: 0, item: "Offset Paper 100 GSM Reams [DEMO]", qty: 30, cost: 2800, paidFrac: 0, days: 40, method: "Bank Transfer" },
      { no: "PO-DEMO-007", supIdx: 5, item: "Custom Die-Cutting Steel Rules [DEMO]", qty: 4, cost: 11500, paidFrac: 1, days: 28, method: "JazzCash" },
      { no: "PO-DEMO-008", supIdx: 6, item: "Spot UV Coating Varnish (20L) [DEMO]", qty: 3, cost: 14e3, paidFrac: 0.5, days: 18, method: "Bank Transfer" },
      { no: "PO-DEMO-009", supIdx: 7, item: "Corrugated Outer Shipping Cartons [DEMO]", qty: 200, cost: 185, paidFrac: 0, days: 9, method: "Cash" },
      { no: "PO-DEMO-010", supIdx: 1, item: "Pantone Spot Inks & Fountain Sol. [DEMO]", qty: 6, cost: 4600, paidFrac: 0.5, days: 2, method: "Easypaisa" }
    ];
    const insPurchase = tx.prepare(`
      INSERT INTO purchases (
        purchase_number, supplier_id, item_description, quantity, unit_cost,
        total_amount, paid_amount, remaining_amount, purchase_date, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insSupPay = tx.prepare(`
      INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let spyCounter = 1;
    for (const po of purchaseDefs) {
      const total = Math.round(po.qty * po.cost * 100) / 100;
      const paid = Math.round(total * po.paidFrac * 100) / 100;
      const rem = Math.max(0, Math.round((total - paid) * 100) / 100);
      const status = paid >= total - 0.01 ? "Paid" : paid > 0 ? "Partially Paid" : "Pending";
      const supId = supplierIds[po.supIdx];
      const info = insPurchase.run(
        po.no,
        supId,
        po.item,
        po.qty,
        po.cost,
        total,
        paid,
        rem,
        isoDateDaysAgo(po.days),
        status,
        "[DEMO] Sample purchase order"
      );
      const poId = Number(info.lastInsertRowid);
      track("purchases", poId);
      if (paid > 0) {
        const payNo = `SPY-DEMO-${String(spyCounter++).padStart(3, "0")}`;
        const spInfo = insSupPay.run(
          payNo,
          supId,
          poId,
          isoDateDaysAgo(Math.max(0, po.days - 2)),
          paid,
          po.method,
          `REF-${payNo}`,
          `[DEMO] Supplier payment for ${po.no}`
        );
        track("supplier_payments", Number(spInfo.lastInsertRowid));
      }
    }
    const joSpecs = [
      // 1..20 will also be invoiced (mix of Paid, Partially Paid, Unpaid)
      { cIdx: 0, mIdx: 0, status: "Delivered", priority: "Normal", daysAgo: 135, dueOffset: 7, discount: 1e3, advance: 1e4, lines: [{ pIdx: 0, qty: 2e3, rate: 4.5 }, { pIdx: 1, qty: 1e3, rate: 12 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 1, mIdx: 0, status: "Delivered", priority: "Urgent", daysAgo: 122, dueOffset: 5, discount: 0, advance: 15e3, lines: [{ pIdx: 3, qty: 1e3, rate: 30 }, { pIdx: 4, qty: 2e3, rate: 7.5 }] },
      { cIdx: 2, mIdx: 4, status: "Delivered", priority: "Normal", daysAgo: 112, dueOffset: 8, discount: 500, advance: 8e3, lines: [{ pIdx: 7, qty: 500, rate: 48 }, { pIdx: 6, qty: 200, rate: 65 }] },
      { cIdx: 3, mIdx: 1, status: "Delivered", priority: "High", daysAgo: 99, dueOffset: 6, discount: 0, advance: 5e3, lines: [{ pIdx: 5, qty: 3e3, rate: 6 }] },
      { cIdx: 4, mIdx: 4, status: "Completed", priority: "Normal", daysAgo: 88, dueOffset: 7, discount: 1500, advance: 12e3, lines: [{ pIdx: 7, qty: 1e3, rate: 45 }] },
      { cIdx: 5, mIdx: 0, status: "Delivered", priority: "Normal", daysAgo: 78, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 5, qty: 4e3, rate: 6.5 }, { pIdx: 6, qty: 150, rate: 60 }] },
      { cIdx: 6, mIdx: 0, status: "Delivered", priority: "High", daysAgo: 69, dueOffset: 10, discount: 2e3, advance: 2e4, lines: [{ pIdx: 8, qty: 300, rate: 140 }, { pIdx: 3, qty: 500, rate: 32 }] },
      { cIdx: 7, mIdx: 1, status: "Completed", priority: "Normal", daysAgo: 60, dueOffset: 5, discount: 0, advance: 5e3, lines: [{ pIdx: 9, qty: 200, rate: 85 }], slip: true },
      { cIdx: 8, mIdx: 0, status: "Ready for Delivery", priority: "Normal", daysAgo: 51, dueOffset: 7, discount: 500, advance: 1e4, lines: [{ pIdx: 0, qty: 3e3, rate: 4.5 }, { pIdx: 4, qty: 1500, rate: 8 }], slip: true },
      { cIdx: 9, mIdx: 1, status: "Completed", priority: "Normal", daysAgo: 43, dueOffset: 4, discount: 0, advance: 3e3, lines: [{ pIdx: 5, qty: 1500, rate: 6.5 }, { pIdx: 6, qty: 100, rate: 65 }] },
      { cIdx: 10, mIdx: 0, status: "In Production", priority: "Urgent", daysAgo: 35, dueOffset: 9, discount: 1e3, advance: 15e3, lines: [{ pIdx: 3, qty: 800, rate: 34 }, { pIdx: 1, qty: 1e3, rate: 12 }], slip: true },
      { cIdx: 11, mIdx: 1, status: "In Production", priority: "Normal", daysAgo: 28, dueOffset: 6, discount: 0, advance: 4e3, lines: [{ pIdx: 4, qty: 2500, rate: 7.5 }], slip: true },
      { cIdx: 12, mIdx: 4, status: "Assigned", priority: "Normal", daysAgo: 22, dueOffset: 10, discount: 0, advance: 1e4, lines: [{ pIdx: 7, qty: 600, rate: 50 }], slip: true },
      { cIdx: 13, mIdx: 1, status: "Assigned", priority: "Normal", daysAgo: 17, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 0, qty: 1e3, rate: 5 }, { pIdx: 2, qty: 500, rate: 19 }], slip: true },
      { cIdx: 14, mIdx: 0, status: "In Production", priority: "High", daysAgo: 13, dueOffset: 8, discount: 800, advance: 12e3, lines: [{ pIdx: 4, qty: 3e3, rate: 8 }, { pIdx: 5, qty: 1e3, rate: 6.5 }], slip: true },
      { cIdx: 0, mIdx: 3, status: "Ready for Delivery", priority: "Normal", daysAgo: 10, dueOffset: 5, discount: 0, advance: 0, lines: [{ pIdx: 1, qty: 1500, rate: 12 }] },
      { cIdx: 1, mIdx: 0, status: "In Production", priority: "High", daysAgo: 8, dueOffset: 7, discount: 500, advance: 8e3, lines: [{ pIdx: 8, qty: 150, rate: 150 }] },
      { cIdx: 2, mIdx: 4, status: "On Hold", priority: "Normal", daysAgo: 6, dueOffset: 12, discount: 0, advance: 0, lines: [{ pIdx: 6, qty: 400, rate: 62 }] },
      { cIdx: 3, mIdx: 1, status: "Assigned", priority: "Normal", daysAgo: 4, dueOffset: 6, discount: 0, advance: 5e3, lines: [{ pIdx: 0, qty: 2e3, rate: 4.5 }, { pIdx: 3, qty: 300, rate: 35 }], slip: true },
      { cIdx: 4, mIdx: 2, status: "Pending", priority: "Normal", daysAgo: 2, dueOffset: 9, discount: 0, advance: 0, lines: [{ pIdx: 7, qty: 350, rate: 52 }] },
      // 21..25 remain UNINVOICED so "Create Invoice from Job Order" can be tested!
      { cIdx: 5, mIdx: 1, status: "Pending", priority: "Normal", daysAgo: 5, dueOffset: 7, discount: 0, advance: 3e3, lines: [{ pIdx: 5, qty: 2e3, rate: 6.5 }] },
      { cIdx: 6, mIdx: 0, status: "Assigned", priority: "High", daysAgo: 3, dueOffset: 10, discount: 500, advance: 1e4, lines: [{ pIdx: 3, qty: 500, rate: 32 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 7, mIdx: 1, status: "In Production", priority: "Normal", daysAgo: 2, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 9, qty: 120, rate: 90 }] },
      { cIdx: 8, mIdx: 3, status: "Pending", priority: "Normal", daysAgo: 1, dueOffset: 8, discount: 0, advance: 2500, lines: [{ pIdx: 0, qty: 1500, rate: 4.5 }] },
      { cIdx: 9, mIdx: 4, status: "Pending", priority: "Low", daysAgo: 0, dueOffset: 10, discount: 0, advance: 0, lines: [{ pIdx: 6, qty: 250, rate: 64 }] }
    ];
    const methods = ["Bank Transfer", "Cash", "JazzCash", "Easypaisa", "Cheque", "Online"];
    const insJO = tx.prepare(`
      INSERT INTO job_orders (
        order_number, customer_id, product_id, product_category, product_name,
        paper_type, gsm, paper_size, colour, printing_sides, custom_width, custom_height,
        unit, finishing, quantity, unit_price, subtotal, discount_amount, total_amount,
        advance_received, remaining_balance, machine_id, assigned_operator, status, priority,
        order_date, due_date, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insJOItem = tx.prepare(`
      INSERT INTO job_order_items (
        job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
        unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
        finishing, special_instructions, unit_rate, line_total
      ) VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insHist = tx.prepare(`
      INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
      VALUES (?, '', ?, ?, ?, ?, ?)
    `);
    const insSlip = tx.prepare(`
      INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, operator_name, slip_date, production_notes, reprint_count, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insInv = tx.prepare(`
      INSERT INTO invoices (
        invoice_number, customer_id, job_order_id, invoice_date, due_date,
        subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'Unpaid', ?)
    `);
    const insInvItem = tx.prepare(`
      INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insPay = tx.prepare(`
      INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const jobOrderRecords = [];
    let slipCounter = 1;
    let recCounter = 1;
    joSpecs.forEach((spec, idx) => {
      const orderNo = `JO-DEMO-${String(idx + 1).padStart(3, "0")}`;
      const customerId = customerIds[spec.cIdx];
      const machineId = machineIds[spec.mIdx];
      const machine = machineDefs[spec.mIdx];
      const orderDate = isoDateDaysAgo(spec.daysAgo);
      const dueDate = isoDateDaysAgo(Math.max(-14, spec.daysAgo - spec.dueOffset));
      const builtLines = spec.lines.map((ln) => {
        const prod = productDefs[ln.pIdx];
        const rate = ln.rate ?? prod.rate;
        const lineTotal = calculateJobOrderTotal(ln.qty, rate);
        return {
          productId: productIds[ln.pIdx],
          cat: prod.cat,
          name: prod.name,
          paper: prod.paper,
          gsm: prod.gsm,
          size: prod.size,
          color: prod.color,
          sides: prod.sides,
          finish: prod.finish,
          unit: prod.unit,
          qty: ln.qty,
          rate,
          lineTotal,
          desc: [prod.paper, prod.gsm, prod.size, prod.finish].filter(Boolean).join(" \xB7 ")
        };
      });
      const subtotal = Math.round(builtLines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
      const discount = Math.min(spec.discount, subtotal);
      const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
      const advance = Math.min(spec.advance, total);
      const remaining = Math.max(0, Math.round((total - advance) * 100) / 100);
      const first = builtLines[0];
      const summaryProduct = builtLines.length > 1 ? `${first.name} (+${builtLines.length - 1} more)` : first.name;
      const totalQty = builtLines.reduce((s, l) => s + l.qty, 0);
      const joInfo = insJO.run(
        orderNo,
        customerId,
        first.productId,
        first.cat,
        summaryProduct,
        first.paper,
        first.gsm,
        first.size,
        first.color,
        first.sides,
        first.unit,
        first.finish,
        totalQty,
        first.rate,
        subtotal,
        discount,
        total,
        advance,
        remaining,
        machineId,
        machine.op,
        spec.status,
        spec.priority,
        orderDate,
        dueDate,
        `[DEMO] Sample printing job order (${spec.lines.length} item${spec.lines.length > 1 ? "s" : ""})`
      );
      const joId = Number(joInfo.lastInsertRowid);
      track("job_orders", joId);
      for (const l of builtLines) {
        const itemInfo = insJOItem.run(
          joId,
          l.productId,
          l.cat,
          l.name,
          l.qty,
          l.unit,
          l.paper,
          l.gsm,
          l.size,
          l.color,
          l.sides,
          machineId,
          machine.name,
          l.finish,
          "DEMO press check: verify colour proof before bulk run",
          l.rate,
          l.lineTotal
        );
        track("job_order_items", Number(itemInfo.lastInsertRowid));
      }
      const histInfo = insHist.run(joId, spec.status, machineId, machine.name, actorUsername, `[DEMO] Initial status: ${spec.status}`);
      track("production_history", Number(histInfo.lastInsertRowid));
      if (spec.slip) {
        const slipNo = `MS-DEMO-${String(slipCounter++).padStart(3, "0")}`;
        const slipInfo = insSlip.run(
          slipNo,
          joId,
          machineId,
          machine.name,
          machine.op,
          orderDate,
          `[DEMO] Shop floor copy for ${orderNo} \u2014 verify GSM & trimming`,
          slipCounter === 3 ? 1 : 0,
          actorUsername
        );
        track("machine_slips", Number(slipInfo.lastInsertRowid));
      }
      jobOrderRecords.push({
        id: joId,
        orderNumber: orderNo,
        customerId,
        subtotal,
        discount,
        total,
        advance,
        orderDate,
        dueDate,
        lines: builtLines.map((l) => ({
          productId: l.productId,
          name: l.name,
          desc: l.desc,
          qty: l.qty,
          unit: l.unit,
          rate: l.rate,
          lineTotal: l.lineTotal
        }))
      });
    });
    const addPayment = (opts) => {
      const recNo = `REC-DEMO-${String(recCounter++).padStart(3, "0")}`;
      const info = insPay.run(
        recNo,
        opts.customerId,
        opts.invoiceId,
        opts.jobOrderId,
        opts.type,
        opts.date,
        Math.round(opts.amount * 100) / 100,
        opts.method,
        `TX-${recNo}`,
        opts.notes
      );
      track("payments", Number(info.lastInsertRowid));
    };
    const paidJoIndices = /* @__PURE__ */ new Set([0, 1, 2, 3, 4, 5, 6]);
    const partialJoIndices = /* @__PURE__ */ new Set([7, 8, 9, 10, 11, 12, 13, 14]);
    for (let i = 0; i < 20; i++) {
      const jo = jobOrderRecords[i];
      const invNo = `INV-DEMO-${String(i + 1).padStart(3, "0")}`;
      const tax = i % 4 === 0 ? Math.round((jo.subtotal - jo.discount) * 0.05 * 100) / 100 : 0;
      const total = Math.max(0, Math.round((jo.subtotal + tax - jo.discount) * 100) / 100);
      const invDate = isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 1));
      const dueDate = isoDateDaysAgo(Math.max(-21, joSpecs[i].daysAgo - joSpecs[i].dueOffset - 5));
      const invInfo = insInv.run(
        invNo,
        jo.customerId,
        jo.id,
        invDate,
        dueDate,
        jo.subtotal,
        tax,
        jo.discount,
        total,
        `[DEMO] Sample invoice billed from ${jo.orderNumber}`
      );
      const invId = Number(invInfo.lastInsertRowid);
      track("invoices", invId);
      for (const l of jo.lines) {
        const itInfo = insInvItem.run(invId, l.productId, l.name, l.desc, l.qty, l.unit, l.rate, l.lineTotal);
        track("invoice_items", Number(itInfo.lastInsertRowid));
      }
      if (tax > 0) {
        tx.prepare(`UPDATE job_orders SET total_amount = ? WHERE id = ?`).run(total, jo.id);
      }
      let totalPaid = 0;
      let actualAdvance = 0;
      if (paidJoIndices.has(i)) {
        if (jo.advance > 0) {
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Advance",
            date: jo.orderDate,
            amount: jo.advance,
            method: methods[i % methods.length],
            notes: `[DEMO] Advance received for ${jo.orderNumber} / ${invNo}`
          });
          totalPaid += jo.advance;
          actualAdvance = jo.advance;
        }
        const remainder = Math.round((total - totalPaid) * 100) / 100;
        if (remainder > 0) {
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Payment",
            date: isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 4)),
            amount: remainder,
            method: methods[(i + 1) % methods.length],
            notes: `[DEMO] Final settlement for ${invNo}`
          });
          totalPaid += remainder;
        }
      } else if (partialJoIndices.has(i)) {
        const targetAdvance = jo.advance > 0 && jo.advance < total ? jo.advance : 0;
        if (targetAdvance > 0) {
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Advance",
            date: jo.orderDate,
            amount: targetAdvance,
            method: methods[i % methods.length],
            notes: `[DEMO] Advance payment for ${jo.orderNumber} / ${invNo}`
          });
          totalPaid += targetAdvance;
          actualAdvance = targetAdvance;
        } else {
          const partial = Math.round(total * 0.45);
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Payment",
            date: isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 2)),
            amount: partial,
            method: methods[(i + 2) % methods.length],
            notes: `[DEMO] Partial payment for ${invNo}`
          });
          totalPaid += partial;
        }
      } else {
        actualAdvance = 0;
      }
      totalPaid = Math.round(totalPaid * 100) / 100;
      const status = deriveInvoiceStatus(total, totalPaid);
      const joRem = Math.max(0, Math.round((total - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?`).run(totalPaid, status, invId);
      tx.prepare(`UPDATE job_orders SET advance_received = ?, remaining_balance = ? WHERE id = ?`).run(actualAdvance, joRem, jo.id);
    }
    for (let i = 20; i < jobOrderRecords.length; i++) {
      const jo = jobOrderRecords[i];
      if (jo.advance > 0) {
        addPayment({
          customerId: jo.customerId,
          invoiceId: null,
          jobOrderId: jo.id,
          type: "Advance",
          date: jo.orderDate,
          amount: jo.advance,
          method: methods[i % methods.length],
          notes: `[DEMO] Advance on uninvoiced job ${jo.orderNumber}`
        });
      }
    }
    const directSpecs = [
      { cIdx: 10, daysAgo: 45, discount: 0, tax: 0, payMode: "paid", lines: [{ pIdx: 0, qty: 1e3, rate: 5 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 11, daysAgo: 20, discount: 500, tax: 0, payMode: "partial", lines: [{ pIdx: 4, qty: 2e3, rate: 8 }, { pIdx: 5, qty: 1e3, rate: 7 }] },
      { cIdx: 12, daysAgo: 12, discount: 0, tax: 1e3, payMode: "unpaid", lines: [{ pIdx: 7, qty: 400, rate: 50 }] },
      { cIdx: 13, daysAgo: 7, discount: 0, tax: 0, payMode: "unpaid", lines: [{ pIdx: 1, qty: 500, rate: 13 }, { pIdx: 0, qty: 500, rate: 5 }] },
      { cIdx: 14, daysAgo: 1, discount: 250, tax: 0, payMode: "unpaid", lines: [{ pIdx: 3, qty: 400, rate: 33 }] }
    ];
    directSpecs.forEach((ds, j) => {
      const num = 21 + j;
      const invNo = `INV-DEMO-${String(num).padStart(3, "0")}`;
      const customerId = customerIds[ds.cIdx];
      const invDate = isoDateDaysAgo(ds.daysAgo);
      const dueDate = isoDateDaysAgo(Math.max(-20, ds.daysAgo - 14));
      const built = ds.lines.map((ln) => {
        const prod = productDefs[ln.pIdx];
        const rate = ln.rate ?? prod.rate;
        return {
          productId: productIds[ln.pIdx],
          name: prod.name,
          desc: [prod.paper, prod.gsm, prod.finish].filter(Boolean).join(" \xB7 "),
          qty: ln.qty,
          unit: prod.unit,
          rate,
          lineTotal: calculateJobOrderTotal(ln.qty, rate)
        };
      });
      const subtotal = Math.round(built.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
      const total = Math.max(0, Math.round((subtotal + ds.tax - ds.discount) * 100) / 100);
      const invInfo = insInv.run(
        invNo,
        customerId,
        null,
        invDate,
        dueDate,
        subtotal,
        ds.tax,
        ds.discount,
        total,
        "[DEMO] Direct sample invoice (no linked Job Order)"
      );
      const invId = Number(invInfo.lastInsertRowid);
      track("invoices", invId);
      for (const l of built) {
        const itInfo = insInvItem.run(invId, l.productId, l.name, l.desc, l.qty, l.unit, l.rate, l.lineTotal);
        track("invoice_items", Number(itInfo.lastInsertRowid));
      }
      let paid = 0;
      if (ds.payMode === "paid") {
        paid = total;
        addPayment({
          customerId,
          invoiceId: invId,
          jobOrderId: null,
          type: "Payment",
          date: isoDateDaysAgo(Math.max(0, ds.daysAgo - 3)),
          amount: paid,
          method: methods[j % methods.length],
          notes: `[DEMO] Full payment for direct invoice ${invNo}`
        });
      } else if (ds.payMode === "partial") {
        paid = Math.round(total * 0.4);
        addPayment({
          customerId,
          invoiceId: invId,
          jobOrderId: null,
          type: "Payment",
          date: isoDateDaysAgo(Math.max(0, ds.daysAgo - 2)),
          amount: paid,
          method: "JazzCash",
          notes: `[DEMO] Partial payment for direct invoice ${invNo}`
        });
      }
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?`).run(
        paid,
        deriveInvoiceStatus(total, paid),
        invId
      );
    });
    tx.prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'CREATE', 'DemoData', ?, ?)`
    ).run(
      actorUsername,
      batchId,
      "Loaded complete [DEMO] dataset (15 customers, 25 jobs, 25 invoices, 15 expenses, 10 purchases, 8 suppliers, 10 employees, 14 salaries, 5 machines, 10 products)"
    );
  });
  return {
    already_loaded: false,
    batch_id: batchId,
    status: getDemoDataStatus(db)
  };
}
function removeDemoData(actorUsername = "system") {
  const db = getDb();
  ensureDemoTrackingTable(db);
  const removedCounts = {};
  const skippedTables = {};
  let removedTotal = 0;
  let skippedCount = 0;
  withTransaction((tx) => {
    for (const tbl of DEMO_TRACKED_TABLES) {
      if (!tableExists(tx, tbl)) continue;
      const rows = tx.prepare(`SELECT row_id FROM demo_records WHERE table_name = ?`).all(tbl);
      let removed = 0;
      let skipped = 0;
      const delRow = tx.prepare(`DELETE FROM ${tbl} WHERE id = ?`);
      const delTrack = tx.prepare(`DELETE FROM demo_records WHERE table_name = ? AND row_id = ?`);
      for (const r of rows) {
        const id = Number(r.row_id);
        const stillExists = tx.prepare(`SELECT 1 AS ok FROM ${tbl} WHERE id = ?`).get(id);
        if (!stillExists) {
          delTrack.run(tbl, id);
          continue;
        }
        try {
          delRow.run(id);
          delTrack.run(tbl, id);
          removed++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg.includes("FOREIGN KEY")) {
            skipped++;
            continue;
          }
          throw err;
        }
      }
      if (removed > 0) removedCounts[tbl] = removed;
      if (skipped > 0) skippedTables[tbl] = skipped;
      removedTotal += removed;
      skippedCount += skipped;
    }
    tx.prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'DELETE', 'DemoData', 'REMOVE', ?)`
    ).run(
      actorUsername,
      `Removed ${removedTotal} demo record(s)${skippedCount > 0 ? `, safely skipped ${skippedCount} record(s) linked to real data` : ""}`
    );
  });
  return {
    removed_total: removedTotal,
    removed_counts: removedCounts,
    skipped_count: skippedCount,
    skipped_tables: skippedTables,
    status: getDemoDataStatus(db)
  };
}

// server/validation.ts
import { z } from "zod";
var JOB_ORDER_STATUS_ENUM = z.enum([
  "Pending",
  "Assigned",
  "In Production",
  "On Hold",
  "Completed",
  "Ready for Delivery",
  "Delivered",
  "Cancelled"
]);
var INVOICE_STATUS_ENUM = z.enum([
  "Unpaid",
  "Partially Paid",
  "Paid",
  "Cancelled"
]);
var setupAdminSchema = z.object({
  username: z.string().trim().min(3, "Username must be at least 3 characters").max(40, "Username is too long").regex(/^[a-zA-Z0-9._-]+$/, "Username may only contain letters, numbers, dots, underscores, or hyphens"),
  full_name: z.string().trim().min(2, "Full name is required").max(80),
  email: z.string().trim().email("Enter a valid email").or(z.literal("")).default(""),
  password: z.string().min(6, "Password must be at least 6 characters").max(128)
});
var loginSchema = z.object({
  username: z.string().trim().min(1, "Username is required").max(60),
  password: z.string().min(1, "Password is required").max(128)
});
var customerSchema = z.object({
  name: z.string().trim().min(2, "Customer name is required").max(120),
  company_name: z.string().trim().max(160).default(""),
  mobile: z.string().trim().min(6, "Mobile number is required").max(30),
  whatsapp: z.string().trim().max(30).default(""),
  address: z.string().trim().max(300).default(""),
  customer_type: z.enum(["Corporate", "Commercial", "Agency", "Walk-in", "Educational", "Government"]).default("Commercial"),
  opening_balance: z.coerce.number().finite().min(-1e8).max(1e8).default(0),
  notes: z.string().trim().max(1e3).default(""),
  registration_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Registration date must be YYYY-MM-DD").optional(),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var jobOrderItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_category: z.string().trim().max(100).default(""),
  product_name: z.string().trim().min(2, "Product name is required").max(160),
  quantity: z.coerce.number().int().positive("Quantity must be at least 1").max(1e7),
  custom_width: z.string().trim().max(30).default(""),
  custom_height: z.string().trim().max(30).default(""),
  unit: z.string().trim().max(30).default("pcs"),
  paper_type: z.string().trim().max(80).default(""),
  gsm: z.string().trim().max(40).default(""),
  paper_size: z.string().trim().max(60).default(""),
  printing_colours: z.string().trim().max(100).default(""),
  printing_sides: z.string().trim().max(60).default("Double Side"),
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  finishing: z.string().trim().max(160).default(""),
  special_instructions: z.string().trim().max(600).default(""),
  unit_rate: z.coerce.number().finite().min(0, "Unit rate cannot be negative").max(1e7)
});
var jobOrderSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: JOB_ORDER_STATUS_ENUM.default("Pending"),
  priority: z.enum(["Normal", "Urgent", "High"]).default("Normal"),
  discount_amount: z.coerce.number().finite().min(0).max(1e9).default(0),
  advance_received: z.coerce.number().finite().min(0).max(1e9).default(0),
  advance_method: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(1e3).default(""),
  items: z.array(jobOrderItemSchema).min(1, "Add at least one product item").max(50).optional(),
  // Optional flat fields for backwards compatibility
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_category: z.string().trim().max(100).optional(),
  product_name: z.string().trim().max(160).optional(),
  paper_type: z.string().trim().max(80).optional(),
  gsm: z.string().trim().max(40).optional(),
  paper_size: z.string().trim().max(60).optional(),
  colour: z.string().trim().max(100).optional(),
  printing_sides: z.string().trim().max(60).optional(),
  custom_width: z.string().trim().max(30).optional(),
  custom_height: z.string().trim().max(30).optional(),
  unit: z.string().trim().max(30).optional(),
  finishing: z.string().trim().max(160).optional(),
  quantity: z.coerce.number().int().positive().max(1e7).optional(),
  unit_price: z.coerce.number().finite().min(0).max(1e7).optional(),
  machine_id: z.coerce.number().int().positive().nullable().optional()
});
var assignMachineSchema = z.object({
  machine_id: z.coerce.number().int().positive("Please select a machine"),
  operator_name: z.string().trim().max(120).default(""),
  production_notes: z.string().trim().max(1e3).default(""),
  new_status: JOB_ORDER_STATUS_ENUM.default("Assigned"),
  slip_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
});
var jobOrderStatusSchema = z.object({
  status: JOB_ORDER_STATUS_ENUM,
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(600).default("")
});
var invoiceItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_name: z.string().trim().min(1, "Product name is required").max(160),
  description: z.string().trim().max(300).default(""),
  quantity: z.coerce.number().finite().positive("Quantity must be greater than zero").max(1e7),
  unit: z.string().trim().max(30).default("pcs"),
  unit_rate: z.coerce.number().finite().min(0).max(1e7)
});
var invoiceSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  subtotal: z.coerce.number().finite().min(0).max(1e9).optional(),
  tax_amount: z.coerce.number().finite().min(0).max(1e9).default(0),
  discount_amount: z.coerce.number().finite().min(0).max(1e9).default(0),
  notes: z.string().trim().max(1e3).default(""),
  items: z.array(invoiceItemSchema).min(1).max(50).optional()
});
var invoiceStatusSchema = z.object({
  status: INVOICE_STATUS_ENUM,
  notes: z.string().trim().max(600).default("")
});
var paymentSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  invoice_id: z.coerce.number().int().positive().nullable().optional(),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  payment_type: z.enum(["Advance", "Payment"]).optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive("Payment amount must be greater than zero").max(1e9),
  method: z.string().trim().min(2, "Payment method is required").max(60),
  reference_no: z.string().trim().max(80).default(""),
  notes: z.string().trim().max(600).default("")
});
var ledgerAdjustmentSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  adjustment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(["Debit", "Credit"]),
  amount: z.coerce.number().finite().positive("Amount must be greater than zero").max(1e9),
  reason: z.string().trim().min(2, "Please provide a reason for adjustment").max(400)
});
var expenseSchema = z.object({
  category: z.string().trim().min(2).max(80),
  title: z.string().trim().min(2).max(160),
  vendor: z.string().trim().max(120).default(""),
  amount: z.coerce.number().finite().positive("Expense amount must be positive").max(1e9),
  payment_method: z.string().trim().max(40).default("Cash"),
  expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(600).default("")
});
var expenseCategorySchema = z.object({
  name: z.string().trim().min(2, "Category name is required").max(80),
  description: z.string().trim().max(300).default("")
});
var paymentMethodSchema = z.object({
  name: z.string().trim().min(2, "Method name is required").max(60)
});
var employeeSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  designation: z.string().trim().min(2).max(80),
  department: z.string().trim().min(2).max(80).default("Production"),
  phone: z.string().trim().max(30).default(""),
  address: z.string().trim().max(300).default(""),
  monthly_salary: z.coerce.number().finite().min(0).max(5e7),
  salary_type: z.enum(["Monthly", "Daily", "Contract"]).default("Monthly"),
  emergency_contact: z.string().trim().max(60).default(""),
  notes: z.string().trim().max(600).default(""),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company_name: z.string().trim().max(160).default(""),
  phone: z.string().trim().max(30).default(""),
  category: z.string().trim().max(80).default("Paper & Board"),
  address: z.string().trim().max(300).default(""),
  opening_balance: z.coerce.number().finite().default(0),
  notes: z.string().trim().max(600).default(""),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var purchaseSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  item_description: z.string().trim().min(2).max(200),
  quantity: z.coerce.number().finite().positive(),
  unit_cost: z.coerce.number().finite().min(0),
  paid_amount: z.coerce.number().finite().min(0).default(0),
  payment_method: z.string().trim().max(60).default("Bank Transfer"),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["Received", "Ordered", "Pending", "Cancelled"]).default("Received"),
  notes: z.string().trim().max(600).default("")
});
var purchaseUpdateSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  item_description: z.string().trim().min(2).max(200),
  quantity: z.coerce.number().finite().positive(),
  unit_cost: z.coerce.number().finite().min(0),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["Received", "Ordered", "Pending", "Cancelled"]).default("Received"),
  notes: z.string().trim().max(600).default("")
});
var supplierPaymentSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  purchase_id: z.coerce.number().int().positive().nullable().optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive("Amount must be greater than zero"),
  method: z.string().trim().min(2).max(60).default("Bank Transfer"),
  reference_no: z.string().trim().max(80).default(""),
  notes: z.string().trim().max(400).default("")
});
var salaryPaymentSchema = z.object({
  employee_id: z.coerce.number().int().positive(),
  month_label: z.string().trim().min(3).max(40),
  base_salary: z.coerce.number().finite().min(0),
  advance_amount: z.coerce.number().finite().min(0).default(0),
  deductions: z.coerce.number().finite().min(0).default(0),
  bonus: z.coerce.number().finite().min(0).default(0),
  amount: z.coerce.number().finite().min(0),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_method: z.string().trim().max(60).default("Bank Transfer"),
  notes: z.string().trim().max(400).default("")
});
var createUserSchema = z.object({
  username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/),
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal("")).default(""),
  password: z.string().min(6).max(128),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var updateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal("")).default(""),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1),
  new_password: z.string().min(6).max(128).optional().or(z.literal(""))
});
var settingsSchema = z.record(z.string(), z.string().max(1e3));
var masterDataItemSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  code: z.string().trim().max(40).optional(),
  description: z.string().trim().max(400).optional(),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  model: z.string().trim().max(80).optional(),
  capacity: z.string().trim().max(80).optional(),
  status: z.string().trim().max(40).optional(),
  assigned_operator: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
  base_rate: z.coerce.number().finite().min(0).optional(),
  unit: z.string().trim().max(30).optional(),
  default_paper_type: z.string().trim().max(80).optional(),
  default_gsm: z.string().trim().max(40).optional(),
  default_paper_size: z.string().trim().max(60).optional(),
  default_colour: z.string().trim().max(80).optional(),
  default_finishing: z.string().trim().max(120).optional(),
  default_printing_sides: z.string().trim().max(60).optional(),
  gsm_value: z.coerce.number().int().positive().max(2e3).optional(),
  dimensions: z.string().trim().max(60).optional(),
  is_active: z.coerce.number().int().min(0).max(1).optional()
});

// server/routes.ts
var APP_VERSION = "3.0.0";
function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}
function canViewFinancials(user) {
  if (!user) return false;
  if (user.role_name === "Administrator") return true;
  return user.permissions.includes("invoices.manage") || user.permissions.includes("payments.manage") || user.permissions.includes("reports.view") || user.permissions.includes("expenses.manage");
}
function maskJobOrderFinancials(order) {
  return {
    ...order,
    unit_price: 0,
    subtotal: 0,
    discount_amount: 0,
    total_amount: 0,
    advance_received: 0,
    total_paid: 0,
    remaining_balance: 0,
    financials_restricted: true
  };
}
function getSettingsMap() {
  const db = getDb();
  const rows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
  const map = {};
  for (const r of rows) {
    map[String(r.setting_key)] = String(r.setting_value);
  }
  return map;
}
var SEQ_KEY_BY_TABLE = {
  customers: "customer",
  job_orders: "job_order",
  invoices: "invoice",
  payments: "payment",
  expenses: "expense",
  purchases: "purchase",
  suppliers: "supplier",
  employees: "employee",
  machine_slips: "machine_slip",
  ledger_adjustments: "adjustment",
  supplier_payments: "supplier_payment"
};
function nextSequenceForTable(table, column, prefix, _pad = 4, dbOverride) {
  const seqKey = SEQ_KEY_BY_TABLE[table] || table;
  return allocateDocumentNumber(seqKey, table, column, prefix, dbOverride);
}
function handleZodError(res, error) {
  const first = error.issues[0];
  res.status(400).json({
    error: first?.message || "Invalid request data",
    issues: error.issues
  });
}
function parseId(raw) {
  const str = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(str);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function getMonthLabel(ym) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [, m] = ym.split("-");
  const idx = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${months[idx]} ${ym.slice(2, 4)}`;
}
function buildProductionSlipPayload(db, slipId) {
  const slip = db.prepare(
    `SELECT ms.id, ms.slip_number, ms.job_order_id, ms.machine_id, ms.machine_name,
              ms.operator_name, ms.slip_date, ms.production_notes, ms.reprint_count,
              ms.created_by, ms.created_at,
              jo.order_number, jo.due_date AS delivery_date,
              c.name AS customer_name, c.company_name AS customer_company
       FROM machine_slips ms
       JOIN job_orders jo ON jo.id = ms.job_order_id
       JOIN customers c ON c.id = jo.customer_id
       WHERE ms.id = ?`
  ).get(slipId);
  if (!slip) return null;
  const rawItems = db.prepare(
    `SELECT product_name, quantity, unit, custom_width, custom_height, paper_type, gsm,
              paper_size, printing_colours, printing_sides, finishing, special_instructions
       FROM job_order_items
       WHERE job_order_id = ?
       ORDER BY id ASC`
  ).all(Number(slip.job_order_id));
  const items = rawItems.map((it) => {
    const w = String(it.custom_width || "").trim();
    const h = String(it.custom_height || "").trim();
    const productSize = w && h ? `${w} \xD7 ${h}` : w || h || String(it.paper_size || "Standard");
    return {
      product_name: String(it.product_name),
      quantity: Number(it.quantity),
      unit: String(it.unit || "pcs"),
      product_size: productSize,
      paper_type: String(it.paper_type || ""),
      gsm: String(it.gsm || ""),
      paper_size: String(it.paper_size || ""),
      printing_colours: String(it.printing_colours || ""),
      printing_sides: String(it.printing_sides || ""),
      finishing: String(it.finishing || ""),
      special_instructions: String(it.special_instructions || "")
    };
  });
  return {
    id: Number(slip.id),
    slip_number: String(slip.slip_number),
    job_order_id: Number(slip.job_order_id),
    order_number: String(slip.order_number),
    customer_name: String(slip.customer_name),
    customer_company: String(slip.customer_company || ""),
    machine_id: slip.machine_id ? Number(slip.machine_id) : null,
    machine_name: String(slip.machine_name || ""),
    operator_name: String(slip.operator_name || ""),
    slip_date: String(slip.slip_date),
    delivery_date: String(slip.delivery_date),
    production_notes: String(slip.production_notes || ""),
    reprint_count: Number(slip.reprint_count || 0),
    created_by: String(slip.created_by || "system"),
    created_at: String(slip.created_at),
    items
  };
}
function getCustomerBalanceTotals(db, customerId) {
  const whereCust = customerId ? `WHERE id = ?` : "";
  const whereFk = customerId ? `WHERE customer_id = ?` : "";
  const whereInv = customerId ? `WHERE customer_id = ? AND status NOT IN ('Cancelled', 'Void')` : `WHERE status NOT IN ('Cancelled', 'Void')`;
  const args = customerId ? [customerId] : [];
  const opening = Number(db.prepare(`SELECT COALESCE(SUM(opening_balance), 0) AS s FROM customers ${whereCust}`).get(...args)?.s ?? 0);
  const invoiced = Number(db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM invoices ${whereInv}`).get(...args)?.s ?? 0);
  const paid = Number(db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments ${whereFk}`).get(...args)?.s ?? 0);
  const debitAdj = Number(
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_adjustments ${whereFk ? whereFk + " AND type = 'Debit'" : "WHERE type = 'Debit'"}`).get(...args)?.s ?? 0
  );
  const creditAdj = Number(
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_adjustments ${whereFk ? whereFk + " AND type = 'Credit'" : "WHERE type = 'Credit'"}`).get(...args)?.s ?? 0
  );
  return {
    opening,
    invoiced,
    paid,
    debitAdj,
    creditAdj,
    pending: calculatePendingBalance(opening, invoiced, paid, debitAdj, creditAdj)
  };
}
function getActiveInvoiceIdForJobOrder(tx, jobOrderId) {
  const row = tx.prepare(`SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`).get(jobOrderId);
  return row ? Number(row.id) : null;
}
function recomputeInvoiceAndJobOrder(tx, invoiceId, jobOrderId) {
  let effectiveJoId = jobOrderId ? Number(jobOrderId) : null;
  if (invoiceId) {
    const inv = tx.prepare(`SELECT id, job_order_id, total_amount, status FROM invoices WHERE id = ?`).get(Number(invoiceId));
    if (inv) {
      if (!effectiveJoId && inv.job_order_id) {
        effectiveJoId = Number(inv.job_order_id);
      }
      const paidRow = effectiveJoId ? tx.prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
               WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
      ).get(Number(inv.id), effectiveJoId) : tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ?`).get(Number(inv.id));
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const nextStatus = String(inv.status) === "Cancelled" ? "Cancelled" : deriveInvoiceStatus(Number(inv.total_amount ?? 0), totalPaid);
      tx.prepare(
        `UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(totalPaid, nextStatus, Number(inv.id));
    }
  }
  if (effectiveJoId) {
    const jo = tx.prepare(`SELECT id, total_amount FROM job_orders WHERE id = ?`).get(effectiveJoId);
    if (jo) {
      const paidRow = tx.prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
           WHERE job_order_id = ?
              OR (invoice_id IS NOT NULL AND invoice_id IN (
                    SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'
                  ))`
      ).get(effectiveJoId, effectiveJoId);
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const remaining = Math.max(0, Math.round((Number(jo.total_amount ?? 0) - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE job_orders SET remaining_balance = ?, updated_at = datetime('now') WHERE id = ?`).run(
        remaining,
        effectiveJoId
      );
    }
  }
}
function syncJobOrderAdvancePayment(tx, opts) {
  const advance = Math.max(0, Math.round(opts.desiredAdvance * 100) / 100);
  if (opts.onlyIfNoPaymentsExist) {
    const existingCount = Number(
      tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE job_order_id = ?`).get(opts.jobOrderId)?.c ?? 0
    );
    if (existingCount > 0) return;
  }
  const existingAdv = tx.prepare(`SELECT id, invoice_id, amount, customer_id, payment_date FROM payments WHERE job_order_id = ? AND payment_type = 'Advance' ORDER BY id ASC LIMIT 1`).get(opts.jobOrderId);
  const linkedInvId = opts.invoiceId !== void 0 ? opts.invoiceId : getActiveInvoiceIdForJobOrder(tx, opts.jobOrderId);
  if (advance > 0) {
    if (existingAdv) {
      const nextInvId = existingAdv.invoice_id ? Number(existingAdv.invoice_id) : linkedInvId;
      tx.prepare(
        `UPDATE payments
         SET customer_id = ?, invoice_id = ?, amount = ?, payment_date = ?
         WHERE id = ?`
      ).run(opts.customerId, nextInvId, advance, opts.paymentDate, Number(existingAdv.id));
    } else {
      const settings = getSettingsMap();
      const receiptNumber = nextSequenceForTable("payments", "receipt_number", settings.prefix_payment || "REC", 4, tx);
      tx.prepare(
        `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
         VALUES (?, ?, ?, ?, 'Advance', ?, ?, ?, '', ?)`
      ).run(
        receiptNumber,
        opts.customerId,
        linkedInvId,
        opts.jobOrderId,
        opts.paymentDate,
        advance,
        opts.method || "Cash",
        `Advance payment for ${opts.orderNumber}`
      );
    }
  } else if (existingAdv) {
    tx.prepare(`DELETE FROM payments WHERE id = ?`).run(Number(existingAdv.id));
  }
}
function linkJobOrderPaymentsToInvoice(tx, jobOrderId, invoiceId) {
  tx.prepare(`UPDATE payments SET invoice_id = ? WHERE job_order_id = ? AND invoice_id IS NULL`).run(
    invoiceId,
    jobOrderId
  );
}
var MASTER_KEYS = /* @__PURE__ */ new Set([
  "machine_categories",
  "machines",
  "product_categories",
  "products",
  "paper_types",
  "gsm_options",
  "paper_sizes",
  "printing_colours",
  "finishing_options"
]);
function createApiRouter() {
  const router = Router();
  router.get("/health", (_req, res) => {
    try {
      const db = getDb();
      db.prepare("SELECT 1 AS ok").get();
      res.json({
        ok: true,
        db_engine: "SQLite 3 (WAL Mode)",
        db_connected: true,
        app_version: APP_VERSION,
        uptime_seconds: Math.floor(process.uptime()),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    } catch {
      res.status(500).json({ ok: false, db_connected: false, error: "Database unavailable" });
    }
  });
  router.get("/auth/status", (_req, res) => {
    const db = getDb();
    const count = Number(db.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
    const settings = getSettingsMap();
    const envAdminConfigured = Boolean(process.env.ADMIN_PASSWORD?.trim());
    res.json({
      setupRequired: count === 0 && !envAdminConfigured,
      hasUsers: count > 0,
      companyName: settings.company_name || "US PRINTINGS",
      tagline: settings.tagline || "Customized Printing Solutions",
      currency: settings.currency || "PKR"
    });
  });
  router.post("/auth/setup", (req, res) => {
    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    if (process.env.ADMIN_PASSWORD?.trim()) {
      res.status(403).json({
        error: "An administrator account is already configured via environment secrets (ADMIN_USERNAME / ADMIN_PASSWORD). Please switch to Sign In."
      });
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const count = Number(tx.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
        if (count > 0) throw new Error("ALREADY_INITIALIZED");
        const roleRow = tx.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
        if (!roleRow) throw new Error("MISSING_ROLE");
        const { hash, salt } = hashPassword(parsed.data.password);
        const info = tx.prepare(
          `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active, last_login_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'))`
        ).run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, Number(roleRow.id));
        return Number(info.lastInsertRowid);
      });
      const token = createSession(created);
      const user = loadUserWithPermissions(created);
      writeAuditLog({ id: created, username: user?.username || parsed.data.username }, "SETUP_ADMIN", "User", created, "Initial administrator account claimed.");
      res.status(201).json({ token, user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ALREADY_INITIALIZED") {
        res.status(403).json({ error: "Administrator account has already been configured. Please sign in." });
        return;
      }
      res.status(500).json({ error: "Failed to initialize administrator account." });
    }
  });
  const loginAttempts = /* @__PURE__ */ new Map();
  const LOGIN_WINDOW_MS = 15 * 60 * 1e3;
  const LOGIN_MAX_ATTEMPTS = 15;
  router.post("/auth/login", (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const attemptKey = `${req.ip || "local"}:${parsed.data.username.toLowerCase()}`;
    const nowMs = Date.now();
    const attempt = loginAttempts.get(attemptKey);
    if (attempt && attempt.resetAt > nowMs && attempt.count >= LOGIN_MAX_ATTEMPTS) {
      const waitMin = Math.max(1, Math.ceil((attempt.resetAt - nowMs) / 6e4));
      res.status(429).json({ error: `Too many failed sign-in attempts. Please wait ${waitMin} minute(s) and try again.` });
      return;
    }
    const db = getDb();
    const row = db.prepare(`SELECT id, username, password_hash, password_salt, is_active FROM users WHERE lower(username) = ?`).get(parsed.data.username.toLowerCase());
    if (!row || !verifyPassword(parsed.data.password, String(row.password_hash), String(row.password_salt))) {
      const nextCount = attempt && attempt.resetAt > nowMs ? attempt.count + 1 : 1;
      loginAttempts.set(attemptKey, { count: nextCount, resetAt: nowMs + LOGIN_WINDOW_MS });
      if (loginAttempts.size > 500) {
        for (const [k, v] of loginAttempts) {
          if (v.resetAt <= nowMs) loginAttempts.delete(k);
        }
      }
      res.status(401).json({ error: "Invalid username or password." });
      return;
    }
    if (Number(row.is_active) !== 1) {
      res.status(403).json({ error: "This user account is deactivated. Contact an administrator." });
      return;
    }
    loginAttempts.delete(attemptKey);
    const userId = Number(row.id);
    db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(userId);
    const token = createSession(userId);
    const user = loadUserWithPermissions(userId);
    writeAuditLog({ id: userId, username: String(row.username) }, "LOGIN", "Auth", userId, "User signed into US Printings ERP.");
    res.json({ token, user });
  });
  router.post("/auth/logout", requireAuth, (req, res) => {
    if (req.sessionTokenHash) revokeSession(req.sessionTokenHash);
    if (req.authUser) writeAuditLog(req.authUser, "LOGOUT", "Auth", req.authUser.id, "User signed out.");
    res.json({ ok: true });
  });
  router.get("/auth/me", requireAuth, (req, res) => {
    res.json({ user: req.authUser });
  });
  router.use(requireAuth);
  router.get("/search", (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    if (!q || q.length < 2) {
      res.json({ results: [] });
      return;
    }
    const db = getDb();
    const like = `%${q}%`;
    const results = [];
    for (const c of db.prepare(
      `SELECT id, customer_code, name, company_name, mobile FROM customers
         WHERE lower(name) LIKE ? OR lower(company_name) LIKE ? OR lower(mobile) LIKE ? OR lower(customer_code) LIKE ?
         LIMIT 5`
    ).all(like, like, like, like)) {
      results.push({
        type: "customer",
        id: Number(c.id),
        ref: String(c.customer_code),
        title: String(c.name),
        subtitle: String(c.company_name || "Individual Account"),
        meta: String(c.mobile),
        customer_id: Number(c.id)
      });
    }
    for (const jo of db.prepare(
      `SELECT jo.id, jo.order_number, jo.product_name, jo.status, jo.customer_id, c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN job_order_items joi ON joi.job_order_id = jo.id
         WHERE lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(joi.product_name, '')) LIKE ?
         GROUP BY jo.id
         LIMIT 6`
    ).all(like, like, like, like)) {
      results.push({
        type: "job_order",
        id: Number(jo.id),
        ref: String(jo.order_number),
        title: String(jo.product_name),
        subtitle: String(jo.customer_name),
        meta: String(jo.status),
        customer_id: Number(jo.customer_id),
        job_order_id: Number(jo.id)
      });
    }
    const allowFinancials = canViewFinancials(req.authUser);
    if (allowFinancials) {
      for (const inv of db.prepare(
        `SELECT i.id, i.invoice_number, i.status, i.total_amount, i.customer_id, c.name AS customer_name
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
           LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
           WHERE lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(ii.product_name, '')) LIKE ?
           GROUP BY i.id
           LIMIT 5`
      ).all(like, like, like)) {
        results.push({
          type: "invoice",
          id: Number(inv.id),
          ref: String(inv.invoice_number),
          title: `Invoice \u2014 ${String(inv.customer_name)}`,
          subtitle: `Total ${Number(inv.total_amount).toLocaleString()}`,
          meta: String(inv.status),
          customer_id: Number(inv.customer_id)
        });
      }
    }
    for (const ms of db.prepare(
      `SELECT ms.id, ms.slip_number, ms.machine_name, ms.job_order_id, jo.order_number, c.name AS customer_name
         FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         JOIN customers c ON c.id = jo.customer_id
         WHERE lower(ms.slip_number) LIKE ? OR lower(ms.machine_name) LIKE ? OR lower(jo.order_number) LIKE ?
         LIMIT 5`
    ).all(like, like, like)) {
      results.push({
        type: "machine_slip",
        id: Number(ms.id),
        ref: String(ms.slip_number),
        title: `Machine Slip \xB7 ${String(ms.order_number)}`,
        subtitle: `${String(ms.customer_name)}`,
        meta: String(ms.machine_name),
        job_order_id: Number(ms.job_order_id)
      });
    }
    if (allowFinancials) {
      for (const pay of db.prepare(
        `SELECT p.id, p.receipt_number, p.amount, p.method, p.customer_id, c.name AS customer_name
           FROM payments p JOIN customers c ON c.id = p.customer_id
           WHERE lower(p.receipt_number) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(c.name) LIKE ?
           LIMIT 5`
      ).all(like, like, like)) {
        results.push({
          type: "payment",
          id: Number(pay.id),
          ref: String(pay.receipt_number),
          title: `Receipt \u2014 ${String(pay.customer_name)}`,
          subtitle: `${String(pay.method)}`,
          meta: Number(pay.amount).toLocaleString(),
          customer_id: Number(pay.customer_id)
        });
      }
    }
    for (const prd of db.prepare(
      `SELECT p.id, p.code, p.name, pc.name AS category_name, p.unit
         FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE lower(p.name) LIKE ? OR lower(p.code) LIKE ?
         LIMIT 5`
    ).all(like, like)) {
      results.push({
        type: "product",
        id: Number(prd.id),
        ref: String(prd.code),
        title: String(prd.name),
        subtitle: String(prd.category_name || "Uncategorized"),
        meta: String(prd.unit || "pcs")
      });
    }
    res.json({ results });
  });
  router.get("/system/info", requireAnyPermission(["settings.manage", "backups.manage"]), (_req, res) => {
    const db = getDb();
    const tables = [
      "customers",
      "job_orders",
      "job_order_items",
      "machine_slips",
      "invoices",
      "payments",
      "expenses",
      "suppliers",
      "purchases",
      "employees",
      "machines",
      "products",
      "users",
      "audit_logs"
    ];
    const table_counts = {};
    for (const t of tables) {
      table_counts[t] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()?.c ?? 0);
    }
    res.json({
      ok: true,
      db_engine: "SQLite 3 (WAL Mode)",
      db_path: DB_PATH,
      db_connected: true,
      db_size_bytes: getDbFileSize(),
      app_version: APP_VERSION,
      table_counts,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  router.get("/dashboard", (req, res) => {
    const allowFinancials = canViewFinancials(req.authUser);
    const db = getDb();
    const balanceTotals = getCustomerBalanceTotals(db);
    const totalSales = balanceTotals.invoiced;
    const paymentsReceived = balanceTotals.paid;
    const pendingReceivables = balanceTotals.pending;
    const totalExpenses = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses`).get()?.s ?? 0
    );
    const activeJobOrders = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE status NOT IN ('Delivered', 'Cancelled')`).get()?.c ?? 0
    );
    const totalCustomers = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM customers WHERE is_active = 1`).get()?.c ?? 0
    );
    const latestMonthRow = db.prepare(
      `SELECT MAX(ym) AS max_ym FROM (
           SELECT substr(invoice_date, 1, 7) AS ym FROM invoices
           UNION
           SELECT substr(expense_date, 1, 7) AS ym FROM expenses
           UNION
           SELECT substr(payment_date, 1, 7) AS ym FROM payments
         )`
    ).get();
    const anchorYm = String(latestMonthRow?.max_ym || (/* @__PURE__ */ new Date()).toISOString().slice(0, 7));
    const [ay, am] = anchorYm.split("-").map((n) => parseInt(n, 10));
    const monthsList = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(ay, am - 1 - i, 1));
      monthsList.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    }
    const salesByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(invoice_date, 1, 7) AS ym, SUM(total_amount) AS total FROM invoices WHERE status NOT IN ('Cancelled', 'Void') GROUP BY ym`).all()) salesByMonth.set(String(r.ym), Number(r.total ?? 0));
    const expByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(expense_date, 1, 7) AS ym, SUM(amount) AS total FROM expenses GROUP BY ym`).all()) {
      expByMonth.set(String(r.ym), Number(r.total ?? 0));
    }
    const payByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(payment_date, 1, 7) AS ym, SUM(amount) AS total FROM payments GROUP BY ym`).all()) {
      payByMonth.set(String(r.ym), Number(r.total ?? 0));
    }
    const monthly_overview = monthsList.map((ym) => {
      const sales = salesByMonth.get(ym) ?? 0;
      const expenses = expByMonth.get(ym) ?? 0;
      const payments = payByMonth.get(ym) ?? 0;
      return { month: getMonthLabel(ym), sales, expenses, payments, profit: calculateProfit(sales, expenses) };
    });
    const currentMonthSales = salesByMonth.get(anchorYm) ?? 0;
    const currentMonthExpenses = expByMonth.get(anchorYm) ?? 0;
    const monthlyProfit = calculateProfit(currentMonthSales, currentMonthExpenses);
    const job_status_breakdown = db.prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount FROM job_orders GROUP BY status ORDER BY count DESC`).all().map((r) => ({ status: String(r.status), count: Number(r.count), amount: Number(r.amount) }));
    const recent_orders = db.prepare(
      `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         ORDER BY jo.order_date DESC, jo.id DESC
         LIMIT 8`
    ).all();
    const notifications = [];
    for (const u of db.prepare(`SELECT order_number, product_name, due_date, status FROM job_orders WHERE priority = 'Urgent' AND status NOT IN ('Delivered', 'Cancelled') ORDER BY due_date ASC LIMIT 3`).all()) {
      notifications.push({
        id: `urg-${u.order_number}`,
        title: `Urgent Order ${u.order_number}`,
        detail: `${u.product_name} \xB7 ${u.status} \xB7 Due ${u.due_date}`,
        severity: "urgent",
        date: String(u.due_date)
      });
    }
    const unpaidCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status IN ('Unpaid', 'Partially Paid')`).get()?.c ?? 0
    );
    if (allowFinancials && unpaidCount > 0) {
      notifications.push({
        id: "unpaid-invoices",
        title: `${unpaidCount} Open Invoice${unpaidCount > 1 ? "s" : ""}`,
        detail: `Outstanding receivables across customer ledgers.`,
        severity: "warning",
        date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)
      });
    }
    for (const m of db.prepare(`SELECT code, name FROM machines WHERE status = 'Maintenance' LIMIT 2`).all()) {
      notifications.push({
        id: `maint-${m.code}`,
        title: "Machine Maintenance",
        detail: `${m.name} (${m.code}) is marked under maintenance.`,
        severity: "info",
        date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)
      });
    }
    res.json({
      financials_restricted: !allowFinancials,
      kpis: {
        total_sales: allowFinancials ? totalSales : 0,
        payments_received: allowFinancials ? paymentsReceived : 0,
        pending_receivables: allowFinancials ? pendingReceivables : 0,
        total_expenses: allowFinancials ? totalExpenses : 0,
        active_job_orders: activeJobOrders,
        total_customers: totalCustomers,
        monthly_profit: allowFinancials ? monthlyProfit : 0,
        current_month_sales: allowFinancials ? currentMonthSales : 0,
        current_month_expenses: allowFinancials ? currentMonthExpenses : 0
      },
      monthly_overview: allowFinancials ? monthly_overview : monthly_overview.map((m) => ({ ...m, sales: 0, expenses: 0, payments: 0, profit: 0 })),
      job_status_breakdown: allowFinancials ? job_status_breakdown : job_status_breakdown.map((s) => ({ ...s, amount: 0 })),
      recent_orders: allowFinancials ? recent_orders : recent_orders.map((o) => maskJobOrderFinancials(o)),
      notifications
    });
  });
  router.get("/customers", requirePermission("customers.view"), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const typeFilter = String(req.query.type || "all").trim();
    const statusFilter = String(req.query.status || "all").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR lower(c.mobile) LIKE ? OR lower(c.whatsapp) LIKE ? OR lower(c.customer_code) LIKE ?)`);
      params.push(like, like, like, like, like);
    }
    if (typeFilter && typeFilter !== "all") {
      conditions.push(`c.customer_type = ?`);
      params.push(typeFilter);
    }
    if (statusFilter === "active") conditions.push(`c.is_active = 1`);
    else if (statusFilter === "inactive") conditions.push(`c.is_active = 0`);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT c.*,
                COALESCE((SELECT SUM(i.total_amount) FROM invoices i WHERE i.customer_id = c.id AND i.status NOT IN ('Cancelled', 'Void')), 0) AS total_invoiced,
                COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.customer_id = c.id), 0) AS total_paid,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Debit'), 0) AS total_debit_adj,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Credit'), 0) AS total_credit_adj,
                COALESCE((SELECT COUNT(*) FROM job_orders jo WHERE jo.customer_id = c.id), 0) AS job_order_count
         FROM customers c
         ${where}
         ORDER BY c.id DESC`
    ).all(...params);
    const customers = rows.map((r) => ({
      ...r,
      total_invoiced: Number(r.total_invoiced ?? 0),
      total_paid: Number(r.total_paid ?? 0),
      job_order_count: Number(r.job_order_count ?? 0),
      pending_balance: calculatePendingBalance(
        Number(r.opening_balance ?? 0),
        Number(r.total_invoiced ?? 0),
        Number(r.total_paid ?? 0),
        Number(r.total_debit_adj ?? 0),
        Number(r.total_credit_adj ?? 0)
      )
    }));
    res.json({ customers });
  });
  router.get("/customers/:id/profile", requirePermission("customers.view"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const db = getDb();
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!customer) {
      res.status(404).json({ error: "Customer not found" });
      return;
    }
    const job_orders = db.prepare(
      `SELECT jo.*, m.name AS machine_name,
                (SELECT COUNT(*) FROM machine_slips ms WHERE ms.job_order_id = jo.id) AS slip_count,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number
         FROM job_orders jo
         LEFT JOIN machines m ON m.id = jo.machine_id
         WHERE jo.customer_id = ?
         ORDER BY jo.order_date DESC, jo.id DESC`
    ).all(id);
    const invoices = db.prepare(
      `SELECT i.*, jo.order_number,
                (SELECT GROUP_CONCAT(ii.product_name, ', ') FROM invoice_items ii WHERE ii.invoice_id = i.id) AS product_summary
         FROM invoices i
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.customer_id = ?
         ORDER BY i.invoice_date DESC, i.id DESC`
    ).all(id);
    const payments = db.prepare(
      `SELECT p.*, i.invoice_number
         FROM payments p
         LEFT JOIN invoices i ON i.id = p.invoice_id
         WHERE p.customer_id = ?
         ORDER BY p.payment_date DESC, p.id DESC`
    ).all(id);
    const adjustments = db.prepare(`SELECT * FROM ledger_adjustments WHERE customer_id = ? ORDER BY adjustment_date DESC, id DESC`).all(id);
    const slipIds = db.prepare(
      `SELECT ms.id FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         WHERE jo.customer_id = ?
         ORDER BY ms.slip_date DESC, ms.id DESC`
    ).all(id);
    const machine_slips = slipIds.map((s) => buildProductionSlipPayload(db, Number(s.id))).filter((s) => s !== null);
    const totals = getCustomerBalanceTotals(db, id);
    const totalSales = job_orders.filter((j) => String(j.status) !== "Cancelled").reduce((acc, j) => acc + Number(j.total_amount ?? 0), 0);
    const activeOrders = job_orders.filter((j) => !["Delivered", "Cancelled"].includes(String(j.status))).length;
    const completedOrders = job_orders.filter((j) => ["Completed", "Delivered"].includes(String(j.status))).length;
    const ledger = buildCustomerLedger(
      totals.opening,
      String(customer.registration_date),
      invoices.map((i) => ({
        id: Number(i.id),
        invoice_number: String(i.invoice_number),
        invoice_date: String(i.invoice_date),
        total_amount: Number(i.total_amount),
        status: String(i.status),
        notes: String(i.notes || "")
      })),
      payments.map((p) => ({
        id: Number(p.id),
        receipt_number: String(p.receipt_number),
        payment_date: String(p.payment_date),
        amount: Number(p.amount),
        method: String(p.method),
        reference_no: String(p.reference_no || "")
      })),
      adjustments.map((a) => ({
        id: Number(a.id),
        adjustment_number: String(a.adjustment_number),
        adjustment_date: String(a.adjustment_date),
        type: String(a.type),
        amount: Number(a.amount),
        reason: String(a.reason || "")
      })),
      job_orders.map((jo) => ({
        id: Number(jo.id),
        order_number: String(jo.order_number),
        order_date: String(jo.order_date),
        product_name: String(jo.product_name),
        total_amount: Number(jo.total_amount),
        status: String(jo.status)
      }))
    );
    const monthlyMap = /* @__PURE__ */ new Map();
    for (const inv of invoices) {
      if (String(inv.status) === "Cancelled") continue;
      const ym = String(inv.invoice_date).slice(0, 7);
      const cur = monthlyMap.get(ym) || { sales: 0, payments: 0 };
      cur.sales += Number(inv.total_amount ?? 0);
      monthlyMap.set(ym, cur);
    }
    for (const pay of payments) {
      const ym = String(pay.payment_date).slice(0, 7);
      const cur = monthlyMap.get(ym) || { sales: 0, payments: 0 };
      cur.payments += Number(pay.amount ?? 0);
      monthlyMap.set(ym, cur);
    }
    const monthly_sales = Array.from(monthlyMap.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([ym, vals]) => ({ month: getMonthLabel(ym), sales: vals.sales, payments: vals.payments }));
    res.json({
      customer: {
        ...customer,
        total_invoiced: totals.invoiced,
        total_paid: totals.paid,
        pending_balance: totals.pending,
        job_order_count: job_orders.length
      },
      summary: {
        opening_balance: totals.opening,
        total_sales: totalSales,
        total_invoiced: totals.invoiced,
        total_payments: totals.paid,
        total_debit_adjustments: totals.debitAdj,
        total_credit_adjustments: totals.creditAdj,
        pending_balance: totals.pending,
        active_orders: activeOrders,
        completed_orders: completedOrders
      },
      job_orders,
      invoices,
      payments,
      machine_slips,
      adjustments,
      ledger,
      monthly_sales
    });
  });
  router.post("/customers/:id/adjustments", requirePermission("payments.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const parsed = ledgerAdjustmentSchema.safeParse({ ...req.body, customer_id: id });
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(id);
        if (!cust) throw new Error("NOT_FOUND");
        const settings = getSettingsMap();
        const adjNo = nextSequenceForTable("ledger_adjustments", "adjustment_number", settings.prefix_adjustment || "ADJ", 4, tx);
        const info = tx.prepare(
          `INSERT INTO ledger_adjustments (adjustment_number, customer_id, adjustment_date, type, amount, reason, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(adjNo, id, parsed.data.adjustment_date, parsed.data.type, parsed.data.amount, parsed.data.reason, req.authUser?.username || "system");
        return { id: Number(info.lastInsertRowid), adjNo, name: String(cust.name) };
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, "ADJUSTMENT", "Customer", created.adjNo, `${parsed.data.type} adjustment of ${parsed.data.amount} for ${created.name}: ${parsed.data.reason}`);
      }
      res.status(201).json({ adjustment: getDb().prepare(`SELECT * FROM ledger_adjustments WHERE id = ?`).get(created.id) });
    } catch (err) {
      if (err instanceof Error && err.message === "NOT_FOUND") {
        res.status(404).json({ error: "Customer not found" });
        return;
      }
      res.status(500).json({ error: "Failed to post ledger adjustment" });
    }
  });
  router.post("/customers", requirePermission("customers.manage"), (req, res) => {
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const settings = getSettingsMap();
    const regDate = parsed.data.registration_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const { created, code } = withTransaction((tx) => {
      const nextCode = nextSequenceForTable("customers", "customer_code", settings.prefix_customer || "CUST", 4, tx);
      const info = tx.prepare(
        `INSERT INTO customers (
             customer_code, name, company_name, mobile, whatsapp, address,
             customer_type, opening_balance, notes, registration_date, is_active
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        nextCode,
        parsed.data.name,
        parsed.data.company_name,
        parsed.data.mobile,
        parsed.data.whatsapp || parsed.data.mobile,
        parsed.data.address,
        parsed.data.customer_type,
        parsed.data.opening_balance,
        parsed.data.notes,
        regDate,
        parsed.data.is_active
      );
      return {
        code: nextCode,
        created: tx.prepare(`SELECT * FROM customers WHERE id = ?`).get(Number(info.lastInsertRowid))
      };
    });
    if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Customer", code, `Added customer ${parsed.data.name}`);
    res.status(201).json({ customer: created });
  });
  router.put("/customers/:id", requirePermission("customers.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Customer not found" });
      return;
    }
    db.prepare(
      `UPDATE customers
       SET name = ?, company_name = ?, mobile = ?, whatsapp = ?, address = ?,
           customer_type = ?, opening_balance = ?, notes = ?, registration_date = ?,
           is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      parsed.data.name,
      parsed.data.company_name,
      parsed.data.mobile,
      parsed.data.whatsapp,
      parsed.data.address,
      parsed.data.customer_type,
      parsed.data.opening_balance,
      parsed.data.notes,
      parsed.data.registration_date || String(existing.registration_date),
      parsed.data.is_active,
      id
    );
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Customer", String(existing.customer_code), `Updated customer ${parsed.data.name}`);
    res.json({ customer: db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id) });
  });
  router.delete("/customers/:id", requirePermission("customers.delete"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Customer not found" });
      return;
    }
    const jobOrders = Number(db.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE customer_id = ?`).get(id)?.c ?? 0);
    const invoices = Number(db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?`).get(id)?.c ?? 0);
    const payments = Number(db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE customer_id = ?`).get(id)?.c ?? 0);
    const adjustments = Number(db.prepare(`SELECT COUNT(*) AS c FROM ledger_adjustments WHERE customer_id = ?`).get(id)?.c ?? 0);
    const check = canSafelyDeleteCustomer({ jobOrders, invoices, payments });
    if (!check.allowed || adjustments > 0) {
      res.status(409).json({
        error: !check.allowed ? check.reason : "Cannot delete customer with recorded ledger adjustments. Deactivate the account instead.",
        linked: { jobOrders, invoices, payments, adjustments }
      });
      return;
    }
    db.prepare(`DELETE FROM customers WHERE id = ?`).run(id);
    if (req.authUser) writeAuditLog(req.authUser, "DELETE", "Customer", String(existing.customer_code), `Deleted customer ${existing.name}`);
    res.json({ ok: true });
  });
  router.get("/job-orders", (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const status = String(req.query.status || "all").trim();
    const machineId = String(req.query.machine_id || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR EXISTS (SELECT 1 FROM job_order_items joi WHERE joi.job_order_id = jo.id AND lower(joi.product_name) LIKE ?))`);
      params.push(like, like, like, like, like);
    }
    if (status && status !== "all") {
      conditions.push(`jo.status = ?`);
      params.push(status);
    }
    if (machineId && Number.isInteger(Number(machineId))) {
      conditions.push(`jo.machine_id = ?`);
      params.push(Number(machineId));
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                m.name AS machine_name,
                (SELECT COUNT(*) FROM machine_slips ms WHERE ms.job_order_id = jo.id) AS slip_count,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number,
                COALESCE((SELECT SUM(p.amount) FROM payments p
                          WHERE p.job_order_id = jo.id
                             OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                                   SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = jo.id AND i2.status != 'Cancelled'
                                 ))), jo.advance_received) AS total_paid
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         ${where}
         ORDER BY jo.order_date DESC, jo.id DESC`
    ).all(...params);
    const allowFinance = canViewFinancials(req.authUser);
    res.json({
      job_orders: allowFinance ? rows.map((r) => ({
        ...r,
        total_paid: Math.round(Number(r.total_paid ?? 0) * 100) / 100
      })) : rows.map((r) => maskJobOrderFinancials(r))
    });
  });
  router.get("/job-orders/:id", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid job order ID" });
      return;
    }
    const db = getDb();
    const order = db.prepare(
      `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile, c.address AS customer_address,
                m.name AS machine_name,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number,
                COALESCE((SELECT SUM(p.amount) FROM payments p
                          WHERE p.job_order_id = jo.id
                             OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                                   SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = jo.id AND i2.status != 'Cancelled'
                                 ))), jo.advance_received) AS total_paid
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         WHERE jo.id = ?`
    ).get(id);
    if (!order) {
      res.status(404).json({ error: "Job order not found" });
      return;
    }
    const items = db.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(id);
    const history = db.prepare(`SELECT * FROM production_history WHERE job_order_id = ? ORDER BY id DESC`).all(id);
    const slipIds = db.prepare(`SELECT id FROM machine_slips WHERE job_order_id = ? ORDER BY id DESC`).all(id);
    const slips = slipIds.map((s) => buildProductionSlipPayload(db, Number(s.id))).filter((s) => s !== null);
    const allowFinance = canViewFinancials(req.authUser);
    const payments = allowFinance ? db.prepare(
      `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.job_order_id = ?
                OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                      SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = ? AND i2.status != 'Cancelled'
                    ))
             ORDER BY p.payment_date ASC, p.id ASC`
    ).all(id, id) : [];
    const safeItems = allowFinance ? items : items.map((it) => ({ ...it, unit_rate: 0, line_total: 0 }));
    const safeOrder = allowFinance ? {
      ...order,
      total_paid: Math.round(Number(order.total_paid ?? 0) * 100) / 100,
      items: safeItems,
      payments
    } : { ...maskJobOrderFinancials(order), items: safeItems };
    res.json({ job_order: safeOrder, items: safeItems, history, slips, payments });
  });
  router.post("/job-orders", requirePermission("orders.manage"), (req, res) => {
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const data = parsed.data;
    const itemsInput = data.items && data.items.length > 0 ? data.items : data.product_name ? [{
      product_id: data.product_id ?? null,
      product_category: data.product_category || "",
      product_name: data.product_name,
      quantity: data.quantity || 1,
      custom_width: data.custom_width || "",
      custom_height: data.custom_height || "",
      unit: data.unit || "pcs",
      paper_type: data.paper_type || "",
      gsm: data.gsm || "",
      paper_size: data.paper_size || "",
      printing_colours: data.colour || "",
      printing_sides: data.printing_sides || "Double Side",
      machine_id: data.machine_id ?? null,
      finishing: data.finishing || "",
      special_instructions: data.notes || "",
      unit_rate: data.unit_price || 0
    }] : [];
    if (itemsInput.length === 0) {
      res.status(400).json({ error: "Please add at least one product item to this job order." });
      return;
    }
    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        const settings = getSettingsMap();
        const orderNumber = nextSequenceForTable("job_orders", "order_number", settings.prefix_job_order || "JO", 4, tx);
        const fin = calculateOrderFinancials(itemsInput, data.discount_amount, data.advance_received);
        const first = itemsInput[0];
        const summaryProduct = itemsInput.length > 1 ? `${first.product_name} (+${itemsInput.length - 1} more)` : first.product_name;
        const totalQty = itemsInput.reduce((s, it) => s + it.quantity, 0);
        let machineName = "";
        if (first.machine_id) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(first.machine_id);
          machineName = m ? String(m.name) : "";
        }
        const info = tx.prepare(
          `INSERT INTO job_orders (
               order_number, customer_id, product_id, product_category, product_name,
               paper_type, gsm, paper_size, colour, printing_sides, custom_width, custom_height,
               unit, finishing, quantity, unit_price, subtotal, discount_amount, total_amount,
               advance_received, remaining_balance, machine_id, status, priority, order_date, due_date, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orderNumber,
          data.customer_id,
          first.product_id ?? null,
          first.product_category,
          summaryProduct,
          first.paper_type,
          first.gsm,
          first.paper_size,
          first.printing_colours,
          first.printing_sides,
          first.custom_width,
          first.custom_height,
          first.unit,
          first.finishing,
          totalQty,
          first.unit_rate,
          fin.subtotal,
          fin.discount,
          fin.total,
          fin.advance,
          fin.remaining,
          first.machine_id ?? null,
          data.status,
          data.priority,
          data.order_date,
          data.due_date,
          data.notes
        );
        const jobOrderId = Number(info.lastInsertRowid);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of itemsInput) {
          let mName = "";
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : "";
          }
          insItem.run(
            jobOrderId,
            it.product_id ?? null,
            it.product_category,
            it.product_name,
            it.quantity,
            it.custom_width,
            it.custom_height,
            it.unit,
            it.paper_type,
            it.gsm,
            it.paper_size,
            it.printing_colours,
            it.printing_sides,
            it.machine_id ?? null,
            mName,
            it.finishing,
            it.special_instructions,
            it.unit_rate,
            calculateJobOrderTotal(it.quantity, it.unit_rate)
          );
        }
        if (fin.advance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId,
            orderNumber,
            customerId: data.customer_id,
            desiredAdvance: fin.advance,
            paymentDate: data.order_date,
            method: data.advance_method || "Cash",
            invoiceId: null
          });
          recomputeInvoiceAndJobOrder(tx, null, jobOrderId);
        }
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, '', ?, ?, ?, ?, ?)`
        ).run(jobOrderId, data.status, first.machine_id ?? null, machineName, req.authUser?.username || "system", "Job order created");
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "JobOrder", orderNumber, `Created order for ${cust.name} (${itemsInput.length} item(s), total ${fin.total})`);
        }
        return jobOrderId;
      });
      const created = getDb().prepare(
        `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
           FROM job_orders jo JOIN customers c ON c.id = jo.customer_id LEFT JOIN machines m ON m.id = jo.machine_id WHERE jo.id = ?`
      ).get(createdId);
      res.status(201).json({ job_order: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "One or more referenced products or machines do not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to create job order" });
    }
  });
  router.put("/job-orders/:id", requirePermission("orders.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid order ID" });
      return;
    }
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const data = parsed.data;
    if (!data.items || data.items.length === 0) {
      res.status(400).json({ error: "Provide at least one product item." });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error("NOT_FOUND");
        const cust = tx.prepare(`SELECT id FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        const fin = calculateOrderFinancials(data.items, data.discount_amount, data.advance_received);
        const first = data.items[0];
        const summaryProduct = data.items.length > 1 ? `${first.product_name} (+${data.items.length - 1} more)` : first.product_name;
        const totalQty = data.items.reduce((s, it) => s + it.quantity, 0);
        tx.prepare(
          `UPDATE job_orders
           SET customer_id = ?, product_id = ?, product_category = ?, product_name = ?,
               paper_type = ?, gsm = ?, paper_size = ?, colour = ?, printing_sides = ?,
               custom_width = ?, custom_height = ?, unit = ?, finishing = ?, quantity = ?,
               unit_price = ?, subtotal = ?, discount_amount = ?, total_amount = ?,
               advance_received = ?, remaining_balance = ?, machine_id = ?, status = ?,
               priority = ?, order_date = ?, due_date = ?, notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          data.customer_id,
          first.product_id ?? null,
          first.product_category,
          summaryProduct,
          first.paper_type,
          first.gsm,
          first.paper_size,
          first.printing_colours,
          first.printing_sides,
          first.custom_width,
          first.custom_height,
          first.unit,
          first.finishing,
          totalQty,
          first.unit_rate,
          fin.subtotal,
          fin.discount,
          fin.total,
          fin.advance,
          fin.remaining,
          first.machine_id ?? null,
          data.status,
          data.priority,
          data.order_date,
          data.due_date,
          data.notes,
          id
        );
        tx.prepare(`DELETE FROM job_order_items WHERE job_order_id = ?`).run(id);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of data.items) {
          let mName = "";
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : "";
          }
          insItem.run(
            id,
            it.product_id ?? null,
            it.product_category,
            it.product_name,
            it.quantity,
            it.custom_width,
            it.custom_height,
            it.unit,
            it.paper_type,
            it.gsm,
            it.paper_size,
            it.printing_colours,
            it.printing_sides,
            it.machine_id ?? null,
            mName,
            it.finishing,
            it.special_instructions,
            it.unit_rate,
            calculateJobOrderTotal(it.quantity, it.unit_rate)
          );
        }
        const activeInvId = getActiveInvoiceIdForJobOrder(tx, id);
        syncJobOrderAdvancePayment(tx, {
          jobOrderId: id,
          orderNumber: String(existing.order_number),
          customerId: data.customer_id,
          desiredAdvance: fin.advance,
          paymentDate: data.order_date,
          method: data.advance_method || "Cash",
          invoiceId: activeInvId
        });
        recomputeInvoiceAndJobOrder(tx, activeInvId, id);
        if (String(existing.status) !== data.status) {
          tx.prepare(
            `INSERT INTO production_history (job_order_id, previous_status, new_status, changed_by, notes)
             VALUES (?, ?, ?, ?, ?)`
          ).run(id, String(existing.status), data.status, req.authUser?.username || "system", "Order updated");
        }
        if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "JobOrder", String(existing.order_number), `Updated job order details (${data.items.length} item(s))`);
      });
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "One or more referenced products or machines do not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to update job order" });
    }
  });
  router.patch("/job-orders/:id/status", requirePermission("orders.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid order ID" });
      return;
    }
    const parsed = jobOrderStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status, machine_id FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error("NOT_FOUND");
        const machineId = parsed.data.machine_id ?? (existing.machine_id ? Number(existing.machine_id) : null);
        let machineName = "";
        if (machineId) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(machineId);
          machineName = m ? String(m.name) : "";
        }
        tx.prepare(`UPDATE job_orders SET status = ?, machine_id = COALESCE(?, machine_id), updated_at = datetime('now') WHERE id = ?`).run(
          parsed.data.status,
          parsed.data.machine_id ?? null,
          id
        );
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          String(existing.status),
          parsed.data.status,
          machineId,
          machineName,
          req.authUser?.username || "system",
          parsed.data.notes || `Status changed to ${parsed.data.status}`
        );
        if (req.authUser) {
          writeAuditLog(req.authUser, "STATUS", "JobOrder", String(existing.order_number), `${existing.status} \u2192 ${parsed.data.status}`);
        }
      });
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof Error && err.message === "NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      res.status(500).json({ error: "Failed to update status" });
    }
  });
  router.post("/job-orders/:id/assign-machine", requirePermission("orders.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid order ID" });
      return;
    }
    const parsed = assignMachineSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const slipId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT id, order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error("ORDER_NOT_FOUND");
        const machine = tx.prepare(`SELECT id, name, assigned_operator FROM machines WHERE id = ?`).get(parsed.data.machine_id);
        if (!machine) throw new Error("MACHINE_NOT_FOUND");
        const operatorName = parsed.data.operator_name || String(machine.assigned_operator || "");
        const slipDate = parsed.data.slip_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
        const settings = getSettingsMap();
        const slipNumber = nextSequenceForTable("machine_slips", "slip_number", settings.prefix_machine_slip || "MS", 4, tx);
        tx.prepare(
          `UPDATE job_orders SET machine_id = ?, assigned_operator = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(Number(machine.id), operatorName, parsed.data.new_status, id);
        tx.prepare(
          `UPDATE job_order_items SET machine_id = ?, machine_name = ? WHERE job_order_id = ?`
        ).run(Number(machine.id), String(machine.name), id);
        const info = tx.prepare(
          `INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, operator_name, slip_date, production_notes, reprint_count, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
        ).run(
          slipNumber,
          id,
          Number(machine.id),
          String(machine.name),
          operatorName,
          slipDate,
          parsed.data.production_notes,
          req.authUser?.username || "system"
        );
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          String(order.status),
          parsed.data.new_status,
          Number(machine.id),
          String(machine.name),
          req.authUser?.username || "system",
          `Issued slip ${slipNumber} to ${machine.name}${operatorName ? ` (Operator: ${operatorName})` : ""}`
        );
        if (req.authUser) {
          writeAuditLog(req.authUser, "MACHINE_SLIP", "JobOrder", String(order.order_number), `Assigned to ${machine.name} and generated slip ${slipNumber}`);
        }
        return Number(info.lastInsertRowid);
      });
      const slip = buildProductionSlipPayload(getDb(), slipId);
      res.status(201).json({ slip });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      if (msg === "MACHINE_NOT_FOUND") {
        res.status(404).json({ error: "Selected machine not found" });
        return;
      }
      res.status(500).json({ error: "Failed to assign machine" });
    }
  });
  router.post("/job-orders/:id/create-invoice", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid job order ID" });
      return;
    }
    const overrideSchema = z2.object({
      invoice_date: z2.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      due_date: z2.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      discount_amount: z2.coerce.number().finite().min(0).optional(),
      tax_amount: z2.coerce.number().finite().min(0).optional(),
      notes: z2.string().trim().max(1e3).optional(),
      items: z2.array(
        z2.object({
          product_id: z2.coerce.number().int().positive().nullable().optional(),
          product_name: z2.string().trim().min(1),
          description: z2.string().trim().default(""),
          quantity: z2.coerce.number().finite().positive(),
          unit: z2.string().trim().default("pcs"),
          unit_rate: z2.coerce.number().finite().min(0)
        })
      ).optional()
    });
    const parsed = overrideSchema.safeParse(req.body || {});
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const invoiceId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT * FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error("ORDER_NOT_FOUND");
        const dup = tx.prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`).get(id);
        if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);
        const orderItems = tx.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(id);
        const items = parsed.data.items && parsed.data.items.length > 0 ? parsed.data.items : orderItems.map((it) => ({
          product_id: it.product_id ? Number(it.product_id) : null,
          product_name: String(it.product_name),
          description: [it.paper_type, it.gsm, it.paper_size, it.finishing].filter(Boolean).join(" \xB7 "),
          quantity: Number(it.quantity),
          unit: String(it.unit || "pcs"),
          unit_rate: Number(it.unit_rate)
        }));
        const subtotal = items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0);
        const discount = parsed.data.discount_amount ?? Number(order.discount_amount || 0);
        const tax = parsed.data.tax_amount ?? 0;
        const total = Math.max(0, Math.round((subtotal + tax - discount) * 100) / 100);
        const invDate = parsed.data.invoice_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
        const dueDate = parsed.data.due_date || new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
        const settings = getSettingsMap();
        const invoiceNumber = nextSequenceForTable("invoices", "invoice_number", settings.prefix_invoice || "INV", 4, tx);
        const info = tx.prepare(
          `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(
          invoiceNumber,
          Number(order.customer_id),
          id,
          invDate,
          dueDate,
          subtotal,
          tax,
          discount,
          total,
          deriveInvoiceStatus(total, 0),
          parsed.data.notes ?? `Billed from ${String(order.order_number)}`
        );
        const newInvId = Number(info.lastInsertRowid);
        const insItem = tx.prepare(`
          INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of items) {
          insItem.run(newInvId, it.product_id ?? null, it.product_name, it.description, it.quantity, it.unit, it.unit_rate, calculateJobOrderTotal(it.quantity, it.unit_rate));
        }
        const legacyAdvance = Number(order.advance_received || 0);
        if (legacyAdvance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId: id,
            orderNumber: String(order.order_number),
            customerId: Number(order.customer_id),
            desiredAdvance: legacyAdvance,
            paymentDate: String(order.order_date || invDate),
            method: "Cash",
            invoiceId: newInvId,
            onlyIfNoPaymentsExist: true
          });
        }
        linkJobOrderPaymentsToInvoice(tx, id, newInvId);
        recomputeInvoiceAndJobOrder(tx, newInvId, id);
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "Invoice", invoiceNumber, `Generated from ${String(order.order_number)} for ${total}`);
        }
        return newInvId;
      });
      const db = getDb();
      const inv = db.prepare(
        `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
      ).get(invoiceId);
      const payments = db.prepare(
        `SELECT p.*, i.invoice_number, jo.order_number
           FROM payments p
           LEFT JOIN invoices i ON i.id = p.invoice_id
           LEFT JOIN job_orders jo ON jo.id = p.job_order_id
           WHERE p.invoice_id = ?
           ORDER BY p.payment_date ASC, p.id ASC`
      ).all(invoiceId);
      res.status(201).json({ invoice: { ...inv, payments } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      if (msg.startsWith("DUPLICATE:")) {
        res.status(409).json({ error: `Invoice ${msg.split(":")[1]} already exists for this job order. Duplicate invoicing is prevented.` });
        return;
      }
      res.status(500).json({ error: "Failed to create invoice from job order" });
    }
  });
  router.get("/machine-slips/:id", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid slip ID" });
      return;
    }
    const slip = buildProductionSlipPayload(getDb(), id);
    if (!slip) {
      res.status(404).json({ error: "Machine slip not found" });
      return;
    }
    res.json({ slip });
  });
  router.post("/machine-slips/:id/reprint", requirePermission("orders.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid slip ID" });
      return;
    }
    const db = getDb();
    const row = db.prepare(`SELECT slip_number FROM machine_slips WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Machine slip not found" });
      return;
    }
    db.prepare(`UPDATE machine_slips SET reprint_count = reprint_count + 1 WHERE id = ?`).run(id);
    if (req.authUser) {
      writeAuditLog(req.authUser, "REPRINT", "MachineSlip", String(row.slip_number), "Reprinted machine production slip");
    }
    res.json({ slip: buildProductionSlipPayload(db, id) });
  });
  router.get("/machines/:id/orders", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid machine ID" });
      return;
    }
    const orders = getDb().prepare(
      `SELECT jo.id, jo.order_number, jo.product_name, jo.quantity, jo.status, jo.priority, jo.order_date, jo.due_date, jo.assigned_operator,
                c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         WHERE jo.machine_id = ?
         ORDER BY jo.due_date ASC, jo.id DESC`
    ).all(id);
    res.json({ orders });
  });
  router.get("/invoices", requireAnyPermission(["invoices.manage", "payments.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const status = String(req.query.status || "all").trim();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ? OR EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id = i.id AND lower(ii.product_name) LIKE ?))`);
      params.push(like, like, like, like);
    }
    if (status && status !== "all") {
      conditions.push(`i.status = ?`);
      params.push(status);
    }
    if (from) {
      conditions.push(`i.invoice_date >= ?`);
      params.push(from);
    }
    if (to) {
      conditions.push(`i.invoice_date <= ?`);
      params.push(to);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                jo.order_number,
                (SELECT GROUP_CONCAT(ii.product_name, ', ') FROM invoice_items ii WHERE ii.invoice_id = i.id) AS product_summary,
                COALESCE((SELECT SUM(p.amount) FROM payments p
                          WHERE p.payment_type = 'Advance'
                            AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL))), 0) AS advance_amount,
                (SELECT COUNT(*) FROM payments p
                  WHERE p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL)) AS payment_count
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         ${where}
         ORDER BY i.invoice_date DESC, i.id DESC`
    ).all(...params);
    res.json({ invoices: rows });
  });
  router.get("/invoices/:id", requireAnyPermission(["invoices.manage", "payments.manage", "reports.view"]), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    const db = getDb();
    const invoice = db.prepare(
      `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile, c.address AS customer_address,
                jo.order_number
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.id = ?`
    ).get(id);
    if (!invoice) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    const items = db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
    const linkedJobOrderId = invoice.job_order_id ? Number(invoice.job_order_id) : null;
    const payments = linkedJobOrderId ? db.prepare(
      `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
             ORDER BY p.payment_date ASC, p.id ASC`
    ).all(id, linkedJobOrderId) : db.prepare(
      `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ?
             ORDER BY p.payment_date ASC, p.id ASC`
    ).all(id);
    const advanceAmount = Math.round(
      payments.filter((p) => String(p.payment_type || "Payment") === "Advance").reduce((s, p) => s + Number(p.amount || 0), 0) * 100
    ) / 100;
    const computedPaid = Math.round(payments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
    const paidAmount = payments.length > 0 ? computedPaid : Number(invoice.paid_amount ?? 0);
    res.json({
      invoice: {
        ...invoice,
        paid_amount: paidAmount,
        advance_amount: advanceAmount,
        items,
        payments
      },
      items,
      payments
    });
  });
  router.post("/invoices", requirePermission("invoices.manage"), (req, res) => {
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        if (parsed.data.job_order_id) {
          const jo = tx.prepare(`SELECT id FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id);
          if (!jo) throw new Error("JOB_ORDER_NOT_FOUND");
          const dup = tx.prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`).get(parsed.data.job_order_id);
          if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);
        }
        const items = parsed.data.items || [];
        const subtotal = items.length > 0 ? items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) : Number(parsed.data.subtotal || 0);
        if (items.length === 0 && subtotal <= 0) {
          throw new Error("EMPTY_INVOICE");
        }
        const total = Math.max(0, Math.round((subtotal + parsed.data.tax_amount - parsed.data.discount_amount) * 100) / 100);
        const settings = getSettingsMap();
        const invoiceNumber = nextSequenceForTable("invoices", "invoice_number", settings.prefix_invoice || "INV", 4, tx);
        const info = tx.prepare(
          `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(
          invoiceNumber,
          parsed.data.customer_id,
          parsed.data.job_order_id ?? null,
          parsed.data.invoice_date,
          parsed.data.due_date,
          subtotal,
          parsed.data.tax_amount,
          parsed.data.discount_amount,
          total,
          deriveInvoiceStatus(total, 0),
          parsed.data.notes
        );
        const newId = Number(info.lastInsertRowid);
        if (items.length > 0) {
          const insItem = tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const it of items) {
            insItem.run(newId, it.product_id ?? null, it.product_name, it.description, it.quantity, it.unit, it.unit_rate, calculateJobOrderTotal(it.quantity, it.unit_rate));
          }
        } else {
          tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
            VALUES (?, NULL, ?, ?, 1, 'job', ?, ?)
          `).run(newId, parsed.data.notes || "Commercial Printing Services", "", subtotal, subtotal);
        }
        if (parsed.data.job_order_id) {
          const jo = tx.prepare(`SELECT id, order_number, customer_id, order_date, advance_received FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id);
          if (jo && Number(jo.advance_received || 0) > 0) {
            syncJobOrderAdvancePayment(tx, {
              jobOrderId: Number(jo.id),
              orderNumber: String(jo.order_number),
              customerId: Number(jo.customer_id),
              desiredAdvance: Number(jo.advance_received),
              paymentDate: String(jo.order_date || parsed.data.invoice_date),
              method: "Cash",
              invoiceId: newId,
              onlyIfNoPaymentsExist: true
            });
          }
          linkJobOrderPaymentsToInvoice(tx, parsed.data.job_order_id, newId);
          recomputeInvoiceAndJobOrder(tx, newId, parsed.data.job_order_id);
        }
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Invoice", invoiceNumber, `Issued invoice to ${cust.name} for ${total}`);
        return newId;
      });
      const created = getDb().prepare(
        `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
      ).get(createdId);
      res.status(201).json({ invoice: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Customer not found" });
        return;
      }
      if (msg === "JOB_ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Linked job order not found" });
        return;
      }
      if (msg === "EMPTY_INVOICE") {
        res.status(400).json({ error: "Add at least one invoice line item or a positive subtotal." });
        return;
      }
      if (msg.startsWith("DUPLICATE:")) {
        res.status(409).json({ error: `Invoice ${msg.split(":")[1]} already exists for this job order.` });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "Referenced product or customer does not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to issue invoice" });
    }
  });
  router.patch("/invoices/:id/status", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    const parsed = invoiceStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const inv = db.prepare(`SELECT invoice_number, paid_amount FROM invoices WHERE id = ?`).get(id);
    if (!inv) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    if (parsed.data.status === "Cancelled" && Number(inv.paid_amount) > 0) {
      res.status(409).json({ error: "Cannot cancel an invoice that already has recorded payments. Record a Credit Adjustment in Customer Ledger instead." });
      return;
    }
    db.prepare(`UPDATE invoices SET status = ?, notes = CASE WHEN ? != '' THEN notes || ' | ' || ? ELSE notes END, updated_at = datetime('now') WHERE id = ?`).run(
      parsed.data.status,
      parsed.data.notes,
      parsed.data.notes,
      id
    );
    if (req.authUser) writeAuditLog(req.authUser, "STATUS", "Invoice", String(inv.invoice_number), `Invoice marked ${parsed.data.status}`);
    res.json({ ok: true });
  });
  router.put("/invoices/:id", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    if (parsed.data.due_date < parsed.data.invoice_date) {
      res.status(400).json({ error: "Due date cannot be earlier than invoice date." });
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT * FROM invoices WHERE id = ?`).get(id);
        if (!existing) throw new Error("INVOICE_NOT_FOUND");
        if (String(existing.status) === "Cancelled") throw new Error("INVOICE_CANCELLED");
        const oldCustomerId = Number(existing.customer_id);
        const linkedJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        const items = parsed.data.items || [];
        const subtotal = items.length > 0 ? Math.round(items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100) / 100 : Math.round(Number(parsed.data.subtotal || 0) * 100) / 100;
        if (items.length === 0 && subtotal <= 0) {
          throw new Error("EMPTY_INVOICE");
        }
        const taxAmount = Math.round(Number(parsed.data.tax_amount || 0) * 100) / 100;
        const discountAmount = Math.round(Number(parsed.data.discount_amount || 0) * 100) / 100;
        const total = Math.max(0, Math.round((subtotal + taxAmount - discountAmount) * 100) / 100);
        const linkedPayments = linkedJobOrderId ? tx.prepare(
          `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
        ).all(id, linkedJobOrderId) : tx.prepare(
          `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ?`
        ).all(id);
        const paymentsSum = Math.round(linkedPayments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
        const existingPaid = linkedPayments.length > 0 ? paymentsSum : Math.round(Number(existing.paid_amount || 0) * 100) / 100;
        if (total + 9e-3 < existingPaid) {
          throw new Error(`TOTAL_BELOW_PAID:${existingPaid}:${total}`);
        }
        tx.prepare(
          `UPDATE invoices
           SET customer_id = ?, invoice_date = ?, due_date = ?, subtotal = ?, tax_amount = ?,
               discount_amount = ?, total_amount = ?, notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          parsed.data.customer_id,
          parsed.data.invoice_date,
          parsed.data.due_date,
          subtotal,
          taxAmount,
          discountAmount,
          total,
          parsed.data.notes,
          id
        );
        tx.prepare(`DELETE FROM invoice_items WHERE invoice_id = ?`).run(id);
        if (items.length > 0) {
          const insItem = tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const it of items) {
            insItem.run(
              id,
              it.product_id ?? null,
              it.product_name,
              it.description,
              it.quantity,
              it.unit || "pcs",
              it.unit_rate,
              calculateJobOrderTotal(it.quantity, it.unit_rate)
            );
          }
        } else {
          tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
            VALUES (?, NULL, ?, ?, 1, 'job', ?, ?)
          `).run(id, parsed.data.notes || "Commercial Printing Services", "", subtotal, subtotal);
        }
        if (parsed.data.customer_id !== oldCustomerId && linkedPayments.length > 0) {
          const updPayCust = tx.prepare(`UPDATE payments SET customer_id = ? WHERE id = ?`);
          for (const p of linkedPayments) {
            updPayCust.run(parsed.data.customer_id, Number(p.id));
          }
        }
        if (linkedJobOrderId) {
          const jo = tx.prepare(`SELECT id FROM job_orders WHERE id = ?`).get(linkedJobOrderId);
          if (jo) {
            const firstItem = items[0];
            const summaryProduct = firstItem ? items.length > 1 ? `${firstItem.product_name} (+${items.length - 1} more)` : firstItem.product_name : parsed.data.notes || "Commercial Printing Services";
            const totalQty = items.length > 0 ? Math.max(1, Math.round(items.reduce((s, it) => s + Number(it.quantity || 0), 0))) : 1;
            const firstRate = firstItem ? Number(firstItem.unit_rate || 0) : subtotal;
            const firstUnit = firstItem ? firstItem.unit || "pcs" : "job";
            tx.prepare(
              `UPDATE job_orders
               SET customer_id = ?, product_name = ?, quantity = ?, unit = ?, unit_price = ?,
                   subtotal = ?, discount_amount = ?, total_amount = ?, due_date = ?, updated_at = datetime('now')
               WHERE id = ?`
            ).run(
              parsed.data.customer_id,
              summaryProduct,
              totalQty,
              firstUnit,
              firstRate,
              subtotal,
              discountAmount,
              total,
              parsed.data.due_date,
              linkedJobOrderId
            );
          }
          linkJobOrderPaymentsToInvoice(tx, linkedJobOrderId, id);
        }
        if (linkedPayments.length > 0) {
          recomputeInvoiceAndJobOrder(tx, id, linkedJobOrderId);
        } else {
          const nextStatus = deriveInvoiceStatus(total, existingPaid);
          tx.prepare(
            `UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
          ).run(existingPaid, nextStatus, id);
          if (linkedJobOrderId) {
            recomputeInvoiceAndJobOrder(tx, null, linkedJobOrderId);
          }
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "Invoice",
            String(existing.invoice_number),
            `Updated invoice (${cust.name}): total ${existing.total_amount} \u2192 ${total}, ${items.length || 1} item(s)`
          );
        }
        const refreshed = tx.prepare(
          `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company,
                    c.mobile AS customer_mobile, c.address AS customer_address,
                    jo.order_number,
                    COALESCE((SELECT SUM(p.amount) FROM payments p
                              WHERE p.payment_type = 'Advance'
                                AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL))), 0) AS advance_amount,
                    (SELECT COUNT(*) FROM payments p
                      WHERE p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL)) AS payment_count
             FROM invoices i
             JOIN customers c ON c.id = i.customer_id
             LEFT JOIN job_orders jo ON jo.id = i.job_order_id
             WHERE i.id = ?`
        ).get(id);
        const refreshedItems = tx.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
        const refreshedPayments = linkedJobOrderId ? tx.prepare(
          `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
                 ORDER BY p.payment_date ASC, p.id ASC`
        ).all(id, linkedJobOrderId) : tx.prepare(
          `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ?
                 ORDER BY p.payment_date ASC, p.id ASC`
        ).all(id);
        return { invoice: { ...refreshed, items: refreshedItems, payments: refreshedPayments }, items: refreshedItems, payments: refreshedPayments };
      });
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Invoice not found" });
        return;
      }
      if (msg === "INVOICE_CANCELLED") {
        res.status(409).json({ error: "Cancelled invoices cannot be edited. Create a new invoice instead." });
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist." });
        return;
      }
      if (msg === "EMPTY_INVOICE") {
        res.status(400).json({ error: "Add at least one invoice line item or a positive subtotal." });
        return;
      }
      if (msg.startsWith("TOTAL_BELOW_PAID:")) {
        const [, paidStr, totalStr] = msg.split(":");
        res.status(409).json({
          error: `Invoice total (${totalStr}) cannot be less than already received payments (${paidStr}). Preserve or adjust linked payment records first.`
        });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "Referenced product or customer does not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to update invoice" });
    }
  });
  router.delete("/invoices/:id", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    try {
      const result = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, invoice_number, job_order_id, paid_amount, total_amount, status FROM invoices WHERE id = ?`).get(id);
        if (!existing) throw new Error("INVOICE_NOT_FOUND");
        const linkedJoId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const payRow = linkedJoId ? tx.prepare(
          `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
        ).get(id, linkedJoId) : tx.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?`).get(id);
        const paymentCount = Number(payRow?.c ?? 0);
        const paidTotal = Math.max(Number(payRow?.total ?? 0), Number(existing.paid_amount ?? 0));
        if (paymentCount > 0 || paidTotal > 0) {
          throw new Error(`HAS_PAYMENTS:${paymentCount}:${Math.round(paidTotal * 100) / 100}`);
        }
        tx.prepare(`DELETE FROM invoices WHERE id = ?`).run(id);
        if (linkedJoId) {
          recomputeInvoiceAndJobOrder(tx, null, linkedJoId);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Invoice",
            String(existing.invoice_number),
            `Deleted unpaid invoice (total ${existing.total_amount})${linkedJoId ? "; linked Job Order preserved" : ""}`
          );
        }
        return {
          deleted: true,
          invoice_number: String(existing.invoice_number),
          unlinked_job_order_id: linkedJoId
        };
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Invoice not found" });
        return;
      }
      if (msg.startsWith("HAS_PAYMENTS:")) {
        const [, countStr, amountStr] = msg.split(":");
        const cnt = Number(countStr) || 0;
        const label = cnt > 0 ? `${cnt} linked payment receipt(s) totaling ${amountStr}` : `recorded paid amount of ${amountStr}`;
        res.status(409).json({
          error: `Cannot safely delete this invoice because it has ${label}. Advance and received payments must be preserved. Adjust or remove the linked payments first if this invoice needs to be deleted.`,
          code: "INVOICE_HAS_PAYMENTS",
          payment_count: cnt,
          paid_amount: Number(amountStr) || 0
        });
        return;
      }
      res.status(500).json({ error: "Failed to delete invoice" });
    }
  });
  router.get("/payment-methods", (_req, res) => {
    const methods = getDb().prepare(`SELECT * FROM payment_methods WHERE is_active = 1 ORDER BY id ASC`).all();
    res.json({ methods });
  });
  router.post("/payment-methods", requirePermission("settings.manage"), (req, res) => {
    const parsed = paymentMethodSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const info = getDb().prepare(`INSERT INTO payment_methods (name, is_active) VALUES (?, 1)`).run(parsed.data.name);
      res.status(201).json({ method: getDb().prepare(`SELECT * FROM payment_methods WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: "Payment method already exists." });
    }
  });
  router.get("/payments", requireAnyPermission(["payments.manage", "invoices.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const params = [];
    let where = "";
    if (search) {
      const like = `%${search}%`;
      where = `WHERE lower(p.receipt_number) LIKE ? OR lower(c.name) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(COALESCE(i.invoice_number, '')) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ?`;
      params.push(like, like, like, like, like);
    }
    const rows = db.prepare(
      `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                i.invoice_number, jo.order_number
         FROM payments p
         JOIN customers c ON c.id = p.customer_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN job_orders jo ON jo.id = p.job_order_id
         ${where}
         ORDER BY p.payment_date DESC, p.id DESC`
    ).all(...params);
    res.json({ payments: rows });
  });
  router.post("/payments", requirePermission("payments.manage"), (req, res) => {
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        let effectiveInvoiceId = parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null;
        let effectiveJobOrderId = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;
        if (effectiveInvoiceId) {
          const linkedInvoice = tx.prepare(`SELECT id, job_order_id, total_amount, paid_amount, status FROM invoices WHERE id = ? AND customer_id = ?`).get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error("INVOICE_NOT_FOUND");
          if (String(linkedInvoice.status) === "Cancelled") throw new Error("INVOICE_CANCELLED");
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }
        if (effectiveJobOrderId) {
          const linkedJo = tx.prepare(`SELECT id, order_number FROM job_orders WHERE id = ? AND customer_id = ?`).get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error("JOB_ORDER_NOT_FOUND");
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }
        const paymentType = parsed.data.payment_type || (effectiveJobOrderId && !effectiveInvoiceId ? "Advance" : "Payment");
        const settings = getSettingsMap();
        const receiptNumber = nextSequenceForTable("payments", "receipt_number", settings.prefix_payment || "REC", 4, tx);
        const info = tx.prepare(
          `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          receiptNumber,
          parsed.data.customer_id,
          effectiveInvoiceId,
          effectiveJobOrderId,
          paymentType,
          parsed.data.payment_date,
          parsed.data.amount,
          parsed.data.method,
          parsed.data.reference_no,
          parsed.data.notes
        );
        recomputeInvoiceAndJobOrder(tx, effectiveInvoiceId, effectiveJobOrderId);
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "Payment", receiptNumber, `Recorded ${parsed.data.method} ${paymentType.toLowerCase()} of ${parsed.data.amount} from ${cust.name}`);
        }
        return tx.prepare(
          `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
        ).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ payment: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Selected invoice does not belong to this customer" });
        return;
      }
      if (msg === "JOB_ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Selected job order does not belong to this customer" });
        return;
      }
      if (msg === "INVOICE_CANCELLED") {
        res.status(409).json({ error: "Cannot record payment against a cancelled invoice" });
        return;
      }
      res.status(500).json({ error: "Failed to record payment" });
    }
  });
  router.put("/payments/:id", requirePermission("payments.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid payment ID" });
      return;
    }
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount FROM payments WHERE id = ?`).get(id);
        if (!existing) throw new Error("PAYMENT_NOT_FOUND");
        const oldCustomerId = Number(existing.customer_id);
        const oldInvoiceId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const oldJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const oldPaymentType = String(existing.payment_type || "Payment");
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        let effectiveInvoiceId = parsed.data.invoice_id !== void 0 ? parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null : parsed.data.customer_id === oldCustomerId ? oldInvoiceId : null;
        let effectiveJobOrderId;
        if (parsed.data.job_order_id !== void 0) {
          effectiveJobOrderId = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;
        } else if (parsed.data.invoice_id !== void 0 && effectiveInvoiceId !== oldInvoiceId) {
          effectiveJobOrderId = null;
        } else if (parsed.data.customer_id !== oldCustomerId) {
          effectiveJobOrderId = null;
        } else {
          effectiveJobOrderId = oldJobOrderId;
        }
        if (effectiveInvoiceId) {
          const linkedInvoice = tx.prepare(`SELECT id, job_order_id, status FROM invoices WHERE id = ? AND customer_id = ?`).get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error("INVOICE_NOT_FOUND");
          if (String(linkedInvoice.status) === "Cancelled") throw new Error("INVOICE_CANCELLED");
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }
        if (effectiveJobOrderId) {
          const linkedJo = tx.prepare(`SELECT id FROM job_orders WHERE id = ? AND customer_id = ?`).get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error("JOB_ORDER_NOT_FOUND");
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }
        const nextPaymentType = parsed.data.payment_type || (effectiveJobOrderId && !effectiveInvoiceId ? "Advance" : oldPaymentType);
        tx.prepare(
          `UPDATE payments
           SET customer_id = ?, invoice_id = ?, job_order_id = ?, payment_type = ?, payment_date = ?,
               amount = ?, method = ?, reference_no = ?, notes = ?
           WHERE id = ?`
        ).run(
          parsed.data.customer_id,
          effectiveInvoiceId,
          effectiveJobOrderId,
          nextPaymentType,
          parsed.data.payment_date,
          parsed.data.amount,
          parsed.data.method,
          parsed.data.reference_no,
          parsed.data.notes,
          id
        );
        if (oldInvoiceId !== effectiveInvoiceId || oldJobOrderId !== effectiveJobOrderId) {
          recomputeInvoiceAndJobOrder(tx, oldInvoiceId, oldJobOrderId);
        }
        recomputeInvoiceAndJobOrder(tx, effectiveInvoiceId, effectiveJobOrderId);
        const syncJobAdvance = (joId) => {
          const advRow = tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`).get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        };
        if (oldJobOrderId && (oldPaymentType === "Advance" || nextPaymentType === "Advance")) {
          syncJobAdvance(oldJobOrderId);
        }
        if (effectiveJobOrderId && effectiveJobOrderId !== oldJobOrderId && nextPaymentType === "Advance") {
          syncJobAdvance(effectiveJobOrderId);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "Payment",
            String(existing.receipt_number),
            `Updated ${parsed.data.method} ${nextPaymentType.toLowerCase()} from ${existing.amount} to ${parsed.data.amount} (${cust.name})`
          );
        }
        return tx.prepare(
          `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
        ).get(id);
      });
      res.json({ payment: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PAYMENT_NOT_FOUND") {
        res.status(404).json({ error: "Payment record not found" });
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Selected invoice does not belong to this customer" });
        return;
      }
      if (msg === "JOB_ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Selected job order does not belong to this customer" });
        return;
      }
      if (msg === "INVOICE_CANCELLED") {
        res.status(409).json({ error: "Cannot link payment to a cancelled invoice" });
        return;
      }
      res.status(500).json({ error: "Failed to update payment" });
    }
  });
  router.delete("/payments/:id", requirePermission("payments.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid payment ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount, method FROM payments WHERE id = ?`).get(id);
        if (!existing) throw new Error("PAYMENT_NOT_FOUND");
        const invId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const joId = existing.job_order_id ? Number(existing.job_order_id) : null;
        tx.prepare(`DELETE FROM payments WHERE id = ?`).run(id);
        recomputeInvoiceAndJobOrder(tx, invId, joId);
        if (joId && String(existing.payment_type || "") === "Advance") {
          const advRow = tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`).get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Payment",
            String(existing.receipt_number),
            `Deleted ${existing.method} ${String(existing.payment_type || "Payment").toLowerCase()} of ${existing.amount}`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === "PAYMENT_NOT_FOUND") {
        res.status(404).json({ error: "Payment record not found" });
        return;
      }
      res.status(500).json({ error: "Failed to delete payment" });
    }
  });
  router.get("/expense-categories", (_req, res) => {
    res.json({ categories: getDb().prepare(`SELECT * FROM expense_categories WHERE is_active = 1 ORDER BY name ASC`).all() });
  });
  router.post("/expense-categories", requirePermission("expenses.manage"), (req, res) => {
    const parsed = expenseCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const info = getDb().prepare(`INSERT INTO expense_categories (name, description) VALUES (?, ?)`).run(parsed.data.name, parsed.data.description);
      res.status(201).json({ category: getDb().prepare(`SELECT * FROM expense_categories WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: "Expense category already exists." });
    }
  });
  router.get("/expenses", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const category = String(req.query.category || "all").trim();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(expense_number) LIKE ? OR lower(title) LIKE ? OR lower(vendor) LIKE ? OR lower(category) LIKE ?)`);
      params.push(like, like, like, like);
    }
    if (category && category !== "all") {
      conditions.push(`category = ?`);
      params.push(category);
    }
    if (from) {
      conditions.push(`expense_date >= ?`);
      params.push(from);
    }
    if (to) {
      conditions.push(`expense_date <= ?`);
      params.push(to);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const expenses = db.prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`).all(...params);
    const monthly_summary = db.prepare(`SELECT substr(expense_date, 1, 7) AS month, COUNT(*) AS count, SUM(amount) AS total FROM expenses GROUP BY month ORDER BY month DESC LIMIT 12`).all();
    res.json({ expenses, monthly_summary });
  });
  router.post("/expenses", requirePermission("expenses.manage"), (req, res) => {
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const expense = withTransaction((tx) => {
        const settings = getSettingsMap();
        const expNo = nextSequenceForTable("expenses", "expense_number", settings.prefix_expense || "EXP", 4, tx);
        const info = tx.prepare(
          `INSERT INTO expenses (expense_number, category, title, vendor, amount, payment_method, expense_date, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(expNo, parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes);
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Expense", expNo, `Recorded expense: ${parsed.data.title} (${parsed.data.amount})`);
        return tx.prepare(`SELECT * FROM expenses WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ expense });
    } catch {
      res.status(500).json({ error: "Failed to create expense." });
    }
  });
  router.put("/expenses/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid expense ID" });
      return;
    }
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT expense_number FROM expenses WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Expense not found" });
      return;
    }
    db.prepare(
      `UPDATE expenses SET category = ?, title = ?, vendor = ?, amount = ?, payment_method = ?, expense_date = ?, notes = ? WHERE id = ?`
    ).run(parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes, id);
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Expense", String(existing.expense_number), `Updated expense: ${parsed.data.title}`);
    res.json({ expense: db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id) });
  });
  router.delete("/expenses/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid expense ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT expense_number, title, amount FROM expenses WHERE id = ?`).get(id);
        if (!existing) throw new Error("EXPENSE_NOT_FOUND");
        tx.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Expense",
            String(existing.expense_number),
            `Deleted expense: ${existing.title} (${existing.amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === "EXPENSE_NOT_FOUND") {
        res.status(404).json({ error: "Expense not found" });
        return;
      }
      res.status(500).json({ error: "Failed to delete expense" });
    }
  });
  router.get("/suppliers", requireAnyPermission(["expenses.manage", "reports.view"]), (_req, res) => {
    const rows = getDb().prepare(
      `SELECT s.*,
                COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE pu.supplier_id = s.id AND pu.status != 'Cancelled'), 0) AS total_purchased,
                COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS total_paid,
                (SELECT COUNT(*) FROM purchases pu WHERE pu.supplier_id = s.id) AS purchases_count,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payments_count
         FROM suppliers s
         ORDER BY s.id DESC`
    ).all().map((s) => ({
      ...s,
      total_purchased: Number(s.total_purchased ?? 0),
      total_paid: Number(s.total_paid ?? 0),
      purchases_count: Number(s.purchases_count ?? 0),
      payments_count: Number(s.payments_count ?? 0),
      pending_payable: calculatePendingBalance(Number(s.opening_balance ?? 0), Number(s.total_purchased ?? 0), Number(s.total_paid ?? 0))
    }));
    res.json({ suppliers: rows });
  });
  router.post("/suppliers", requirePermission("expenses.manage"), (req, res) => {
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const supplier = withTransaction((tx) => {
        const code = nextSequenceForTable("suppliers", "supplier_code", "SUP", 3, tx);
        const info = tx.prepare(
          `INSERT INTO suppliers (supplier_code, name, company_name, phone, category, address, opening_balance, notes, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(code, parsed.data.name, parsed.data.company_name, parsed.data.phone, parsed.data.category, parsed.data.address, parsed.data.opening_balance, parsed.data.notes, parsed.data.is_active);
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Supplier", code, `Added supplier ${parsed.data.company_name || parsed.data.name}`);
        return tx.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ supplier });
    } catch {
      res.status(500).json({ error: "Failed to create supplier." });
    }
  });
  router.put("/suppliers/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const supplier = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error("SUPPLIER_NOT_FOUND");
        tx.prepare(
          `UPDATE suppliers
           SET name = ?, company_name = ?, phone = ?, category = ?, address = ?, opening_balance = ?, notes = ?, is_active = ?
           WHERE id = ?`
        ).run(
          parsed.data.name,
          parsed.data.company_name,
          parsed.data.phone,
          parsed.data.category,
          parsed.data.address,
          parsed.data.opening_balance,
          parsed.data.notes,
          parsed.data.is_active,
          id
        );
        if (req.authUser) {
          writeAuditLog(req.authUser, "UPDATE", "Supplier", String(existing.supplier_code), `Updated supplier ${parsed.data.company_name || parsed.data.name}`);
        }
        const row = tx.prepare(
          `SELECT s.*,
                    COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE pu.supplier_id = s.id AND pu.status != 'Cancelled'), 0) AS total_purchased,
                    COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS total_paid,
                    (SELECT COUNT(*) FROM purchases pu WHERE pu.supplier_id = s.id) AS purchases_count,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payments_count
             FROM suppliers s WHERE s.id = ?`
        ).get(id);
        return row ? {
          ...row,
          total_purchased: Number(row.total_purchased ?? 0),
          total_paid: Number(row.total_paid ?? 0),
          purchases_count: Number(row.purchases_count ?? 0),
          payments_count: Number(row.payments_count ?? 0),
          pending_payable: calculatePendingBalance(Number(row.opening_balance ?? 0), Number(row.total_purchased ?? 0), Number(row.total_paid ?? 0))
        } : null;
      });
      res.json({ supplier });
    } catch (err) {
      if (err instanceof Error && err.message === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      res.status(500).json({ error: "Failed to update supplier." });
    }
  });
  router.delete("/suppliers/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error("SUPPLIER_NOT_FOUND");
        const purchasesCount = Number(
          tx.prepare(`SELECT COUNT(*) AS c FROM purchases WHERE supplier_id = ?`).get(id)?.c ?? 0
        );
        const paymentsCount = Number(
          tx.prepare(`SELECT COUNT(*) AS c FROM supplier_payments WHERE supplier_id = ?`).get(id)?.c ?? 0
        );
        if (purchasesCount > 0 || paymentsCount > 0) {
          throw new Error(`SUPPLIER_HAS_TRANSACTIONS:${purchasesCount}:${paymentsCount}`);
        }
        tx.prepare(`DELETE FROM suppliers WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(req.authUser, "DELETE", "Supplier", String(existing.supplier_code), `Deleted supplier ${existing.company_name || existing.name}`);
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg.startsWith("SUPPLIER_HAS_TRANSACTIONS:")) {
        const [, puCount, pyCount] = msg.split(":");
        res.status(409).json({
          error: `Cannot delete this supplier because it has ${puCount} purchase order(s) and ${pyCount} supplier payment(s). Preserve financial history by marking the supplier Inactive instead.`
        });
        return;
      }
      res.status(500).json({ error: "Failed to delete supplier." });
    }
  });
  router.get("/suppliers/:id/ledger", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    const db = getDb();
    const supplier = db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(id);
    if (!supplier) {
      res.status(404).json({ error: "Supplier not found" });
      return;
    }
    const purchases = db.prepare(`SELECT * FROM purchases WHERE supplier_id = ? ORDER BY purchase_date DESC, id DESC`).all(id);
    const payments = db.prepare(
      `SELECT sp.*, pu.purchase_number
         FROM supplier_payments sp LEFT JOIN purchases pu ON pu.id = sp.purchase_id
         WHERE sp.supplier_id = ? ORDER BY sp.payment_date DESC, sp.id DESC`
    ).all(id);
    const ledger = buildSupplierLedger(
      Number(supplier.opening_balance ?? 0),
      String(supplier.created_at),
      purchases.map((p) => ({
        id: Number(p.id),
        purchase_number: String(p.purchase_number),
        purchase_date: String(p.purchase_date),
        item_description: String(p.item_description),
        total_amount: Number(p.total_amount),
        status: String(p.status)
      })),
      payments.map((p) => ({
        id: Number(p.id),
        payment_number: String(p.payment_number),
        payment_date: String(p.payment_date),
        amount: Number(p.amount),
        method: String(p.method),
        reference_no: String(p.reference_no || "")
      }))
    );
    const totalPurchased = purchases.filter((p) => String(p.status) !== "Cancelled").reduce((s, p) => s + Number(p.total_amount ?? 0), 0);
    const totalPaid = payments.reduce((s, p) => s + Number(p.amount ?? 0), 0);
    res.json({
      supplier,
      purchases,
      payments,
      ledger,
      summary: {
        opening_balance: Number(supplier.opening_balance ?? 0),
        total_purchased: totalPurchased,
        total_paid: totalPaid,
        pending_payable: calculatePendingBalance(Number(supplier.opening_balance ?? 0), totalPurchased, totalPaid)
      }
    });
  });
  router.get("/purchases", requireAnyPermission(["expenses.manage", "reports.view"]), (_req, res) => {
    const rows = getDb().prepare(
      `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
         FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id
         ORDER BY pu.purchase_date DESC, pu.id DESC`
    ).all().map((pu) => ({
      ...pu,
      linked_payments_count: Number(pu.linked_payments_count ?? 0)
    }));
    res.json({ purchases: rows });
  });
  router.post("/purchases", requirePermission("expenses.manage"), (req, res) => {
    const parsed = purchaseSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const puId = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
        const settings = getSettingsMap();
        const poNo = nextSequenceForTable("purchases", "purchase_number", settings.prefix_purchase || "PO", 4, tx);
        const total = calculateJobOrderTotal(parsed.data.quantity, parsed.data.unit_cost);
        const paid = Math.min(total, Math.max(0, parsed.data.paid_amount));
        const remaining = Math.round((total - paid) * 100) / 100;
        const info = tx.prepare(
          `INSERT INTO purchases (purchase_number, supplier_id, item_description, quantity, unit_cost, total_amount, paid_amount, remaining_amount, purchase_date, status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(poNo, parsed.data.supplier_id, parsed.data.item_description, parsed.data.quantity, parsed.data.unit_cost, total, paid, remaining, parsed.data.purchase_date, parsed.data.status, parsed.data.notes);
        const newPuId = Number(info.lastInsertRowid);
        if (paid > 0) {
          const spyNo = nextSequenceForTable("supplier_payments", "payment_number", settings.prefix_supplier_payment || "SPY", 4, tx);
          tx.prepare(
            `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, '', ?)`
          ).run(spyNo, parsed.data.supplier_id, newPuId, parsed.data.purchase_date, paid, parsed.data.payment_method, `Initial payment for ${poNo}`);
        }
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Purchase", poNo, `Purchased ${parsed.data.item_description} (${total})`);
        return newPuId;
      });
      res.status(201).json({
        purchase: getDb().prepare(
          `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
             FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
        ).get(puId)
      });
    } catch (err) {
      if (err instanceof Error && err.message === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      res.status(500).json({ error: "Failed to create purchase" });
    }
  });
  router.put("/purchases/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid purchase ID" });
      return;
    }
    const parsed = purchaseUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, purchase_number, supplier_id, total_amount, paid_amount, status FROM purchases WHERE id = ?`).get(id);
        if (!existing) throw new Error("PURCHASE_NOT_FOUND");
        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
        const payStats = tx.prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_paid FROM supplier_payments WHERE purchase_id = ?`).get(id);
        const linkedCount = Number(payStats?.cnt ?? 0);
        const linkedPaid = Math.round(Number(payStats?.total_paid ?? 0) * 100) / 100;
        const effectivePaid = linkedCount > 0 ? linkedPaid : Math.round(Number(existing.paid_amount ?? 0) * 100) / 100;
        if (linkedCount > 0 && parsed.data.supplier_id !== Number(existing.supplier_id)) {
          throw new Error("SUPPLIER_CHANGE_BLOCKED");
        }
        if (parsed.data.status === "Cancelled" && effectivePaid > 0) {
          throw new Error("CANCEL_WITH_PAYMENTS");
        }
        const total = calculateJobOrderTotal(parsed.data.quantity, parsed.data.unit_cost);
        if (parsed.data.status !== "Cancelled" && total < effectivePaid) {
          throw new Error(`TOTAL_BELOW_PAID:${effectivePaid}`);
        }
        const remaining = parsed.data.status === "Cancelled" ? 0 : Math.max(0, Math.round((total - effectivePaid) * 100) / 100);
        tx.prepare(
          `UPDATE purchases
           SET supplier_id = ?, item_description = ?, quantity = ?, unit_cost = ?,
               total_amount = ?, paid_amount = ?, remaining_amount = ?,
               purchase_date = ?, status = ?, notes = ?
           WHERE id = ?`
        ).run(
          parsed.data.supplier_id,
          parsed.data.item_description,
          parsed.data.quantity,
          parsed.data.unit_cost,
          total,
          effectivePaid,
          remaining,
          parsed.data.purchase_date,
          parsed.data.status,
          parsed.data.notes,
          id
        );
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "Purchase",
            String(existing.purchase_number),
            `Updated purchase ${parsed.data.item_description} (${existing.total_amount} -> ${total})`
          );
        }
        return tx.prepare(
          `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
             FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
        ).get(id);
      });
      res.json({ purchase: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PURCHASE_NOT_FOUND") {
        res.status(404).json({ error: "Purchase order not found" });
        return;
      }
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg === "SUPPLIER_CHANGE_BLOCKED") {
        res.status(409).json({ error: "Cannot change the supplier for this purchase because it already has linked supplier payment(s)." });
        return;
      }
      if (msg === "CANCEL_WITH_PAYMENTS") {
        res.status(409).json({ error: "Cannot cancel a purchase order that already has linked supplier payments." });
        return;
      }
      if (msg.startsWith("TOTAL_BELOW_PAID:")) {
        const paidVal = msg.split(":")[1];
        res.status(409).json({ error: `Purchase total cannot be less than the already paid amount (${paidVal}).` });
        return;
      }
      res.status(500).json({ error: "Failed to update purchase" });
    }
  });
  router.delete("/purchases/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid purchase ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, purchase_number, item_description, total_amount, paid_amount FROM purchases WHERE id = ?`).get(id);
        if (!existing) throw new Error("PURCHASE_NOT_FOUND");
        const linkedCount = Number(
          tx.prepare(`SELECT COUNT(*) AS c FROM supplier_payments WHERE purchase_id = ?`).get(id)?.c ?? 0
        );
        if (linkedCount > 0) {
          throw new Error(`PURCHASE_HAS_PAYMENTS:${String(existing.purchase_number)}:${linkedCount}`);
        }
        if (Number(existing.paid_amount ?? 0) > 0) {
          throw new Error(`PURCHASE_HAS_PAID_AMOUNT:${String(existing.purchase_number)}:${existing.paid_amount}`);
        }
        tx.prepare(`DELETE FROM purchases WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Purchase",
            String(existing.purchase_number),
            `Deleted purchase ${existing.item_description} (${existing.total_amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PURCHASE_NOT_FOUND") {
        res.status(404).json({ error: "Purchase order not found" });
        return;
      }
      if (msg.startsWith("PURCHASE_HAS_PAYMENTS:")) {
        const [, poNo, cnt] = msg.split(":");
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it has ${cnt} linked supplier payment(s). Preserve payment history to keep supplier balances accurate.`
        });
        return;
      }
      if (msg.startsWith("PURCHASE_HAS_PAID_AMOUNT:")) {
        const [, poNo, amt] = msg.split(":");
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it records a paid amount of ${amt}.`
        });
        return;
      }
      res.status(500).json({ error: "Failed to delete purchase" });
    }
  });
  router.post("/supplier-payments", requirePermission("expenses.manage"), (req, res) => {
    const parsed = supplierPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const paymentId = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
        let linkedPurchase;
        if (parsed.data.purchase_id) {
          linkedPurchase = tx.prepare(`SELECT id, total_amount, paid_amount, status FROM purchases WHERE id = ? AND supplier_id = ?`).get(parsed.data.purchase_id, parsed.data.supplier_id);
          if (!linkedPurchase) throw new Error("PURCHASE_NOT_FOUND");
          if (String(linkedPurchase.status) === "Cancelled") throw new Error("PURCHASE_CANCELLED");
        }
        const settings = getSettingsMap();
        const spyNo = nextSequenceForTable("supplier_payments", "payment_number", settings.prefix_supplier_payment || "SPY", 4, tx);
        const info = tx.prepare(
          `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(spyNo, parsed.data.supplier_id, parsed.data.purchase_id ?? null, parsed.data.payment_date, parsed.data.amount, parsed.data.method, parsed.data.reference_no, parsed.data.notes);
        if (linkedPurchase) {
          const newPaid = Math.round((Number(linkedPurchase.paid_amount) + parsed.data.amount) * 100) / 100;
          const newRem = Math.max(0, Math.round((Number(linkedPurchase.total_amount) - newPaid) * 100) / 100);
          tx.prepare(`UPDATE purchases SET paid_amount = ?, remaining_amount = ? WHERE id = ?`).run(newPaid, newRem, Number(linkedPurchase.id));
        }
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "SupplierPayment", spyNo, `Paid ${parsed.data.amount} to ${sup.name}`);
        return Number(info.lastInsertRowid);
      });
      res.status(201).json({ payment: getDb().prepare(`SELECT * FROM supplier_payments WHERE id = ?`).get(paymentId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg === "PURCHASE_NOT_FOUND") {
        res.status(404).json({ error: "Selected purchase order does not belong to this supplier" });
        return;
      }
      if (msg === "PURCHASE_CANCELLED") {
        res.status(409).json({ error: "Cannot record payment against a cancelled purchase order" });
        return;
      }
      res.status(500).json({ error: "Failed to record supplier payment" });
    }
  });
  router.get("/employees", (req, res) => {
    const perms = req.authUser?.permissions || [];
    const canSeeSalary = req.authUser?.role_name === "Administrator" || perms.includes("employees.manage") || perms.includes("salaries.view");
    const rows = getDb().prepare(`SELECT * FROM employees ORDER BY id DESC`).all().map(
      (emp) => canSeeSalary ? emp : { ...emp, monthly_salary: 0, salary_restricted: true }
    );
    res.json({ employees: rows });
  });
  router.get("/employees/:id/history", requirePermission("salaries.view"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!employee) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const salaries = db.prepare(`SELECT * FROM salary_payments WHERE employee_id = ? ORDER BY payment_date DESC, id DESC`).all(id);
    res.json({ employee, salaries });
  });
  router.post("/employees", requirePermission("employees.manage"), (req, res) => {
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const employee = withTransaction((tx) => {
        const code = nextSequenceForTable("employees", "employee_code", "EMP", 3, tx);
        const info = tx.prepare(
          `INSERT INTO employees (employee_code, full_name, designation, department, phone, address, monthly_salary, salary_type, emergency_contact, notes, joining_date, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          code,
          parsed.data.full_name,
          parsed.data.designation,
          parsed.data.department,
          parsed.data.phone,
          parsed.data.address,
          parsed.data.monthly_salary,
          parsed.data.salary_type,
          parsed.data.emergency_contact,
          parsed.data.notes,
          parsed.data.joining_date,
          parsed.data.is_active
        );
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Employee", code, `Added employee ${parsed.data.full_name}`);
        return tx.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ employee });
    } catch {
      res.status(500).json({ error: "Failed to create employee." });
    }
  });
  router.put("/employees/:id", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT employee_code FROM employees WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    db.prepare(
      `UPDATE employees
       SET full_name = ?, designation = ?, department = ?, phone = ?, address = ?,
           monthly_salary = ?, salary_type = ?, emergency_contact = ?, notes = ?,
           joining_date = ?, is_active = ?
       WHERE id = ?`
    ).run(
      parsed.data.full_name,
      parsed.data.designation,
      parsed.data.department,
      parsed.data.phone,
      parsed.data.address,
      parsed.data.monthly_salary,
      parsed.data.salary_type,
      parsed.data.emergency_contact,
      parsed.data.notes,
      parsed.data.joining_date,
      parsed.data.is_active,
      id
    );
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Employee", String(existing.employee_code), `Updated employee ${parsed.data.full_name}`);
    res.json({ employee: db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) });
  });
  router.get("/salaries", requirePermission("salaries.view"), (_req, res) => {
    const rows = getDb().prepare(
      `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
         FROM salary_payments sp
         JOIN employees e ON e.id = sp.employee_id
         ORDER BY sp.payment_date DESC, sp.id DESC`
    ).all();
    res.json({ salaries: rows });
  });
  router.post("/salaries", requirePermission("salaries.view"), (req, res) => {
    const parsed = salaryPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const calc = calculateSalaryTotals({
      baseSalary: parsed.data.base_salary,
      bonus: parsed.data.bonus,
      advanceAmount: parsed.data.advance_amount,
      deductions: parsed.data.deductions,
      paidAmount: parsed.data.amount
    });
    try {
      const info = db.prepare(
        `INSERT INTO salary_payments (employee_id, month_label, base_salary, advance_amount, deductions, bonus, amount, remaining_salary, payment_date, payment_method, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        parsed.data.employee_id,
        parsed.data.month_label,
        parsed.data.base_salary,
        parsed.data.advance_amount,
        parsed.data.deductions,
        parsed.data.bonus,
        parsed.data.amount,
        calc.remainingSalary,
        parsed.data.payment_date,
        parsed.data.payment_method,
        calc.status,
        parsed.data.notes
      );
      const created = db.prepare(
        `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
           FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id WHERE sp.id = ?`
      ).get(Number(info.lastInsertRowid));
      if (req.authUser) {
        writeAuditLog(req.authUser, "CREATE", "SalaryPayment", `${parsed.data.employee_id}-${parsed.data.month_label}`, `Processed salary for ${parsed.data.month_label} (${parsed.data.amount})`);
      }
      res.status(201).json({ salary: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: `A salary entry already exists for this employee in ${parsed.data.month_label}. Duplicate monthly salary entries are blocked.` });
        return;
      }
      res.status(500).json({ error: "Failed to save salary entry." });
    }
  });
  router.get("/settings", (_req, res) => {
    res.json({ settings: getSettingsMap() });
  });
  router.put("/settings", requirePermission("settings.manage"), (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const allowedKeys = /* @__PURE__ */ new Set([
      "company_name",
      "tagline",
      "logo_url",
      "address",
      "phone",
      "whatsapp",
      "email",
      "ntn_number",
      "invoice_footer",
      "currency",
      "date_format",
      "prefix_customer",
      "prefix_job_order",
      "prefix_invoice",
      "prefix_payment",
      "prefix_expense",
      "prefix_purchase",
      "prefix_machine_slip",
      "prefix_adjustment",
      "prefix_supplier_payment",
      "theme",
      "default_printer",
      "db_mode",
      "lan_server_port"
    ]);
    withTransaction((tx) => {
      const stmt = tx.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      );
      for (const [k, v] of Object.entries(parsed.data)) {
        if (!allowedKeys.has(k)) continue;
        if (k === "logo_url" && v && !/^(https?:\/\/|\/|data:image\/(png|jpeg|webp);base64,)/i.test(v)) continue;
        stmt.run(k, v);
      }
    });
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Settings", "company_settings", "Updated company & document configuration.");
    res.json({ settings: getSettingsMap() });
  });
  router.get("/master-data/:key", (req, res) => {
    const key = String(req.params.key || "");
    if (!MASTER_KEYS.has(key)) {
      res.status(400).json({ error: "Unknown master data type" });
      return;
    }
    const db = getDb();
    let items = [];
    switch (key) {
      case "machines":
        items = db.prepare(
          `SELECT m.*, mc.name AS category_name,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id AND jo.status NOT IN ('Delivered', 'Cancelled')) AS active_orders_count,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id) AS total_orders_count
             FROM machines m LEFT JOIN machine_categories mc ON mc.id = m.category_id ORDER BY m.id DESC`
        ).all();
        break;
      case "products":
        items = db.prepare(
          `SELECT p.*, pc.name AS category_name FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id ORDER BY p.id DESC`
        ).all();
        break;
      case "machine_categories":
        items = db.prepare(`SELECT * FROM machine_categories ORDER BY name ASC`).all();
        break;
      case "product_categories":
        items = db.prepare(`SELECT * FROM product_categories ORDER BY name ASC`).all();
        break;
      case "paper_types":
        items = db.prepare(`SELECT * FROM paper_types ORDER BY name ASC`).all();
        break;
      case "gsm_options":
        items = db.prepare(`SELECT * FROM gsm_options ORDER BY gsm_value ASC`).all();
        break;
      case "paper_sizes":
        items = db.prepare(`SELECT * FROM paper_sizes ORDER BY name ASC`).all();
        break;
      case "printing_colours":
        items = db.prepare(`SELECT * FROM printing_colours ORDER BY name ASC`).all();
        break;
      case "finishing_options":
        items = db.prepare(`SELECT * FROM finishing_options ORDER BY name ASC`).all();
        break;
    }
    res.json({ items });
  });
  router.post("/master-data/:key", requirePermission("settings.manage"), (req, res) => {
    const key = String(req.params.key || "");
    if (!MASTER_KEYS.has(key)) {
      res.status(400).json({ error: "Unknown master data type" });
      return;
    }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const d = parsed.data;
    const db = getDb();
    try {
      let info;
      switch (key) {
        case "machines":
          info = db.prepare(`INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.code || `MCH-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.model || "", d.capacity || "", d.status || "Operational", d.assigned_operator || "", d.notes || "", d.is_active ?? 1);
          break;
        case "products":
          info = db.prepare(`INSERT INTO products (code, name, category_id, unit, base_rate, default_paper_type, default_gsm, default_paper_size, default_colour, default_finishing, default_printing_sides, description, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.code || `PRD-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.unit || "pcs", d.base_rate ?? 0, d.default_paper_type || "", d.default_gsm || "", d.default_paper_size || "", d.default_colour || "", d.default_finishing || "", d.default_printing_sides || "", d.description || "", d.is_active ?? 1);
          break;
        case "machine_categories":
          info = db.prepare(`INSERT INTO machine_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "product_categories":
          info = db.prepare(`INSERT INTO product_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "paper_types":
          info = db.prepare(`INSERT INTO paper_types (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "gsm_options":
          info = db.prepare(`INSERT INTO gsm_options (name, gsm_value, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.gsm_value ?? (parseInt(d.name, 10) || 100), d.description || "", d.is_active ?? 1);
          break;
        case "paper_sizes":
          info = db.prepare(`INSERT INTO paper_sizes (name, dimensions, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.dimensions || "", d.description || "", d.is_active ?? 1);
          break;
        case "printing_colours":
          info = db.prepare(`INSERT INTO printing_colours (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "finishing_options":
          info = db.prepare(`INSERT INTO finishing_options (name, base_rate, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.base_rate ?? 0, d.description || "", d.is_active ?? 1);
          break;
      }
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", key, String(info.lastInsertRowid), `Added ${d.name}`);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "An entry with this name or code already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to save master data entry." });
    }
  });
  router.put("/master-data/:key/:id", requirePermission("settings.manage"), (req, res) => {
    const key = String(req.params.key || "");
    const id = parseId(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) {
      res.status(400).json({ error: "Invalid master data update request" });
      return;
    }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const d = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const selectMap = {
          machine_categories: "SELECT * FROM machine_categories WHERE id = ?",
          machines: "SELECT * FROM machines WHERE id = ?",
          product_categories: "SELECT * FROM product_categories WHERE id = ?",
          products: "SELECT * FROM products WHERE id = ?",
          paper_types: "SELECT * FROM paper_types WHERE id = ?",
          gsm_options: "SELECT * FROM gsm_options WHERE id = ?",
          paper_sizes: "SELECT * FROM paper_sizes WHERE id = ?",
          printing_colours: "SELECT * FROM printing_colours WHERE id = ?",
          finishing_options: "SELECT * FROM finishing_options WHERE id = ?"
        };
        const existing = tx.prepare(selectMap[key]).get(id);
        if (!existing) {
          return { status: 404, error: "Record not found." };
        }
        const oldName = String(existing.name ?? "").trim();
        const newName = d.name.trim();
        const isActive = d.is_active ?? Number(existing.is_active ?? 1);
        const nameChanged = oldName.length > 0 && oldName !== newName;
        switch (key) {
          case "machines": {
            const nextCode = d.code !== void 0 && d.code.trim() !== "" ? d.code.trim() : String(existing.code ?? "");
            const nextCategoryId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
            const nextModel = d.model !== void 0 ? d.model : String(existing.model ?? "");
            const nextCapacity = d.capacity !== void 0 ? d.capacity : String(existing.capacity ?? "");
            const nextStatus = d.status !== void 0 && d.status.trim() !== "" ? d.status : String(existing.status ?? "Operational");
            const nextOperator = d.assigned_operator !== void 0 ? d.assigned_operator : String(existing.assigned_operator ?? "");
            const nextNotes = d.notes !== void 0 ? d.notes : String(existing.notes ?? "");
            tx.prepare(
              `UPDATE machines
               SET code = ?, name = ?, category_id = ?, model = ?, capacity = ?, status = ?, assigned_operator = ?, notes = ?, is_active = ?
               WHERE id = ?`
            ).run(nextCode, newName, nextCategoryId, nextModel, nextCapacity, nextStatus, nextOperator, nextNotes, isActive, id);
            if (nameChanged) {
              tx.prepare(`UPDATE job_order_items SET machine_name = ? WHERE machine_id = ?`).run(newName, id);
              tx.prepare(`UPDATE machine_slips SET machine_name = ? WHERE machine_id = ?`).run(newName, id);
              tx.prepare(`UPDATE production_history SET machine_name = ? WHERE machine_id = ?`).run(newName, id);
            }
            break;
          }
          case "products": {
            const nextCode = d.code !== void 0 && d.code.trim() !== "" ? d.code.trim() : String(existing.code ?? "");
            const nextCategoryId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
            const nextUnit = d.unit !== void 0 && d.unit.trim() !== "" ? d.unit.trim() : String(existing.unit ?? "pcs");
            const nextRate = d.base_rate !== void 0 ? d.base_rate : Number(existing.base_rate ?? 0);
            const nextPaperType = d.default_paper_type !== void 0 ? d.default_paper_type : String(existing.default_paper_type ?? "");
            const nextGsm = d.default_gsm !== void 0 ? d.default_gsm : String(existing.default_gsm ?? "");
            const nextPaperSize = d.default_paper_size !== void 0 ? d.default_paper_size : String(existing.default_paper_size ?? "");
            const nextColour = d.default_colour !== void 0 ? d.default_colour : String(existing.default_colour ?? "");
            const nextFinishing = d.default_finishing !== void 0 ? d.default_finishing : String(existing.default_finishing ?? "");
            const nextSides = d.default_printing_sides !== void 0 ? d.default_printing_sides : String(existing.default_printing_sides ?? "");
            const nextDesc = d.description !== void 0 ? d.description : String(existing.description ?? "");
            tx.prepare(
              `UPDATE products
               SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?,
                   default_paper_type = ?, default_gsm = ?, default_paper_size = ?,
                   default_colour = ?, default_finishing = ?, default_printing_sides = ?,
                   description = ?, is_active = ?
               WHERE id = ?`
            ).run(
              nextCode,
              newName,
              nextCategoryId,
              nextUnit,
              nextRate,
              nextPaperType,
              nextGsm,
              nextPaperSize,
              nextColour,
              nextFinishing,
              nextSides,
              nextDesc,
              isActive,
              id
            );
            break;
          }
          case "machine_categories":
            tx.prepare(`UPDATE machine_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            break;
          case "product_categories":
            tx.prepare(`UPDATE product_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE job_orders SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "paper_types":
            tx.prepare(`UPDATE paper_types SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_type = ? WHERE lower(trim(default_paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "gsm_options":
            tx.prepare(`UPDATE gsm_options SET name = ?, gsm_value = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.gsm_value ?? Number(existing.gsm_value ?? 100),
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_gsm = ? WHERE lower(trim(default_gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "paper_sizes":
            tx.prepare(`UPDATE paper_sizes SET name = ?, dimensions = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.dimensions !== void 0 ? d.dimensions : String(existing.dimensions ?? ""),
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_size = ? WHERE lower(trim(default_paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "printing_colours":
            tx.prepare(`UPDATE printing_colours SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_colour = ? WHERE lower(trim(default_colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET colour = ? WHERE lower(trim(colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET printing_colours = ? WHERE lower(trim(printing_colours)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "finishing_options":
            tx.prepare(`UPDATE finishing_options SET name = ?, base_rate = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.base_rate ?? Number(existing.base_rate ?? 0),
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_finishing = ? WHERE lower(trim(default_finishing)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET finishing = ? WHERE lower(trim(finishing)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET finishing = ? WHERE lower(trim(finishing)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
        }
        return { status: 200 };
      });
      if (result.error) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (req.authUser) writeAuditLog(req.authUser, "UPDATE", key, id, `Updated ${d.name}`);
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "Another record already uses that name or code." });
        return;
      }
      res.status(500).json({ error: "Failed to update entry." });
    }
  });
  router.delete("/master-data/:key/:id", requirePermission("settings.manage"), (req, res) => {
    const key = String(req.params.key || "");
    const id = parseId(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) {
      res.status(400).json({ error: "Invalid master data delete request" });
      return;
    }
    try {
      const result = withTransaction((tx) => {
        const selectMap = {
          machine_categories: "SELECT * FROM machine_categories WHERE id = ?",
          machines: "SELECT * FROM machines WHERE id = ?",
          product_categories: "SELECT * FROM product_categories WHERE id = ?",
          products: "SELECT * FROM products WHERE id = ?",
          paper_types: "SELECT * FROM paper_types WHERE id = ?",
          gsm_options: "SELECT * FROM gsm_options WHERE id = ?",
          paper_sizes: "SELECT * FROM paper_sizes WHERE id = ?",
          printing_colours: "SELECT * FROM printing_colours WHERE id = ?",
          finishing_options: "SELECT * FROM finishing_options WHERE id = ?"
        };
        const existing = tx.prepare(selectMap[key]).get(id);
        if (!existing) {
          return { status: 404, error: "Record not found." };
        }
        const name = String(existing.name ?? "").trim();
        const reasons = [];
        switch (key) {
          case "machine_categories": {
            const linkedMachines = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machines WHERE category_id = ?`).get(id)?.c ?? 0);
            if (linkedMachines > 0) reasons.push(`${linkedMachines} machine(s)`);
            break;
          }
          case "machines": {
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE machine_id = ?`).get(id)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE machine_id = ?`).get(id)?.c ?? 0);
            const linkedSlips = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machine_slips WHERE machine_id = ?`).get(id)?.c ?? 0);
            const linkedHistory = Number(tx.prepare(`SELECT COUNT(*) AS c FROM production_history WHERE machine_id = ?`).get(id)?.c ?? 0);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            if (linkedSlips > 0) reasons.push(`${linkedSlips} machine slip(s)`);
            if (linkedHistory > 0) reasons.push(`${linkedHistory} production history record(s)`);
            break;
          }
          case "product_categories": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE category_id = ?`).get(id)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "products": {
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedInvItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE product_id = ?`).get(id)?.c ?? 0);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            if (linkedInvItems > 0) reasons.push(`${linkedInvItems} invoice item(s)`);
            break;
          }
          case "paper_types": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "gsm_options": {
            const gsmVal = String(existing.gsm_value ?? "").trim();
            const candidates = Array.from(new Set([name.toLowerCase(), gsmVal.toLowerCase(), `${gsmVal}gsm`.toLowerCase(), `${gsmVal} gsm`.toLowerCase()].filter(Boolean)));
            const ph = candidates.map(() => "?").join(",");
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "paper_sizes": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "printing_colours": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(printing_colours)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "finishing_options": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
        }
        if (reasons.length > 0) {
          return {
            status: 409,
            error: `Cannot delete "${name}" because it is currently used by ${reasons.join(", ")}. Reassign or mark it as Inactive instead.`
          };
        }
        const stmtMap = {
          machine_categories: "DELETE FROM machine_categories WHERE id = ?",
          machines: "DELETE FROM machines WHERE id = ?",
          product_categories: "DELETE FROM product_categories WHERE id = ?",
          products: "DELETE FROM products WHERE id = ?",
          paper_types: "DELETE FROM paper_types WHERE id = ?",
          gsm_options: "DELETE FROM gsm_options WHERE id = ?",
          paper_sizes: "DELETE FROM paper_sizes WHERE id = ?",
          printing_colours: "DELETE FROM printing_colours WHERE id = ?",
          finishing_options: "DELETE FROM finishing_options WHERE id = ?"
        };
        const info = tx.prepare(stmtMap[key]).run(id);
        if (info.changes === 0) {
          return { status: 404, error: "Record not found." };
        }
        return { status: 200, label: name };
      });
      if (result.error) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (req.authUser) writeAuditLog(req.authUser, "DELETE", key, id, `Removed ${result.label || `entry #${id}`}`);
      res.json({ ok: true });
    } catch {
      res.status(409).json({ error: "This item is referenced by existing records and cannot be deleted." });
    }
  });
  router.get("/roles", requirePermission("users.manage"), (_req, res) => {
    const db = getDb();
    const roles = db.prepare(`SELECT id, name, description, is_system FROM roles ORDER BY id ASC`).all();
    const permissions = db.prepare(`SELECT id, code, module, label FROM permissions ORDER BY module ASC, code ASC`).all();
    const links = db.prepare(`SELECT role_id, permission_id FROM role_permissions`).all();
    const permCodeById = /* @__PURE__ */ new Map();
    for (const p of permissions) permCodeById.set(Number(p.id), String(p.code));
    const permsByRole = /* @__PURE__ */ new Map();
    for (const l of links) {
      const rid = Number(l.role_id);
      const code = permCodeById.get(Number(l.permission_id));
      if (!code) continue;
      const arr = permsByRole.get(rid) || [];
      arr.push(code);
      permsByRole.set(rid, arr);
    }
    res.json({
      roles: roles.map((r) => ({ ...r, permissions: permsByRole.get(Number(r.id)) || [] })),
      permissions
    });
  });
  router.get("/users", requirePermission("users.manage"), (_req, res) => {
    const rows = getDb().prepare(
      `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
                u.is_active, u.last_login_at, u.created_at
         FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.id ASC`
    ).all();
    res.json({ users: rows });
  });
  router.post("/users", requirePermission("users.manage"), (req, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const roleExists = db.prepare(`SELECT id FROM roles WHERE id = ?`).get(parsed.data.role_id);
    if (!roleExists) {
      res.status(400).json({ error: "Selected role does not exist." });
      return;
    }
    const { hash, salt } = hashPassword(parsed.data.password);
    try {
      const info = db.prepare(
        `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, parsed.data.role_id, parsed.data.is_active);
      const user = loadUserWithPermissions(Number(info.lastInsertRowid));
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", "User", parsed.data.username, `Created user account ${parsed.data.full_name}`);
      res.status(201).json({ user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "Username already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to create user." });
    }
  });
  router.put("/users/:id", requirePermission("users.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(
      `SELECT u.id, u.username, u.role_id, u.is_active, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
    ).get(id);
    if (!existing) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const targetRole = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(parsed.data.role_id);
    if (!targetRole) {
      res.status(400).json({ error: "Selected role does not exist." });
      return;
    }
    if (req.authUser && id === req.authUser.id && parsed.data.is_active === 0) {
      res.status(409).json({ error: "You cannot deactivate your own active account." });
      return;
    }
    if (existing.role_name === "Administrator" && existing.is_active === 1 && (parsed.data.is_active === 0 || targetRole.name !== "Administrator")) {
      const adminCount = Number(
        db.prepare(
          `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
             WHERE r.name = 'Administrator' AND u.is_active = 1`
        ).get()?.c ?? 0
      );
      if (adminCount <= 1) {
        res.status(409).json({ error: "Cannot deactivate or demote the last active Administrator account." });
        return;
      }
    }
    if (parsed.data.new_password) {
      const { hash, salt } = hashPassword(parsed.data.new_password);
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name,
        parsed.data.email,
        parsed.data.role_id,
        parsed.data.is_active,
        hash,
        salt,
        id
      );
      revokeUserSessions(id);
    } else {
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name,
        parsed.data.email,
        parsed.data.role_id,
        parsed.data.is_active,
        id
      );
      if (parsed.data.is_active === 0) {
        revokeUserSessions(id);
      }
    }
    const user = loadUserWithPermissions(id);
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "User", String(existing.username), `Updated user account ${parsed.data.full_name}`);
    res.json({ user });
  });
  router.delete("/users/:id", requirePermission("users.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }
    if (req.authUser && id === req.authUser.id) {
      res.status(409).json({ error: "You cannot delete your own logged-in account." });
      return;
    }
    const result = withTransaction((tx) => {
      const existing = tx.prepare(
        `SELECT u.id, u.username, u.full_name, u.is_active, r.name AS role_name
           FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
      ).get(id);
      if (!existing) {
        return { status: 404, error: "User not found." };
      }
      if (existing.role_name === "Administrator") {
        const totalAdminCount = Number(
          tx.prepare(
            `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
               WHERE r.name = 'Administrator'`
          ).get()?.c ?? 0
        );
        if (totalAdminCount <= 1) {
          return { status: 409, error: "Cannot delete the last remaining Administrator account." };
        }
        if (existing.is_active === 1) {
          const activeAdminCount = Number(
            tx.prepare(
              `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
                 WHERE r.name = 'Administrator' AND u.is_active = 1`
            ).get()?.c ?? 0
          );
          if (activeAdminCount <= 1) {
            return { status: 409, error: "Cannot delete the last active Administrator account." };
          }
        }
      }
      tx.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
      tx.prepare(`DELETE FROM users WHERE id = ?`).run(id);
      return {
        status: 200,
        deleted: { id: existing.id, username: existing.username, full_name: existing.full_name }
      };
    });
    if (result.error || !result.deleted) {
      res.status(result.status).json({ error: result.error || "Failed to delete user." });
      return;
    }
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "DELETE",
        "User",
        result.deleted.username,
        `Deleted user account ${result.deleted.full_name}`
      );
    }
    res.json({ ok: true, deletedId: result.deleted.id });
  });
  router.post("/roles", requirePermission("users.manage"), (req, res) => {
    const schema = z2.object({
      name: z2.string().trim().min(2).max(60),
      description: z2.string().trim().max(300).default(""),
      permissions: z2.array(z2.string()).default([])
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const info = tx.prepare(`INSERT INTO roles (name, description, is_system) VALUES (?, ?, 0)`).run(parsed.data.name, parsed.data.description);
        const roleId = Number(info.lastInsertRowid);
        const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
        const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
        for (const code of parsed.data.permissions) {
          const p = permStmt.get(code);
          if (p?.id) linkStmt.run(roleId, Number(p.id));
        }
        return roleId;
      });
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Role", parsed.data.name, `Created custom role with ${parsed.data.permissions.length} permissions`);
      res.status(201).json({ id: created, name: parsed.data.name });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "A role with this name already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to create custom role." });
    }
  });
  router.put("/roles/:id", requirePermission("users.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid role ID" });
      return;
    }
    const schema = z2.object({
      description: z2.string().trim().max(300).optional(),
      permissions: z2.array(z2.string())
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const role = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(id);
    if (!role) {
      res.status(404).json({ error: "Role not found" });
      return;
    }
    if (role.name === "Administrator") {
      res.status(400).json({ error: "Administrator role permissions cannot be restricted." });
      return;
    }
    withTransaction((tx) => {
      if (typeof parsed.data.description === "string") {
        tx.prepare(`UPDATE roles SET description = ? WHERE id = ?`).run(parsed.data.description, id);
      }
      tx.prepare(`DELETE FROM role_permissions WHERE role_id = ?`).run(id);
      const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
      const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
      for (const code of parsed.data.permissions) {
        const p = permStmt.get(code);
        if (p?.id) linkStmt.run(id, Number(p.id));
      }
    });
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Role", role.name, `Updated role permissions (${parsed.data.permissions.length} assigned)`);
    res.json({ ok: true });
  });
  router.get("/sequences", requirePermission("settings.manage"), (_req, res) => {
    const db = getDb();
    syncDocumentSequences(db);
    const sequences = db.prepare(`SELECT * FROM document_sequences ORDER BY seq_key ASC`).all();
    res.json({ sequences });
  });
  router.put("/sequences/:key", requirePermission("settings.manage"), (req, res) => {
    const seqKey = String(req.params.key || "").trim();
    const schema = z2.object({
      prefix: z2.string().trim().min(1).max(12).regex(/^[A-Za-z0-9]+$/, "Prefix must be letters or numbers only"),
      padding: z2.coerce.number().int().min(3).max(8),
      separator: z2.enum(["-", "/", ""]),
      include_year: z2.coerce.number().int().min(0).max(1)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT seq_key FROM document_sequences WHERE seq_key = ?`).get(seqKey);
    if (!existing) {
      res.status(404).json({ error: "Sequence key not found" });
      return;
    }
    db.prepare(
      `UPDATE document_sequences
       SET prefix = ?, padding = ?, separator = ?, include_year = ?, updated_at = datetime('now')
       WHERE seq_key = ?`
    ).run(parsed.data.prefix.toUpperCase(), parsed.data.padding, parsed.data.separator, parsed.data.include_year, seqKey);
    const settingKeyMap = {
      customer: "prefix_customer",
      job_order: "prefix_job_order",
      invoice: "prefix_invoice",
      machine_slip: "prefix_machine_slip",
      payment: "prefix_payment",
      expense: "prefix_expense",
      purchase: "prefix_purchase",
      adjustment: "prefix_adjustment",
      supplier_payment: "prefix_supplier_payment",
      employee: "prefix_employee"
    };
    if (settingKeyMap[seqKey]) {
      db.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      ).run(settingKeyMap[seqKey], parsed.data.prefix.toUpperCase());
    }
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Sequence", seqKey, `Updated numbering format: ${parsed.data.prefix.toUpperCase()}${parsed.data.separator}${parsed.data.include_year ? "YYYY" + parsed.data.separator : ""}${"0".repeat(parsed.data.padding)}`);
    res.json({ sequence: db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) });
  });
  router.get("/system/lan-info", requirePermission("settings.manage"), (_req, res) => {
    const port = Number(process.env.PORT || 3e3);
    res.json({
      app_version: APP_VERSION,
      port,
      hostname: os.hostname(),
      platform: os.platform(),
      lan_urls: getLanUrls(port),
      local_url: `http://localhost:${port}`,
      db_path: DB_PATH,
      db_size_bytes: getDbFileSize(),
      integrity: verifyLiveDatabaseIntegrity()
    });
  });
  router.get("/reports/analytics", requirePermission("reports.view"), (req, res) => {
    const db = getDb();
    const preset = String(req.query.preset || "this_month");
    const now = /* @__PURE__ */ new Date();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let from = "";
    let to = iso(now);
    let periodLabel = "This Month";
    if (preset === "today") {
      from = iso(now);
      to = iso(now);
      periodLabel = "Today";
    } else if (preset === "yesterday") {
      const y = new Date(now.getTime() - 864e5);
      from = iso(y);
      to = iso(y);
      periodLabel = "Yesterday";
    } else if (preset === "this_week") {
      const dow = now.getDay();
      const diff = dow === 0 ? 6 : dow - 1;
      const start = new Date(now.getTime() - diff * 864e5);
      from = iso(start);
      to = iso(now);
      periodLabel = "This Week";
    } else if (preset === "this_month") {
      from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
      to = iso(now);
      periodLabel = "This Month";
    } else if (preset === "last_month") {
      const firstLast = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const endLast = new Date(now.getFullYear(), now.getMonth(), 0);
      from = iso(firstLast);
      to = iso(endLast);
      periodLabel = "Last Month";
    } else if (preset === "this_year") {
      from = `${now.getFullYear()}-01-01`;
      to = iso(now);
      periodLabel = "This Year";
    } else if (preset === "custom") {
      const qf = String(req.query.from || "");
      const qt = String(req.query.to || "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(qf)) from = qf;
      if (/^\d{4}-\d{2}-\d{2}$/.test(qt)) to = qt;
      periodLabel = from && to ? `${from} to ${to}` : "All Time";
    } else {
      from = "2000-01-01";
      to = "2099-12-31";
      periodLabel = "All Time";
    }
    const df = from || "2000-01-01";
    const dt = to || "2099-12-31";
    const totalSales = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const invoiceCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );
    const totalPayments = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const paymentCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );
    const recvTotals = getCustomerBalanceTotals(db);
    const totalExpenses = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses WHERE expense_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const totalPurchases = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM purchases WHERE status != 'Cancelled' AND purchase_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const supplierPaidInPeriod = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM supplier_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const totalSalaries = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM salary_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const netProfit = totalSales - totalPurchases - totalExpenses;
    const netCashFlow = totalPayments - totalExpenses - supplierPaidInPeriod;
    const customerSales = db.prepare(`
      SELECT c.id, c.customer_code, c.name, c.company_name,
             COUNT(DISTINCT i.id) AS invoice_count,
             COALESCE(SUM(i.total_amount), 0) AS sales,
             COALESCE(SUM(i.paid_amount), 0) AS paid,
             COALESCE(SUM(i.total_amount - i.paid_amount), 0) AS unpaid
      FROM customers c
      JOIN invoices i ON i.customer_id = c.id
      WHERE i.status NOT IN ('Cancelled','Void') AND i.invoice_date BETWEEN ? AND ?
      GROUP BY c.id
      ORDER BY sales DESC
    `).all(df, dt);
    const productSales = db.prepare(`
      SELECT ii.product_name,
             COALESCE(SUM(ii.quantity), 0) AS total_qty,
             COUNT(DISTINCT ii.invoice_id) AS invoice_count,
             COALESCE(SUM(ii.line_total), 0) AS revenue
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      WHERE i.status NOT IN ('Cancelled','Void') AND i.invoice_date BETWEEN ? AND ?
      GROUP BY ii.product_name
      ORDER BY revenue DESC
      LIMIT 25
    `).all(df, dt);
    const machineOrders = db.prepare(`
      SELECT COALESCE(m.name, 'Unassigned') AS machine_name,
             COUNT(jo.id) AS order_count,
             COALESCE(SUM(jo.quantity), 0) AS total_qty,
             COALESCE(SUM(CASE WHEN jo.status IN ('Pending','Assigned','In Production','On Hold') THEN 1 ELSE 0 END), 0) AS active_count
      FROM job_orders jo
      LEFT JOIN machines m ON m.id = jo.machine_id
      WHERE jo.order_date BETWEEN ? AND ?
      GROUP BY COALESCE(m.name, 'Unassigned')
      ORDER BY order_count DESC
    `).all(df, dt);
    const jobStatusBreakdown = db.prepare(`
      SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS value
      FROM job_orders
      WHERE order_date BETWEEN ? AND ?
      GROUP BY status
      ORDER BY count DESC
    `).all(df, dt);
    const salaryBreakdown = db.prepare(`
      SELECT e.employee_code, e.full_name, e.designation, sp.month_label,
             sp.base_salary, sp.bonus, sp.advance_amount, sp.deductions,
             sp.amount AS paid_amount, sp.remaining_salary, sp.payment_date, sp.status
      FROM salary_payments sp
      JOIN employees e ON e.id = sp.employee_id
      WHERE sp.payment_date BETWEEN ? AND ?
      ORDER BY sp.payment_date DESC
    `).all(df, dt);
    const supplierPurchases = db.prepare(`
      SELECT s.supplier_code, s.company_name, s.name,
             COUNT(p.id) AS purchase_count,
             COALESCE(SUM(p.total_amount), 0) AS total_purchased,
             COALESCE(SUM(p.paid_amount), 0) AS total_paid,
             COALESCE(SUM(p.remaining_amount), 0) AS pending
      FROM suppliers s
      JOIN purchases p ON p.supplier_id = s.id
      WHERE p.status != 'Cancelled' AND p.purchase_date BETWEEN ? AND ?
      GROUP BY s.id
      ORDER BY total_purchased DESC
    `).all(df, dt);
    const paymentMethods = db.prepare(`
      SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
      FROM payments
      WHERE payment_date BETWEEN ? AND ?
      GROUP BY method
      ORDER BY total DESC
    `).all(df, dt);
    const pendingInvoices = db.prepare(`
      SELECT i.invoice_number, i.invoice_date, i.due_date, i.total_amount, i.paid_amount,
             (i.total_amount - i.paid_amount) AS balance, i.status,
             c.customer_code, c.name AS customer_name, c.mobile AS customer_mobile
      FROM invoices i
      JOIN customers c ON c.id = i.customer_id
      WHERE i.status IN ('Unpaid', 'Partially Paid')
      ORDER BY i.due_date ASC
    `).all();
    const expenseByCategory = db.prepare(`
      SELECT category, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
      FROM expenses
      WHERE expense_date BETWEEN ? AND ?
      GROUP BY category
      ORDER BY total DESC
    `).all(df, dt);
    const expensesList = db.prepare(`
      SELECT expense_number, expense_date, category, title, vendor, payment_method, amount
      FROM expenses
      WHERE expense_date BETWEEN ? AND ?
      ORDER BY expense_date DESC
    `).all(df, dt);
    const purchasesList = db.prepare(`
      SELECT p.purchase_number, p.purchase_date, s.company_name, s.name AS supplier_name,
             p.item_description, p.quantity, p.unit_cost, p.total_amount, p.paid_amount, p.remaining_amount, p.status
      FROM purchases p
      JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.purchase_date BETWEEN ? AND ?
      ORDER BY p.purchase_date DESC
    `).all(df, dt);
    const dailySales = db.prepare(`
      SELECT invoice_date AS label, COALESCE(SUM(total_amount), 0) AS sales
      FROM invoices
      WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?
      GROUP BY invoice_date
      ORDER BY invoice_date ASC
      LIMIT 62
    `).all(df, dt);
    res.json({
      period: { preset, label: periodLabel, from: df, to: dt },
      accounting_note: "Sales are recognized on an accrual basis from issued non-cancelled invoices (unpaid invoices are NOT counted as cash received). Net Profit = Invoiced Sales \u2212 Supplier Purchases \u2212 Operating Expenses. Salaries paid are shown separately and tracked within operating expenses where booked; Net Cash Flow = Cash Received \u2212 Operating Expenses \u2212 Supplier Payments.",
      summary: {
        total_sales: totalSales,
        invoice_count: invoiceCount,
        total_payments: totalPayments,
        payment_count: paymentCount,
        outstanding_receivables: recvTotals.pending,
        total_expenses: totalExpenses,
        total_purchases: totalPurchases,
        supplier_paid_in_period: supplierPaidInPeriod,
        total_salaries: totalSalaries,
        net_profit: netProfit,
        net_cash_flow: netCashFlow
      },
      customer_sales: customerSales,
      product_sales: productSales,
      machine_orders: machineOrders,
      job_status_breakdown: jobStatusBreakdown,
      salary_breakdown: salaryBreakdown,
      supplier_purchases: supplierPurchases,
      payment_methods: paymentMethods,
      pending_invoices: pendingInvoices,
      expense_by_category: expenseByCategory,
      expenses_list: expensesList,
      purchases_list: purchasesList,
      daily_sales: dailySales
    });
  });
  router.get("/audit-logs", requirePermission("users.manage"), (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    const db = getDb();
    if (q) {
      const like = `%${q}%`;
      const logs = db.prepare(
        `SELECT * FROM audit_logs
           WHERE lower(username) LIKE ? OR lower(action) LIKE ? OR lower(entity_type) LIKE ? OR lower(details) LIKE ?
           ORDER BY id DESC LIMIT 200`
      ).all(like, like, like, like);
      res.json({ logs });
      return;
    }
    res.json({ logs: db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200`).all() });
  });
  router.get("/backups", requirePermission("backups.manage"), (_req, res) => {
    const backups = getDb().prepare(`SELECT * FROM backups ORDER BY id DESC`).all();
    const settings = getSettingsMap();
    res.json({
      backups,
      db_size_bytes: getDbFileSize(),
      db_path: DB_PATH,
      backup_dir: BACKUP_DIR,
      integrity: verifyLiveDatabaseIntegrity(),
      auto_backup: {
        enabled: settings.auto_backup_enabled === "1",
        interval_hours: Number(settings.auto_backup_interval_hours || 24),
        last_run: settings.auto_backup_last_run || ""
      }
    });
  });
  router.get("/backups/integrity", requirePermission("backups.manage"), (_req, res) => {
    res.json({ integrity: verifyLiveDatabaseIntegrity() });
  });
  router.put("/backups/auto-config", requirePermission("backups.manage"), (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const rawInterval = Number(req.body?.interval_hours);
    const intervalHours = Number.isFinite(rawInterval) ? Math.max(1, Math.min(168, Math.round(rawInterval))) : 24;
    const db = getDb();
    const upsert = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    upsert.run("auto_backup_enabled", enabled ? "1" : "0");
    upsert.run("auto_backup_interval_hours", String(intervalHours));
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "BackupConfig", "auto_backup", `Auto-backup ${enabled ? "enabled" : "disabled"} (every ${intervalHours}h)`);
    res.json({ enabled, interval_hours: intervalHours });
  });
  router.post("/backups", requirePermission("backups.manage"), (req, res) => {
    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, 200) : "";
    try {
      const backup = createDatabaseBackup(req.authUser?.username || "system", notes);
      if (req.authUser) writeAuditLog(req.authUser, "BACKUP", "Database", backup.filename, `Created SQLite backup (${backup.size_bytes} bytes)`);
      res.status(201).json({ backup });
    } catch {
      res.status(500).json({ error: "Failed to create database backup snapshot." });
    }
  });
  router.post("/backups/:filename/verify", requirePermission("backups.manage"), (req, res) => {
    const filename = path2.basename(String(req.params.filename || ""));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: "Invalid backup filename" });
      return;
    }
    const targetPath = path2.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path2.sep) || !fs2.existsSync(targetPath)) {
      res.status(404).json({ error: "Backup file not found" });
      return;
    }
    try {
      const verification = verifyBackupFile(targetPath);
      res.json({ filename, verification });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Verification failed" });
    }
  });
  router.post("/backups/restore", requirePermission("backups.manage"), (req, res) => {
    const filename = path2.basename(String(req.body?.filename || ""));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: "Invalid backup filename" });
      return;
    }
    const targetPath = path2.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path2.sep) || !fs2.existsSync(targetPath)) {
      res.status(404).json({ error: "Backup file not found" });
      return;
    }
    try {
      const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || "admin", filename);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Restore failed" });
    }
  });
  router.post("/backups/upload", requirePermission("backups.manage"), (req, res) => {
    const base64 = typeof req.body?.content_base64 === "string" ? req.body.content_base64 : "";
    const restoreNow = Boolean(req.body?.restore_now);
    if (!base64) {
      res.status(400).json({ error: "Backup file content is required." });
      return;
    }
    const buf = Buffer.from(base64, "base64");
    if (buf.length < 1024 || buf.length > 18 * 1024 * 1024) {
      res.status(400).json({ error: "Backup file size must be between 1 KB and 18 MB (JSON upload limit is 25 MB)." });
      return;
    }
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const filename = `usprintings-backup-uploaded-${stamp}.sqlite`;
    const targetPath = path2.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path2.sep)) {
      res.status(400).json({ error: "Invalid backup destination path." });
      return;
    }
    let committed = false;
    try {
      fs2.writeFileSync(targetPath, buf);
      const verification = verifyBackupFile(targetPath);
      if (!verification.ok) {
        fs2.unlinkSync(targetPath);
        res.status(400).json({ error: `Uploaded file failed SQLite integrity check: ${verification.status}` });
        return;
      }
      const db = getDb();
      db.prepare(`INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`).run(
        filename,
        buf.length,
        req.authUser?.username || "admin",
        "Uploaded external backup"
      );
      committed = true;
      if (req.authUser) {
        writeAuditLog(req.authUser, "UPLOAD", "Database", filename, `Uploaded backup (${buf.length} bytes)${restoreNow ? " and restored" : ""}`);
      }
      if (restoreNow) {
        const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || "admin", filename);
        res.status(201).json({ filename, verification, restored: true, ...result });
        return;
      }
      res.status(201).json({ filename, verification, restored: false });
    } catch (err) {
      if (!committed && fs2.existsSync(targetPath)) {
        try {
          fs2.unlinkSync(targetPath);
        } catch {
        }
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to process uploaded backup." });
    }
  });
  router.get("/backups/:filename/download", requirePermission("backups.manage"), (req, res) => {
    const filename = path2.basename(String(req.params.filename || ""));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: "Invalid backup filename" });
      return;
    }
    const targetPath = path2.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path2.sep) || !fs2.existsSync(targetPath)) {
      res.status(404).json({ error: "Backup file not found" });
      return;
    }
    res.download(targetPath, filename);
  });
  router.get("/demo-data/status", requirePermission("backups.manage"), (_req, res) => {
    try {
      res.json(getDemoDataStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Unable to read demo data status" });
    }
  });
  router.post("/demo-data/load", requirePermission("backups.manage"), (req, res) => {
    try {
      const result = seedDemoData(req.authUser?.username || "system");
      res.status(result.already_loaded ? 200 : 201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Unable to load demo data" });
    }
  });
  router.delete("/demo-data", requirePermission("backups.manage"), (req, res) => {
    try {
      const result = removeDemoData(req.authUser?.username || "system");
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Unable to remove demo data" });
    }
  });
  return router;
}

// server.ts
dotenv.config();
var PORT = Number(process.env.PORT || 3e3);
var HOST = process.env.HOST || "0.0.0.0";
var isProduction = process.env.NODE_ENV === "production";
getDb();
seedInitialData();
syncEnvAdminAccount();
function checkScheduledAutoBackup() {
  try {
    const db = getDb();
    const rows = db.prepare(
      "SELECT setting_key, setting_value FROM company_settings WHERE setting_key IN ('auto_backup_enabled', 'auto_backup_interval_hours', 'auto_backup_last_run')"
    ).all();
    const cfg = {};
    for (const r of rows) cfg[r.setting_key] = r.setting_value;
    if (cfg.auto_backup_enabled !== "1") return;
    const parsedInterval = Number(cfg.auto_backup_interval_hours || "24");
    const intervalHours = Number.isFinite(parsedInterval) ? Math.max(1, Math.min(168, Math.round(parsedInterval))) : 24;
    const lastRunMs = cfg.auto_backup_last_run ? Date.parse(cfg.auto_backup_last_run) : 0;
    const elapsedMs = Date.now() - (Number.isFinite(lastRunMs) ? lastRunMs : 0);
    if (elapsedMs < intervalHours * 3600 * 1e3) return;
    const backup = createDatabaseBackup("auto-scheduler", "Scheduled automatic backup");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES ('auto_backup_last_run', ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`
    ).run(now, now);
    console.log(`[auto-backup] Created scheduled snapshot: ${backup.filename}`);
  } catch (err) {
    console.error("[auto-backup] Scheduled backup check failed:", err);
  }
}
var app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "25mb" }));
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use("/api", createApiRouter());
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});
app.use((err, req, res, next) => {
  if (!req.path.startsWith("/api")) {
    next(err);
    return;
  }
  const e = err;
  if (e?.type === "entity.too.large" || e?.status === 413) {
    res.status(413).json({ error: "Request payload is too large (maximum 25 MB JSON body)." });
    return;
  }
  if (e?.type === "entity.parse.failed" || err instanceof SyntaxError && e?.status === 400) {
    res.status(400).json({ error: "Invalid JSON in request body." });
    return;
  }
  next(err);
});
async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.STATIC_DIR ? path3.resolve(process.env.STATIC_DIR) : path3.resolve(process.cwd(), "dist");
    if (fs3.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path3.join(distDir, "index.html"));
      });
    }
  }
  let shuttingDown = false;
  let backupTimer = null;
  let initialBackupTimer = null;
  const server = app.listen(PORT, HOST, () => {
    const addr = server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
    console.log(`US Printings ERP server running at http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${actualPort}`);
    backupTimer = setInterval(checkScheduledAutoBackup, 15 * 60 * 1e3);
    backupTimer.unref();
    initialBackupTimer = setTimeout(checkScheduledAutoBackup, 2e4);
    initialBackupTimer.unref();
  });
  const gracefulShutdown = (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Shutting down cleanly (${reason})...`);
    if (backupTimer) clearInterval(backupTimer);
    if (initialBackupTimer) clearTimeout(initialBackupTimer);
    const finalizeDb = () => {
      try {
        const db = getDb();
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch (err) {
        console.error("[server] WAL checkpoint warning during shutdown:", err);
      }
      closeDb();
      console.log("[server] SQLite closed cleanly.");
      process.exit(0);
    };
    const forceTimer = setTimeout(finalizeDb, 4e3);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      finalizeDb();
    });
  };
  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
  process.on("message", (msg) => {
    if (msg === "shutdown") gracefulShutdown("IPC shutdown");
  });
  if (process.env.ELECTRON_DESKTOP === "1" && process.stdin) {
    process.stdin.setEncoding("utf8");
    let buf = "";
    process.stdin.on("data", (chunk) => {
      buf += String(chunk);
      if (buf.includes("SHUTDOWN")) {
        gracefulShutdown("desktop stdin SHUTDOWN");
      }
    });
    process.stdin.on("end", () => gracefulShutdown("desktop stdin EOF"));
    process.stdin.resume();
  }
}
startServer().catch((err) => {
  console.error("Failed to start US Printings ERP server:", err);
  process.exit(1);
});
