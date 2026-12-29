import crypto from 'node:crypto';
import {
  calculateJobOrderTotal,
  calculateSalaryTotals,
  deriveInvoiceStatus,
} from '../src/lib/erpMath';
import { getDb, withTransaction } from './db';

type DB = ReturnType<typeof getDb>;

export const DEMO_TRACKED_TABLES = [
  'payments',
  'machine_slips',
  'production_history',
  'invoice_items',
  'invoices',
  'job_order_items',
  'job_orders',
  'supplier_payments',
  'purchases',
  'expenses',
  'salary_payments',
  'employees',
  'suppliers',
  'customers',
  'products',
  'machines',
] as const;

type DemoTableName = (typeof DEMO_TRACKED_TABLES)[number];

export interface DemoDataStatus {
  loaded: boolean;
  total_records: number;
  counts: Record<DemoTableName, number>;
}

export interface DemoLoadResult {
  already_loaded: boolean;
  batch_id: string | null;
  status: DemoDataStatus;
}

export interface DemoRemoveResult {
  removed_total: number;
  removed_counts: Record<string, number>;
  skipped_count: number;
  skipped_tables: Record<string, number>;
  status: DemoDataStatus;
}

function isoDateDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function monthLabelDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

export function ensureDemoTrackingTable(db: DB): void {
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

function tableExists(db: DB, name: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name);
  return Boolean(row);
}

