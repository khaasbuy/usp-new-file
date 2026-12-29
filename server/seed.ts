import { getDb, syncDocumentSequences, withTransaction } from './db';

export const DEFAULT_PERMISSIONS = [
  { code: 'dashboard.view', module: 'Dashboard', label: 'View business dashboard & KPIs' },
  { code: 'customers.view', module: 'Customers', label: 'View customers and profiles' },
  { code: 'customers.manage', module: 'Customers', label: 'Add, edit, export & archive customers' },
  { code: 'customers.delete', module: 'Customers', label: 'Delete unlinked customers' },
  { code: 'orders.manage', module: 'Job Orders', label: 'Create and update job orders & slips' },
  { code: 'invoices.manage', module: 'Invoices', label: 'Create and manage invoices' },
  { code: 'payments.manage', module: 'Payments', label: 'Record customer payments & adjustments' },
  { code: 'expenses.manage', module: 'Expenses', label: 'Record expenses, suppliers & purchases' },
  { code: 'employees.manage', module: 'HR & Payroll', label: 'Manage employees and HR records' },
  { code: 'salaries.view', module: 'HR & Payroll', label: 'View & process employee salaries' },
  { code: 'reports.view', module: 'Reports', label: 'View and export financial reports' },
  { code: 'settings.manage', module: 'Settings', label: 'Configure company settings & master data' },
  { code: 'backups.manage', module: 'Backup & Restore', label: 'Create and download database backups' },
  { code: 'users.manage', module: 'Users & Permissions', label: 'Manage user accounts and roles' },
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  company_name: 'US PRINTINGS',
  tagline: 'Customized Printing Solutions',
  logo_url: '',
  address: 'Plot 14-B, Industrial Printing Market, Lahore, Pakistan',
  phone: '+92 42 3578 4410',
  whatsapp: '+92 300 845 2190',
  email: 'info@usprintings.com.pk',
  ntn_number: '4182904-6',
  invoice_footer: 'Thank you for choosing US Printings. Goods once printed to approved proof cannot be returned.',
  currency: 'PKR',
  date_format: 'DD MMM YYYY',
  prefix_customer: 'CUST',
  prefix_job_order: 'JO',
  prefix_invoice: 'INV',
  prefix_payment: 'REC',
  prefix_expense: 'EXP',
  prefix_purchase: 'PO',
  prefix_machine_slip: 'MS',
  prefix_adjustment: 'ADJ',
  prefix_supplier_payment: 'SPY',
  theme: 'light',
  default_printer: 'HP LaserJet Pro M404dn (Office)',
  db_mode: 'SQLite Central Service (LAN-Ready)',
  lan_server_port: '3000',
  auto_backup_enabled: '0',
  auto_backup_interval_hours: '24',
  auto_backup_last_run: '',
};

const DEFAULT_EXPENSE_CATEGORIES = [
  ['Raw Materials', 'Paper, board, inks, plates, and lamination rolls'],
  ['Utilities', 'Electricity, gas, water, and generator fuel'],
  ['Maintenance', 'Press servicing, rollers, blankets, and spare parts'],
  ['Salaries', 'Staff wages, payroll, and bonuses'],
  ['Rent', 'Press floor lease and storage warehouse rent'],
  ['Delivery', 'Local cargo, rider dispatch, and freight charges'],
  ['Office & Admin', 'Stationery, software, and internet bills'],
];

const DEFAULT_PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque', 'Online'];