export function getDemoDataStatus(db: DB = getDb()): DemoDataStatus {
  ensureDemoTrackingTable(db);
  const counts = {} as Record<DemoTableName, number>;
  let total = 0;

  for (const tbl of DEMO_TRACKED_TABLES) {
    if (!tableExists(db, tbl)) {
      counts[tbl] = 0;
      continue;
    }
    // Table names come strictly from the hardcoded DEMO_TRACKED_TABLES allowlist
    const row = db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM demo_records dr
         JOIN ${tbl} t ON t.id = dr.row_id
         WHERE dr.table_name = ?`
      )
      .get(tbl);
    const c = Number(row?.c ?? 0);
    counts[tbl] = c;
    total += c;
  }

  return {
    loaded: total > 0,
    total_records: total,
    counts,
  };
}

/**
 * Inserts realistic, clearly marked [DEMO] / DEMO- test records across all ERP modules
 * without modifying real business rows or incrementing live document_sequences.
 * Idempotent: returns existing status if demo records are already present.
 */
export function seedDemoData(actorUsername = 'system'): DemoLoadResult {
  const db = getDb();
  ensureDemoTrackingTable(db);

  const current = getDemoDataStatus(db);
  if (current.loaded) {
    return { already_loaded: true, batch_id: null, status: current };
  }

  const batchId = `DEMO-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  withTransaction((tx) => {
    ensureDemoTrackingTable(tx);

    const trackStmt = tx.prepare(
      `INSERT OR REPLACE INTO demo_records (table_name, row_id, batch_id) VALUES (?, ?, ?)`
    );
    const track = (table: DemoTableName, id: number) => {
      trackStmt.run(table, id, batchId);
    };

    const getCatId = (table: 'machine_categories' | 'product_categories', name: string): number | null => {
      const r = tx.prepare(`SELECT id FROM ${table} WHERE lower(name) = lower(?) LIMIT 1`).get(name);
      return r ? Number(r.id) : null;
    };

    // ---------------- 1. MACHINES (5) ----------------
    const machineDefs = [
      { code: 'MCH-DEMO-01', name: 'Heidelberg Speedmaster XL 75 [DEMO]', cat: 'Offset Printing', model: 'XL 75-4P', cap: '15,000 sheets/hr', status: 'Running', op: 'Imran Qureshi' },
      { code: 'MCH-DEMO-02', name: 'Konica Minolta AccurioPress C4080 [DEMO]', cat: 'Digital Printing', model: 'C4080', cap: '81 ppm SRA3', status: 'Operational', op: 'Bilal Ahmed' },
      { code: 'MCH-DEMO-03', name: 'Polar 115 Guillotine Cutter [DEMO]', cat: 'Finishing & Binding', model: 'N 115 PLUS', cap: '115 cm width', status: 'Operational', op: 'Naveed Akhtar' },
      { code: 'MCH-DEMO-04', name: 'Auto Thermal Laminator 390 [DEMO]', cat: 'Finishing & Binding', model: 'YDFM-390', cap: '1,200 sheets/hr', status: 'Running', op: 'Waqas Raza' },
      { code: 'MCH-DEMO-05', name: 'Heidelberg Die-Cutting Press [DEMO]', cat: 'Finishing & Binding', model: 'SBB 57x82', cap: '3,500 sheets/hr', status: 'Maintenance', op: 'Kamran Siddiqui' },
    ];
    const machineIds: number[] = [];
    const insMachine = tx.prepare(`
      INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const m of machineDefs) {
      const info = insMachine.run(
        m.code,
        m.name,
        getCatId('machine_categories', m.cat),
        m.model,
        m.cap,
        m.status,
        m.op,
        'DEMO test machine record'
      );
      const id = Number(info.lastInsertRowid);
      machineIds.push(id);
      track('machines', id);
    }

    // ---------------- 2. PRODUCTS (10) ----------------
    const productDefs = [
      { code: 'PRD-DEMO-01', name: 'Visiting Cards [DEMO]', cat: 'Corporate Stationery', unit: 'pcs', rate: 4.5, paper: 'Art Card', gsm: '300 GSM', size: '3.5x2 in', color: '4+4 CMYK', finish: 'Matte Lamination', sides: 'Double Side' },
      { code: 'PRD-DEMO-02', name: 'Letterheads [DEMO]', cat: 'Corporate Stationery', unit: 'pcs', rate: 12, paper: 'Offset Paper', gsm: '100 GSM', size: 'A4', color: '4+0 CMYK', finish: 'Cutting', sides: 'Single Side' },
      { code: 'PRD-DEMO-03', name: 'Envelopes [DEMO]', cat: 'Corporate Stationery', unit: 'pcs', rate: 18, paper: 'Offset Paper', gsm: '120 GSM', size: 'DL / 9x4 in', color: '4+0 CMYK', finish: 'Die-Cut & Pasting', sides: 'Single Side' },
      { code: 'PRD-DEMO-04', name: 'Brochures [DEMO]', cat: 'Commercial Print', unit: 'pcs', rate: 32, paper: 'Art Paper', gsm: '170 GSM', size: 'A4 Tri-Fold', color: '4+4 CMYK', finish: 'Creasing & Folding', sides: 'Double Side' },
      { code: 'PRD-DEMO-05', name: 'Flyers [DEMO]', cat: 'Commercial Print', unit: 'pcs', rate: 8, paper: 'Art Paper', gsm: '128 GSM', size: 'A5', color: '4+4 CMYK', finish: 'Trimming', sides: 'Double Side' },
      { code: 'PRD-DEMO-06', name: 'Stickers [DEMO]', cat: 'Labels & Stickers', unit: 'pcs', rate: 6.5, paper: 'Sticker Paper', gsm: '115 GSM', size: '3x3 in', color: '4+0 CMYK', finish: 'Kiss-Cut', sides: 'Single Side' },
      { code: 'PRD-DEMO-07', name: 'Paper Bags [DEMO]', cat: 'Packaging & Boxes', unit: 'pcs', rate: 65, paper: 'Kraft Board', gsm: '250 GSM', size: '10x12x4 in', color: '2+0 Spot', finish: 'Rope Handle & Eyelet', sides: 'Single Side' },
      { code: 'PRD-DEMO-08', name: 'Packaging Boxes [DEMO]', cat: 'Packaging & Boxes', unit: 'pcs', rate: 48, paper: 'Box Board', gsm: '350 GSM', size: '6x4x2 in', color: '4+0 CMYK', finish: 'Die-Cut & Spot UV', sides: 'Single Side' },
      { code: 'PRD-DEMO-09', name: 'Product Catalogues [DEMO]', cat: 'Books & Publishing', unit: 'pcs', rate: 145, paper: 'Matt Paper', gsm: '150 GSM', size: 'A4 (16 Pages)', color: '4+4 CMYK', finish: 'Saddle Stitch', sides: 'Double Side' },
      { code: 'PRD-DEMO-10', name: 'Restaurant Menu Cards [DEMO]', cat: 'Commercial Print', unit: 'pcs', rate: 85, paper: 'Art Card', gsm: '350 GSM', size: 'A4 Folded', color: '4+4 CMYK', finish: 'Gloss Lamination', sides: 'Double Side' },
    ];
    const productIds: number[] = [];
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
        getCatId('product_categories', p.cat),
        p.unit,
        p.rate,
        p.paper,
        p.gsm,
        p.size,
        p.color,
        p.finish,
        p.sides,
        'DEMO printing product preset'
      );
      const id = Number(info.lastInsertRowid);
      productIds.push(id);
      track('products', id);
    }

    // ---------------- 3. CUSTOMERS (15) ----------------
    const customerDefs = [
      { code: 'CUST-DEMO-01', name: 'Tariq Mahmood [DEMO]', company: 'Crescent Textiles Ltd', mobile: '0300-4112201', addr: 'Gulberg III, Lahore', type: 'Corporate', opening: 12000 },
      { code: 'CUST-DEMO-02', name: 'Ayesha Siddiqui [DEMO]', company: 'MedCore Pharma', mobile: '0301-5223302', addr: 'Clifton Block 5, Karachi', type: 'Corporate', opening: 0 },
      { code: 'CUST-DEMO-03', name: 'Usman Farooq [DEMO]', company: 'Artisan Bakehouse', mobile: '0321-6334403', addr: 'F-7 Markaz, Islamabad', type: 'Commercial', opening: 5000 },
      { code: 'CUST-DEMO-04', name: 'Sana Khalid [DEMO]', company: 'Vertex Marketing Agency', mobile: '0333-7445504', addr: 'DHA Phase 5, Lahore', type: 'Agency', opening: 0 },
      { code: 'CUST-DEMO-05', name: 'Hamza Sheikh [DEMO]', company: 'Royal Sweets & Bakers', mobile: '0302-8556605', addr: 'Model Town, Multan', type: 'Commercial', opening: 0 },
      { code: 'CUST-DEMO-06', name: 'Hina Rashid [DEMO]', company: 'Noor Cosmetics', mobile: '0312-9667706', addr: 'PECHS Block 2, Karachi', type: 'Commercial', opening: 8000 },
      { code: 'CUST-DEMO-07', name: 'Faisal Nadeem [DEMO]', company: 'Horizon Academy', mobile: '0345-1778807', addr: 'Saddar, Rawalpindi', type: 'Corporate', opening: 0 },
      { code: 'CUST-DEMO-08', name: 'Zainab Tariq [DEMO]', company: 'Olive Tree Bistro', mobile: '0304-2889908', addr: 'MM Alam Road, Lahore', type: 'Commercial', opening: 0 },
      { code: 'CUST-DEMO-09', name: 'Salman Javed [DEMO]', company: 'Nova Electronics', mobile: '0322-3990009', addr: 'Hall Road, Lahore', type: 'Commercial', opening: 0 },
      { code: 'CUST-DEMO-10', name: 'Maham Riaz [DEMO]', company: 'Bloom Floral Studio', mobile: '0331-4001110', addr: 'F-10, Islamabad', type: 'Walk-in', opening: 0 },
      { code: 'CUST-DEMO-11', name: 'Adnan Qaiser [DEMO]', company: 'Summit Real Estate', mobile: '0305-5112211', addr: 'Bahria Town, Rawalpindi', type: 'Corporate', opening: 0 },
      { code: 'CUST-DEMO-12', name: 'Rabia Iqbal [DEMO]', company: 'Pulse Fitness Club', mobile: '0313-6223312', addr: 'Johar Town, Lahore', type: 'Commercial', opening: 0 },
      { code: 'CUST-DEMO-13', name: 'Junaid Anwar [DEMO]', company: 'Metro Auto Parts', mobile: '0344-7334413', addr: 'Korangi Industrial, Karachi', type: 'Commercial', opening: 0 },
      { code: 'CUST-DEMO-14', name: 'Nadia Hassan [DEMO]', company: 'Pearl Dental Clinic', mobile: '0306-8445514', addr: 'G-9, Islamabad', type: 'Commercial', opening: 0 },
      { code: 'CUST-DEMO-15', name: 'Omair Zubair [DEMO]', company: 'Spark Events & PR', mobile: '0323-9556615', addr: 'Zamzama, Karachi', type: 'Agency', opening: 0 },
    ];
    const customerIds: number[] = [];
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
        'DEMO customer record for testing only',
        isoDateDaysAgo(160 - idx * 6)
      );
      const id = Number(info.lastInsertRowid);
      customerIds.push(id);
      track('customers', id);
    });

    // ---------------- 4. SUPPLIERS (8) ----------------
    const supplierDefs = [
      { code: 'SUP-DEMO-01', name: 'Aslam Pervez [DEMO]', company: 'Pak Paper Mills Supply', phone: '0300-1122001', cat: 'Paper & Board', addr: 'Urdu Bazar, Lahore', opening: 15000 },
      { code: 'SUP-DEMO-02', name: 'Shoaib Malik [DEMO]', company: 'ColorJet Inks Co.', phone: '0321-2233002', cat: 'Inks & Chemicals', addr: 'Brandreth Road, Lahore', opening: 0 },
      { code: 'SUP-DEMO-03', name: 'Rizwan Gill [DEMO]', company: 'CTP Plate Works', phone: '0333-3344003', cat: 'Pre-Press & Plates', addr: 'Royal Park, Lahore', opening: 0 },
      { code: 'SUP-DEMO-04', name: 'Farhan Butt [DEMO]', company: 'Prime Lamination Films', phone: '0301-4455004', cat: 'Finishing Supplies', addr: 'Shah Alam, Lahore', opening: 6000 },
      { code: 'SUP-DEMO-05', name: 'Tahir Hussain [DEMO]', company: 'National Kraft Board', phone: '0312-5566005', cat: 'Paper & Board', addr: 'SITE Area, Karachi', opening: 0 },
      { code: 'SUP-DEMO-06', name: 'Kashif Mehmood [DEMO]', company: 'Eagle Die & Moulds', phone: '0345-6677006', cat: 'Finishing Supplies', addr: 'Kot Lakhpat, Lahore', opening: 0 },
      { code: 'SUP-DEMO-07', name: 'Arif Saeed [DEMO]', company: 'Glaze UV Varnish Traders', phone: '0302-7788007', cat: 'Inks & Chemicals', addr: 'Paper Market, Karachi', opening: 0 },
      { code: 'SUP-DEMO-08', name: 'Zahid Latif [DEMO]', company: 'QuickBox Packaging Stock', phone: '0322-8899008', cat: 'Packaging Materials', addr: 'I-9 Industrial, Islamabad', opening: 0 },
    ];
    const supplierIds: number[] = [];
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
        'DEMO supplier record for testing only'
      );
      const id = Number(info.lastInsertRowid);
      supplierIds.push(id);
      track('suppliers', id);
    }

    // ---------------- 5. EMPLOYEES (10) & SALARIES (14) ----------------
    const empDefs = [
      { code: 'EMP-DEMO-01', name: 'Imran Qureshi [DEMO]', desig: 'Offset Press Operator', dept: 'Production', phone: '0300-7001001', salary: 75000, joined: 650 },
      { code: 'EMP-DEMO-02', name: 'Bilal Ahmed [DEMO]', desig: 'Digital Press Operator', dept: 'Production', phone: '0301-7001002', salary: 55000, joined: 520 },
      { code: 'EMP-DEMO-03', name: 'Sajid Hussain [DEMO]', desig: 'Senior Graphic Designer', dept: 'Pre-Press', phone: '0321-7001003', salary: 85000, joined: 700 },
      { code: 'EMP-DEMO-04', name: 'Naveed Akhtar [DEMO]', desig: 'Cutting Machine Operator', dept: 'Finishing', phone: '0333-7001004', salary: 42000, joined: 410 },
      { code: 'EMP-DEMO-05', name: 'Waqas Raza [DEMO]', desig: 'Lamination Operator', dept: 'Finishing', phone: '0302-7001005', salary: 38000, joined: 340 },
      { code: 'EMP-DEMO-06', name: 'Kamran Siddiqui [DEMO]', desig: 'Die-Cutting Specialist', dept: 'Finishing', phone: '0312-7001006', salary: 48000, joined: 480 },
      { code: 'EMP-DEMO-07', name: 'Amina Noor [DEMO]', desig: 'Accounts Officer', dept: 'Finance', phone: '0345-7001007', salary: 65000, joined: 300 },
      { code: 'EMP-DEMO-08', name: 'Hamad Ali [DEMO]', desig: 'Sales Executive', dept: 'Sales', phone: '0304-7001008', salary: 60000, joined: 260 },
      { code: 'EMP-DEMO-09', name: 'Rashid Khan [DEMO]', desig: 'Quality Inspector', dept: 'Quality Control', phone: '0322-7001009', salary: 50000, joined: 290 },
      { code: 'EMP-DEMO-10', name: 'Irfan Butt [DEMO]', desig: 'Dispatch & Delivery Rider', dept: 'Logistics', phone: '0331-7001010', salary: 32000, joined: 180 },
    ];
    const employeeIds: number[] = [];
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
        'Lahore (DEMO)',
        e.salary,
        'DEMO employee record',
        isoDateDaysAgo(e.joined)
      );
      const id = Number(info.lastInsertRowid);
      employeeIds.push(id);
      track('employees', id);
    }

    const salarySpecs = [
      { empIdx: 0, daysAgo: 35, bonus: 5000, adv: 10000, ded: 0, paid: 70000, method: 'Bank Transfer' },
      { empIdx: 1, daysAgo: 35, bonus: 2000, adv: 0, ded: 1000, paid: 56000, method: 'Bank Transfer' },
      { empIdx: 2, daysAgo: 34, bonus: 0, adv: 15000, ded: 0, paid: 70000, method: 'Bank Transfer' },
      { empIdx: 3, daysAgo: 33, bonus: 1500, adv: 5000, ded: 0, paid: 38500, method: 'Cash' },
      { empIdx: 4, daysAgo: 32, bonus: 0, adv: 0, ded: 0, paid: 38000, method: 'Cash' },
      { empIdx: 5, daysAgo: 31, bonus: 3000, adv: 0, ded: 500, paid: 50500, method: 'Bank Transfer' },
      { empIdx: 6, daysAgo: 5, bonus: 0, adv: 0, ded: 0, paid: 65000, method: 'Bank Transfer' },
      { empIdx: 7, daysAgo: 4, bonus: 8000, adv: 0, ded: 0, paid: 40000, method: 'Bank Transfer' }, // Partially Paid
      { empIdx: 8, daysAgo: 3, bonus: 0, adv: 10000, ded: 0, paid: 20000, method: 'JazzCash' }, // Partially Paid
      { empIdx: 9, daysAgo: 2, bonus: 1000, adv: 0, ded: 0, paid: 0, method: 'Cash' }, // Pending
      { empIdx: 0, daysAgo: 2, bonus: 0, adv: 5000, ded: 0, paid: 0, method: 'Bank Transfer' }, // Pending
      { empIdx: 1, daysAgo: 2, bonus: 0, adv: 0, ded: 0, paid: 30000, method: 'Easypaisa' }, // Partially Paid
      { empIdx: 2, daysAgo: 1, bonus: 5000, adv: 0, ded: 0, paid: 0, method: 'Bank Transfer' }, // Pending
      { empIdx: 3, daysAgo: 1, bonus: 0, adv: 0, ded: 0, paid: 42000, method: 'Cash' },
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
        paidAmount: s.paid,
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
        '[DEMO] Sample salary record'
      );
      track('salary_payments', Number(info.lastInsertRowid));
    }

    // ---------------- 6. EXPENSES (15) ----------------
    const expenseDefs = [
      { no: 'EXP-DEMO-001', cat: 'Utilities', title: 'Three-Phase Electricity Bill [DEMO]', vendor: 'LESCO', amt: 48500, method: 'Bank Transfer', days: 118 },
      { no: 'EXP-DEMO-002', cat: 'Rent', title: 'Press Floor Monthly Lease [DEMO]', vendor: 'Gulberg Properties', amt: 95000, method: 'Cheque', days: 110 },
      { no: 'EXP-DEMO-003', cat: 'Maintenance', title: 'Heidelberg Blanket Replacement [DEMO]', vendor: 'PressCare Tech', amt: 22400, method: 'Cash', days: 98 },
      { no: 'EXP-DEMO-004', cat: 'Raw Materials', title: 'Urgent Art Card Reams [DEMO]', vendor: 'Local Paper Mart', amt: 18600, method: 'Cash', days: 85 },
      { no: 'EXP-DEMO-005', cat: 'Utilities', title: 'Diesel Generator Fuel [DEMO]', vendor: 'PSO Station', amt: 14500, method: 'Cash', days: 74 },
      { no: 'EXP-DEMO-006', cat: 'Office', title: 'Internet & Telephone Fiber [DEMO]', vendor: 'Nayatel', amt: 8500, method: 'Online', days: 65 },
      { no: 'EXP-DEMO-007', cat: 'Transport', title: 'Client Delivery Fuel & Toll [DEMO]', vendor: 'Logistics Expense', amt: 6800, method: 'JazzCash', days: 52 },
      { no: 'EXP-DEMO-008', cat: 'Maintenance', title: 'Guillotine Blade Sharpening [DEMO]', vendor: 'SharpEdge Tools', amt: 7200, method: 'Cash', days: 44 },
      { no: 'EXP-DEMO-009', cat: 'Utilities', title: 'Electricity Bill [DEMO]', vendor: 'LESCO', amt: 51200, method: 'Bank Transfer', days: 34 },
      { no: 'EXP-DEMO-010', cat: 'Rent', title: 'Press Floor Monthly Lease [DEMO]', vendor: 'Gulberg Properties', amt: 95000, method: 'Bank Transfer', days: 29 },
      { no: 'EXP-DEMO-011', cat: 'Office', title: 'Staff Tea & Hospitality [DEMO]', vendor: 'Cash Petty Box', amt: 5400, method: 'Cash', days: 21 },
      { no: 'EXP-DEMO-012', cat: 'Raw Materials', title: 'Binding Glue & Stitching Wire [DEMO]', vendor: 'Royal Park Traders', amt: 11200, method: 'Easypaisa', days: 14 },
      { no: 'EXP-DEMO-013', cat: 'Transport', title: 'Carton Dispatch Van Rental [DEMO]', vendor: 'City Cargo', amt: 9600, method: 'Cash', days: 8 },
      { no: 'EXP-DEMO-014', cat: 'Maintenance', title: 'Roller Wash Chemical & Rags [DEMO]', vendor: 'ColorJet Inks', amt: 6300, method: 'Cash', days: 3 },
      { no: 'EXP-DEMO-015', cat: 'Utilities', title: 'Backup Generator Service [DEMO]', vendor: 'PowerFix', amt: 13800, method: 'Bank Transfer', days: 1 },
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
        '[DEMO] Sample operating expense'
      );
      track('expenses', Number(info.lastInsertRowid));
    }

    // ---------------- 7. PURCHASES (10) & SUPPLIER PAYMENTS ----------------
    const purchaseDefs = [
      { no: 'PO-DEMO-001', supIdx: 0, item: 'Art Card 300 GSM (23x36) [DEMO]', qty: 20, cost: 6800, paidFrac: 1, days: 120, method: 'Bank Transfer' },
      { no: 'PO-DEMO-002', supIdx: 1, item: 'CMYK Offset Ink Set (4kg tins) [DEMO]', qty: 12, cost: 3200, paidFrac: 1, days: 102, method: 'Cheque' },
      { no: 'PO-DEMO-003', supIdx: 2, item: 'Thermal CTP Plates 745x605 [DEMO]', qty: 50, cost: 950, paidFrac: 0.6, days: 84, method: 'Bank Transfer' },
      { no: 'PO-DEMO-004', supIdx: 3, item: 'Matte Thermal Lamination Rolls [DEMO]', qty: 8, cost: 5400, paidFrac: 0.5, days: 68, method: 'Cash' },
      { no: 'PO-DEMO-005', supIdx: 4, item: 'Kraft Paper Board 250 GSM [DEMO]', qty: 15, cost: 7200, paidFrac: 0.4, days: 55, method: 'Bank Transfer' },
      { no: 'PO-DEMO-006', supIdx: 0, item: 'Offset Paper 100 GSM Reams [DEMO]', qty: 30, cost: 2800, paidFrac: 0, days: 40, method: 'Bank Transfer' },
      { no: 'PO-DEMO-007', supIdx: 5, item: 'Custom Die-Cutting Steel Rules [DEMO]', qty: 4, cost: 11500, paidFrac: 1, days: 28, method: 'JazzCash' },
      { no: 'PO-DEMO-008', supIdx: 6, item: 'Spot UV Coating Varnish (20L) [DEMO]', qty: 3, cost: 14000, paidFrac: 0.5, days: 18, method: 'Bank Transfer' },
      { no: 'PO-DEMO-009', supIdx: 7, item: 'Corrugated Outer Shipping Cartons [DEMO]', qty: 200, cost: 185, paidFrac: 0, days: 9, method: 'Cash' },
      { no: 'PO-DEMO-010', supIdx: 1, item: 'Pantone Spot Inks & Fountain Sol. [DEMO]', qty: 6, cost: 4600, paidFrac: 0.5, days: 2, method: 'Easypaisa' },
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
      const status = paid >= total - 0.01 ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Pending';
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
        '[DEMO] Sample purchase order'
      );
      const poId = Number(info.lastInsertRowid);
      track('purchases', poId);

      if (paid > 0) {
        const payNo = `SPY-DEMO-${String(spyCounter++).padStart(3, '0')}`;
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
        track('supplier_payments', Number(spInfo.lastInsertRowid));
      }
    }

    // ---------------- 8. JOB ORDERS (25), MACHINE SLIPS (8), INVOICES (25), PAYMENTS ----------------
    interface DemoLine {
      pIdx: number;
      qty: number;
      rate?: number;
      note?: string;
    }
    const joSpecs: Array<{
      cIdx: number;
      mIdx: number;
      status: string;
      priority: string;
      daysAgo: number;
      dueOffset: number;
      discount: number;
      advance: number;
      lines: DemoLine[];
      slip?: boolean;
    }> = [
      // 1..20 will also be invoiced (mix of Paid, Partially Paid, Unpaid)
      { cIdx: 0, mIdx: 0, status: 'Delivered', priority: 'Normal', daysAgo: 135, dueOffset: 7, discount: 1000, advance: 10000, lines: [{ pIdx: 0, qty: 2000, rate: 4.5 }, { pIdx: 1, qty: 1000, rate: 12 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 1, mIdx: 0, status: 'Delivered', priority: 'Urgent', daysAgo: 122, dueOffset: 5, discount: 0, advance: 15000, lines: [{ pIdx: 3, qty: 1000, rate: 30 }, { pIdx: 4, qty: 2000, rate: 7.5 }] },
      { cIdx: 2, mIdx: 4, status: 'Delivered', priority: 'Normal', daysAgo: 112, dueOffset: 8, discount: 500, advance: 8000, lines: [{ pIdx: 7, qty: 500, rate: 48 }, { pIdx: 6, qty: 200, rate: 65 }] },
      { cIdx: 3, mIdx: 1, status: 'Delivered', priority: 'High', daysAgo: 99, dueOffset: 6, discount: 0, advance: 5000, lines: [{ pIdx: 5, qty: 3000, rate: 6 }] },
      { cIdx: 4, mIdx: 4, status: 'Completed', priority: 'Normal', daysAgo: 88, dueOffset: 7, discount: 1500, advance: 12000, lines: [{ pIdx: 7, qty: 1000, rate: 45 }] },
      { cIdx: 5, mIdx: 0, status: 'Delivered', priority: 'Normal', daysAgo: 78, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 5, qty: 4000, rate: 6.5 }, { pIdx: 6, qty: 150, rate: 60 }] },
      { cIdx: 6, mIdx: 0, status: 'Delivered', priority: 'High', daysAgo: 69, dueOffset: 10, discount: 2000, advance: 20000, lines: [{ pIdx: 8, qty: 300, rate: 140 }, { pIdx: 3, qty: 500, rate: 32 }] },
      { cIdx: 7, mIdx: 1, status: 'Completed', priority: 'Normal', daysAgo: 60, dueOffset: 5, discount: 0, advance: 5000, lines: [{ pIdx: 9, qty: 200, rate: 85 }], slip: true },
      { cIdx: 8, mIdx: 0, status: 'Ready for Delivery', priority: 'Normal', daysAgo: 51, dueOffset: 7, discount: 500, advance: 10000, lines: [{ pIdx: 0, qty: 3000, rate: 4.5 }, { pIdx: 4, qty: 1500, rate: 8 }], slip: true },
      { cIdx: 9, mIdx: 1, status: 'Completed', priority: 'Normal', daysAgo: 43, dueOffset: 4, discount: 0, advance: 3000, lines: [{ pIdx: 5, qty: 1500, rate: 6.5 }, { pIdx: 6, qty: 100, rate: 65 }] },
      { cIdx: 10, mIdx: 0, status: 'In Production', priority: 'Urgent', daysAgo: 35, dueOffset: 9, discount: 1000, advance: 15000, lines: [{ pIdx: 3, qty: 800, rate: 34 }, { pIdx: 1, qty: 1000, rate: 12 }], slip: true },
      { cIdx: 11, mIdx: 1, status: 'In Production', priority: 'Normal', daysAgo: 28, dueOffset: 6, discount: 0, advance: 4000, lines: [{ pIdx: 4, qty: 2500, rate: 7.5 }], slip: true },
      { cIdx: 12, mIdx: 4, status: 'Assigned', priority: 'Normal', daysAgo: 22, dueOffset: 10, discount: 0, advance: 10000, lines: [{ pIdx: 7, qty: 600, rate: 50 }], slip: true },
      { cIdx: 13, mIdx: 1, status: 'Assigned', priority: 'Normal', daysAgo: 17, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 0, qty: 1000, rate: 5 }, { pIdx: 2, qty: 500, rate: 19 }], slip: true },
      { cIdx: 14, mIdx: 0, status: 'In Production', priority: 'High', daysAgo: 13, dueOffset: 8, discount: 800, advance: 12000, lines: [{ pIdx: 4, qty: 3000, rate: 8 }, { pIdx: 5, qty: 1000, rate: 6.5 }], slip: true },
      { cIdx: 0, mIdx: 3, status: 'Ready for Delivery', priority: 'Normal', daysAgo: 10, dueOffset: 5, discount: 0, advance: 0, lines: [{ pIdx: 1, qty: 1500, rate: 12 }] },
      { cIdx: 1, mIdx: 0, status: 'In Production', priority: 'High', daysAgo: 8, dueOffset: 7, discount: 500, advance: 8000, lines: [{ pIdx: 8, qty: 150, rate: 150 }] },
      { cIdx: 2, mIdx: 4, status: 'On Hold', priority: 'Normal', daysAgo: 6, dueOffset: 12, discount: 0, advance: 0, lines: [{ pIdx: 6, qty: 400, rate: 62 }] },
      { cIdx: 3, mIdx: 1, status: 'Assigned', priority: 'Normal', daysAgo: 4, dueOffset: 6, discount: 0, advance: 5000, lines: [{ pIdx: 0, qty: 2000, rate: 4.5 }, { pIdx: 3, qty: 300, rate: 35 }], slip: true },
      { cIdx: 4, mIdx: 2, status: 'Pending', priority: 'Normal', daysAgo: 2, dueOffset: 9, discount: 0, advance: 0, lines: [{ pIdx: 7, qty: 350, rate: 52 }] },
      // 21..25 remain UNINVOICED so "Create Invoice from Job Order" can be tested!
      { cIdx: 5, mIdx: 1, status: 'Pending', priority: 'Normal', daysAgo: 5, dueOffset: 7, discount: 0, advance: 3000, lines: [{ pIdx: 5, qty: 2000, rate: 6.5 }] },
      { cIdx: 6, mIdx: 0, status: 'Assigned', priority: 'High', daysAgo: 3, dueOffset: 10, discount: 500, advance: 10000, lines: [{ pIdx: 3, qty: 500, rate: 32 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 7, mIdx: 1, status: 'In Production', priority: 'Normal', daysAgo: 2, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 9, qty: 120, rate: 90 }] },
      { cIdx: 8, mIdx: 3, status: 'Pending', priority: 'Normal', daysAgo: 1, dueOffset: 8, discount: 0, advance: 2500, lines: [{ pIdx: 0, qty: 1500, rate: 4.5 }] },
      { cIdx: 9, mIdx: 4, status: 'Pending', priority: 'Low', daysAgo: 0, dueOffset: 10, discount: 0, advance: 0, lines: [{ pIdx: 6, qty: 250, rate: 64 }] },
    ];

    const methods = ['Bank Transfer', 'Cash', 'JazzCash', 'Easypaisa', 'Cheque', 'Online'];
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

    const jobOrderRecords: Array<{
      id: number;
      orderNumber: string;
      customerId: number;
      subtotal: number;
      discount: number;
      total: number;
      advance: number;
      orderDate: string;
      dueDate: string;
      lines: Array<{ productId: number; name: string; desc: string; qty: number; unit: string; rate: number; lineTotal: number }>;
    }> = [];
    let slipCounter = 1;
    let recCounter = 1;

    joSpecs.forEach((spec, idx) => {
      const orderNo = `JO-DEMO-${String(idx + 1).padStart(3, '0')}`;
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
          desc: [prod.paper, prod.gsm, prod.size, prod.finish].filter(Boolean).join(' · '),
        };
      });

      const subtotal = Math.round(builtLines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
      const discount = Math.min(spec.discount, subtotal);
      const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
      const advance = Math.min(spec.advance, total);
      const remaining = Math.max(0, Math.round((total - advance) * 100) / 100);
      const first = builtLines[0];
      const summaryProduct =
        builtLines.length > 1 ? `${first.name} (+${builtLines.length - 1} more)` : first.name;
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
        `[DEMO] Sample printing job order (${spec.lines.length} item${spec.lines.length > 1 ? 's' : ''})`
      );
      const joId = Number(joInfo.lastInsertRowid);
      track('job_orders', joId);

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
          'DEMO press check: verify colour proof before bulk run',
          l.rate,
          l.lineTotal
        );
        track('job_order_items', Number(itemInfo.lastInsertRowid));
      }

      const histInfo = insHist.run(joId, spec.status, machineId, machine.name, actorUsername, `[DEMO] Initial status: ${spec.status}`);
      track('production_history', Number(histInfo.lastInsertRowid));

      if (spec.slip) {
        const slipNo = `MS-DEMO-${String(slipCounter++).padStart(3, '0')}`;
        const slipInfo = insSlip.run(
          slipNo,
          joId,
          machineId,
          machine.name,
          machine.op,
          orderDate,
          `[DEMO] Shop floor copy for ${orderNo} — verify GSM & trimming`,
          slipCounter === 3 ? 1 : 0,
          actorUsername
        );
        track('machine_slips', Number(slipInfo.lastInsertRowid));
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
          lineTotal: l.lineTotal,
        })),
      });
    });

    // Helper to record a payment and track it
    const addPayment = (opts: {
      customerId: number;
      invoiceId: number | null;
      jobOrderId: number | null;
      type: 'Advance' | 'Payment';
      date: string;
      amount: number;
      method: string;
      notes: string;
    }) => {
      const recNo = `REC-DEMO-${String(recCounter++).padStart(3, '0')}`;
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
      track('payments', Number(info.lastInsertRowid));
    };

    // Invoice payment plan for the 20 JO-linked invoices:
    // 0..7 -> Paid (8 paid total including direct?) Let's check exact split across all 25:
    // Paid: indices 0,1,2,3,4,5,6 + direct 20 => 8 Paid
    // Partially Paid: indices 7,8,9,10,11,12,13,14 + direct 21 => 9 Partially Paid
    // Unpaid: indices 15,16,17,18,19 + direct 22,23,24 => 8 Unpaid
    const paidJoIndices = new Set([0, 1, 2, 3, 4, 5, 6]);
    const partialJoIndices = new Set([7, 8, 9, 10, 11, 12, 13, 14]);

    for (let i = 0; i < 20; i++) {
      const jo = jobOrderRecords[i];
      const invNo = `INV-DEMO-${String(i + 1).padStart(3, '0')}`;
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
      track('invoices', invId);

      for (const l of jo.lines) {
        const itInfo = insInvItem.run(invId, l.productId, l.name, l.desc, l.qty, l.unit, l.rate, l.lineTotal);
        track('invoice_items', Number(itInfo.lastInsertRowid));
      }

      // Sync tax into job order total_amount if tax was applied so balances align 100%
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
            type: 'Advance',
            date: jo.orderDate,
            amount: jo.advance,
            method: methods[i % methods.length],
            notes: `[DEMO] Advance received for ${jo.orderNumber} / ${invNo}`,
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
            type: 'Payment',
            date: isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 4)),
            amount: remainder,
            method: methods[(i + 1) % methods.length],
            notes: `[DEMO] Final settlement for ${invNo}`,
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
            type: 'Advance',
            date: jo.orderDate,
            amount: targetAdvance,
            method: methods[i % methods.length],
            notes: `[DEMO] Advance payment for ${jo.orderNumber} / ${invNo}`,
          });
          totalPaid += targetAdvance;
          actualAdvance = targetAdvance;
        } else {
          const partial = Math.round(total * 0.45);
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: 'Payment',
            date: isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 2)),
            amount: partial,
            method: methods[(i + 2) % methods.length],
            notes: `[DEMO] Partial payment for ${invNo}`,
          });
          totalPaid += partial;
        }
      } else {
        // Unpaid invoice: keep zero payments so Edit & Delete can be tested freely
        actualAdvance = 0;
      }

      totalPaid = Math.round(totalPaid * 100) / 100;
      const status = deriveInvoiceStatus(total, totalPaid);
      const joRem = Math.max(0, Math.round((total - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?`).run(totalPaid, status, invId);
      tx.prepare(`UPDATE job_orders SET advance_received = ?, remaining_balance = ? WHERE id = ?`).run(actualAdvance, joRem, jo.id);
    }

    // Add advance payments for uninvoiced job orders 20..24
    for (let i = 20; i < jobOrderRecords.length; i++) {
      const jo = jobOrderRecords[i];
      if (jo.advance > 0) {
        addPayment({
          customerId: jo.customerId,
          invoiceId: null,
          jobOrderId: jo.id,
          type: 'Advance',
          date: jo.orderDate,
          amount: jo.advance,
          method: methods[i % methods.length],
          notes: `[DEMO] Advance on uninvoiced job ${jo.orderNumber}`,
        });
      }
    }

    // 5 Direct Invoices (INV-DEMO-021..025) with no linked Job Order
    const directSpecs: Array<{
      cIdx: number;
      daysAgo: number;
      discount: number;
      tax: number;
      payMode: 'paid' | 'partial' | 'unpaid';
      lines: DemoLine[];
    }> = [
      { cIdx: 10, daysAgo: 45, discount: 0, tax: 0, payMode: 'paid', lines: [{ pIdx: 0, qty: 1000, rate: 5 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 11, daysAgo: 20, discount: 500, tax: 0, payMode: 'partial', lines: [{ pIdx: 4, qty: 2000, rate: 8 }, { pIdx: 5, qty: 1000, rate: 7 }] },
      { cIdx: 12, daysAgo: 12, discount: 0, tax: 1000, payMode: 'unpaid', lines: [{ pIdx: 7, qty: 400, rate: 50 }] },
      { cIdx: 13, daysAgo: 7, discount: 0, tax: 0, payMode: 'unpaid', lines: [{ pIdx: 1, qty: 500, rate: 13 }, { pIdx: 0, qty: 500, rate: 5 }] },
      { cIdx: 14, daysAgo: 1, discount: 250, tax: 0, payMode: 'unpaid', lines: [{ pIdx: 3, qty: 400, rate: 33 }] },
    ];

    directSpecs.forEach((ds, j) => {
      const num = 21 + j;
      const invNo = `INV-DEMO-${String(num).padStart(3, '0')}`;
      const customerId = customerIds[ds.cIdx];
      const invDate = isoDateDaysAgo(ds.daysAgo);
      const dueDate = isoDateDaysAgo(Math.max(-20, ds.daysAgo - 14));

      const built = ds.lines.map((ln) => {
        const prod = productDefs[ln.pIdx];
        const rate = ln.rate ?? prod.rate;
        return {
          productId: productIds[ln.pIdx],
          name: prod.name,
          desc: [prod.paper, prod.gsm, prod.finish].filter(Boolean).join(' · '),
          qty: ln.qty,
          unit: prod.unit,
          rate,
          lineTotal: calculateJobOrderTotal(ln.qty, rate),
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
        '[DEMO] Direct sample invoice (no linked Job Order)'
      );
      const invId = Number(invInfo.lastInsertRowid);
      track('invoices', invId);

      for (const l of built) {
        const itInfo = insInvItem.run(invId, l.productId, l.name, l.desc, l.qty, l.unit, l.rate, l.lineTotal);
        track('invoice_items', Number(itInfo.lastInsertRowid));
      }

      let paid = 0;
      if (ds.payMode === 'paid') {
        paid = total;
        addPayment({
          customerId,
          invoiceId: invId,
          jobOrderId: null,
          type: 'Payment',
          date: isoDateDaysAgo(Math.max(0, ds.daysAgo - 3)),
          amount: paid,
          method: methods[j % methods.length],
          notes: `[DEMO] Full payment for direct invoice ${invNo}`,
        });
      } else if (ds.payMode === 'partial') {
        paid = Math.round(total * 0.4);
        addPayment({
          customerId,
          invoiceId: invId,
          jobOrderId: null,
          type: 'Payment',
          date: isoDateDaysAgo(Math.max(0, ds.daysAgo - 2)),
          amount: paid,
          method: 'JazzCash',
          notes: `[DEMO] Partial payment for direct invoice ${invNo}`,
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
      'Loaded complete [DEMO] dataset (15 customers, 25 jobs, 25 invoices, 15 expenses, 10 purchases, 8 suppliers, 10 employees, 14 salaries, 5 machines, 10 products)'
    );
  });

  return {
    already_loaded: false,
    batch_id: batchId,
    status: getDemoDataStatus(db),
  };
}

/**
 * Safely deletes ONLY rows tracked in `demo_records`, leaving all real business
 * data untouched. Skips any demo parent row if a real record later linked to it.
 */
export function removeDemoData(actorUsername = 'system'): DemoRemoveResult {
  const db = getDb();
  ensureDemoTrackingTable(db);

  const removedCounts: Record<string, number> = {};
  const skippedTables: Record<string, number> = {};
  let removedTotal = 0;
  let skippedCount = 0;

  withTransaction((tx) => {
    for (const tbl of DEMO_TRACKED_TABLES) {
      if (!tableExists(tx, tbl)) continue;
      const rows = tx
        .prepare(`SELECT row_id FROM demo_records WHERE table_name = ?`)
        .all(tbl) as Array<{ row_id: number }>;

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
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('FOREIGN KEY')) {
            // A real record now references this demo parent — preserve it safely!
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
      `Removed ${removedTotal} demo record(s)${skippedCount > 0 ? `, safely skipped ${skippedCount} record(s) linked to real data` : ''}`
    );
  });

  return {
    removed_total: removedTotal,
    removed_counts: removedCounts,
    skipped_count: skippedCount,
    skipped_tables: skippedTables,
    status: getDemoDataStatus(db),
  };
}