export function seedInitialData(): void {
  const db = getDb();

  // Always ensure default permissions, roles, settings, categories, and payment methods exist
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
    insertRole.run('Administrator', 'Full system access across all ERP modules, settings, backups, and user controls.', 1);
    insertRole.run('Manager', 'Supervises operations, customers, job orders, invoices, expenses, staff, and reports.', 1);
    insertRole.run('Accountant', 'Manages invoices, payments, customer ledgers, expenses, purchases, salaries, and reports.', 1);
    insertRole.run('Sales & Front Desk', 'Manages customers, job orders, invoices, and customer payment intake.', 1);
    insertRole.run('Machine Operator', 'Views assigned production jobs, machines, and shop-floor slips without financial data.', 1);
    insertRole.run('Production Operator', 'Views job orders, machines, paper specs, machine slips, and updates production stages.', 1);
    insertRole.run('Employee', 'Limited self-service access to dashboard and own operational tasks.', 1);

    const allPerms = tx.prepare(`SELECT id, code FROM permissions`).all();
    const permByCode = new Map<string, number>();
    for (const p of allPerms) permByCode.set(String(p.code), Number(p.id));

    const grant = tx.prepare(
      `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`
    );
    const getRoleId = (name: string): number => {
      const row = tx.prepare(`SELECT id FROM roles WHERE name = ?`).get(name);
      return Number(row?.id);
    };

    const adminId = getRoleId('Administrator');
    for (const pid of permByCode.values()) grant.run(adminId, pid);

    const managerId = getRoleId('Manager');
    for (const code of ['dashboard.view', 'customers.view', 'customers.manage', 'orders.manage', 'invoices.manage', 'payments.manage', 'expenses.manage', 'employees.manage', 'reports.view']) {
      const pid = permByCode.get(code);
      if (pid) grant.run(managerId, pid);
    }

    const accountantId = getRoleId('Accountant');
    for (const code of ['dashboard.view', 'customers.view', 'invoices.manage', 'payments.manage', 'expenses.manage', 'employees.manage', 'salaries.view', 'reports.view']) {
      const pid = permByCode.get(code);
      if (pid) grant.run(accountantId, pid);
    }

    const salesId = getRoleId('Sales & Front Desk');
    for (const code of ['dashboard.view', 'customers.view', 'customers.manage', 'orders.manage', 'invoices.manage', 'payments.manage']) {
      const pid = permByCode.get(code);
      if (pid) grant.run(salesId, pid);
    }

    const machineOpId = getRoleId('Machine Operator');
    for (const code of ['dashboard.view', 'orders.manage']) {
      const pid = permByCode.get(code);
      if (pid) grant.run(machineOpId, pid);
    }

    const prodId = getRoleId('Production Operator');
    for (const code of ['dashboard.view', 'customers.view', 'orders.manage']) {
      const pid = permByCode.get(code);
      if (pid) grant.run(prodId, pid);
    }

    const empId = getRoleId('Employee');
    for (const code of ['dashboard.view']) {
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
    // Ensure standard printing lookup presets exist on a fresh database (no demo business data)
    const ensureCount = (table: string): number =>
      Number(tx.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get()?.c ?? 0);

    if (ensureCount('machine_categories') === 0) {
      const mCatStmt = tx.prepare(`INSERT INTO machine_categories (name, description) VALUES (?, ?)`);
      mCatStmt.run('Offset Printing', 'Sheet-fed multi-colour commercial offset presses');
      mCatStmt.run('Digital Printing', 'Short-run laser and variable data presses');
      mCatStmt.run('Finishing & Binding', 'Cutting, lamination, die-cutting, and binding equipment');
      mCatStmt.run('Wide Format', 'Flex, vinyl, and banner solvent/UV printers');
    }

    if (ensureCount('product_categories') === 0) {
      const pCatStmt = tx.prepare(`INSERT INTO product_categories (name, description) VALUES (?, ?)`);
      pCatStmt.run('Commercial Print', 'Brochures, flyers, catalogues, and letterheads');
      pCatStmt.run('Packaging & Boxes', 'Folding cartons, mono cartons, and rigid boxes');
      pCatStmt.run('Corporate Stationery', 'Business cards, envelopes, folders, and diaries');
      pCatStmt.run('Books & Publishing', 'Annual reports, magazines, calendars, and notebooks');
      pCatStmt.run('Labels & Stickers', 'Die-cut product labels, vinyl decals, and barcodes');
    }

    if (ensureCount('paper_types') === 0) {
      const paperStmt = tx.prepare(`INSERT INTO paper_types (name, description) VALUES (?, ?)`);
      for (const [name, desc] of [
        ['Art Paper (Gloss/Matte)', 'Coated smooth stock for brochures and catalogues'],
        ['Art Card', 'Heavy coated card for covers, folders, and cards'],
        ['Bleach Board (FBB)', 'Food & pharma grade folding box board'],
        ['Offset Paper (Woodfree)', 'Uncoated bright white writing/letterhead paper'],
        ['Kraft Board', 'Natural brown eco-friendly packaging board'],
        ['Sticker Paper (Mirror Coat)', 'Adhesive-backed label stock'],
      ]) paperStmt.run(name, desc);
    }

    if (ensureCount('gsm_options') === 0) {
      const gsmStmt = tx.prepare(`INSERT INTO gsm_options (name, gsm_value, description) VALUES (?, ?, ?)`);
      for (const [name, val, desc] of [
        ['80 GSM', 80, 'Standard letterhead and inner text pages'],
        ['100 GSM', 100, 'Premium stationery and invoice books'],
        ['128 GSM', 128, 'Flyers, leaflets, and light brochures'],
        ['150 GSM', 150, 'High-grade brochures and magazine spreads'],
        ['250 GSM', 250, 'Light box covers and catalogue jackets'],
        ['300 GSM', 300, 'Heavy cartons, invitations, and table tents'],
        ['350 GSM', 350, 'Premium business cards and presentation folders'],
      ] as Array<[string, number, string]>) gsmStmt.run(name, val, desc);
    }

    if (ensureCount('paper_sizes') === 0) {
      const sizeStmt = tx.prepare(`INSERT INTO paper_sizes (name, dimensions, description) VALUES (?, ?, ?)`);
      for (const [name, dim, desc] of [
        ['A4', '210 × 297 mm', 'Standard letterhead and flyer size'],
        ['A3', '297 × 420 mm', 'Posters and spread proofs'],
        ['A5', '148 × 210 mm', 'Handbills, booklets, and pads'],
        ['20 × 30 in', '508 × 762 mm', 'Standard commercial offset sheet'],
        ['23 × 36 in', '584 × 914 mm', 'Large press packaging sheet'],
        ['25 × 36 in', '635 × 914 mm', 'Extended box & catalogue sheet'],
      ]) sizeStmt.run(name, dim, desc);
    }

    if (ensureCount('printing_colours') === 0) {
      const colStmt = tx.prepare(`INSERT INTO printing_colours (name, description) VALUES (?, ?)`);
      for (const [name, desc] of [
        ['4+4 CMYK (Double Side)', 'Full process colour front and back'],
        ['4+0 CMYK (Single Side)', 'Full process colour one side only'],
        ['4+4 CMYK + Pantone Spot', 'Process colour plus brand spot ink'],
        ['2+0 Two Colour', 'Cost-effective corporate stationery run'],
        ['1+1 Black & White', 'Single black ink double-sided run'],
      ]) colStmt.run(name, desc);
    }

    if (ensureCount('finishing_options') === 0) {
      const finStmt = tx.prepare(`INSERT INTO finishing_options (name, base_rate, description) VALUES (?, ?, ?)`);
      for (const [name, rate, desc] of [
        ['Matte Lamination', 4.5, 'Velvet non-reflective protective film'],
        ['Gloss Lamination', 4.0, 'High-shine moisture-resistant coating'],
        ['Spot UV + Matte', 8.0, 'Raised glossy highlights over matte stock'],
        ['Die-Cutting & Creasing', 3.5, 'Custom contour cutting and fold scoring'],
        ['Gold / Silver Foil Stamping', 11.0, 'Metallic hot foil brand accents'],
        ['Perfect Binding', 22.0, 'Glued spine book and catalogue finishing'],
        ['Saddle Stitching', 6.5, 'Center-stapled booklet binding'],
      ] as Array<[string, number, string]>) finStmt.run(name, rate, desc);
    }
  });
}

