import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  BACKUP_DIR,
  DB_PATH,
  allocateDocumentNumber,
  createDatabaseBackup,
  getDb,
  getDbFileSize,
  restoreDatabaseFromBackup,
  syncDocumentSequences,
  verifyBackupFile,
  verifyLiveDatabaseIntegrity,
  withTransaction,
  writeAuditLog,
} from './db';
import { getDemoDataStatus, removeDemoData, seedDemoData } from './demoData';
import {
  createSession,
  hashPassword,
  loadUserWithPermissions,
  requireAnyPermission,
  requireAuth,
  requirePermission,
  revokeSession,
  revokeUserSessions,
  verifyPassword,
} from './auth';
import {
  assignMachineSchema,
  createUserSchema,
  customerSchema,
  customProductionFieldSchema,
  employeeSchema,
  expenseCategorySchema,
  expenseSchema,
  invoiceSchema,
  invoiceStatusSchema,
  jobOrderSchema,
  PREDEFINED_PRODUCTION_FIELD_NAMES,
  jobOrderStatusSchema,
  ledgerAdjustmentSchema,
  loginSchema,
  masterDataItemSchema,
  paymentMethodSchema,
  paymentSchema,
  productPropagateUpdateSchema,
  purchaseSchema,
  purchaseUpdateSchema,
  salaryPaymentSchema,
  settingsSchema,
  setupAdminSchema,
  supplierPaymentSchema,
  supplierSchema,
  updateUserSchema,
} from './validation';
import {
  buildCustomerLedger,
  buildSupplierLedger,
  calculateJobOrderTotal,
  calculateOrderFinancials,
  calculatePendingBalance,
  calculateProfit,
  calculateSalaryTotals,
  canSafelyDeleteCustomer,
  deriveInvoiceStatus,
  generateDocumentCode,
} from '../src/lib/erpMath';

const APP_VERSION = '3.0.0';

function getLanUrls(port: number): string[] {
  const nets = os.networkInterfaces();
  const urls: string[] = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

function canViewFinancials(user?: Express.Request['authUser']): boolean {
  if (!user) return false;
  if (user.role_name === 'Administrator') return true;
  return (
    user.permissions.includes('invoices.manage') ||
    user.permissions.includes('payments.manage') ||
    user.permissions.includes('reports.view') ||
    user.permissions.includes('expenses.manage')
  );
}

function maskJobOrderFinancials<T extends Record<string, unknown>>(order: T): T {
  return {
    ...order,
    unit_price: 0,
    subtotal: 0,
    discount_amount: 0,
    total_amount: 0,
    advance_received: 0,
    total_paid: 0,
    remaining_balance: 0,
    financials_restricted: true,
  };
}

function getSettingsMap(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[String(r.setting_key)] = String(r.setting_value);
  }
  return map;
}

type SequenceTable =
  | 'customers'
  | 'job_orders'
  | 'invoices'
  | 'payments'
  | 'expenses'
  | 'purchases'
  | 'suppliers'
  | 'employees'
  | 'machine_slips'
  | 'ledger_adjustments'
  | 'supplier_payments';

const SEQ_KEY_BY_TABLE: Record<SequenceTable, string> = {
  customers: 'customer',
  job_orders: 'job_order',
  invoices: 'invoice',
  payments: 'payment',
  expenses: 'expense',
  purchases: 'purchase',
  suppliers: 'supplier',
  employees: 'employee',
  machine_slips: 'machine_slip',
  ledger_adjustments: 'adjustment',
  supplier_payments: 'supplier_payment',
};

function nextSequenceForTable(
  table: SequenceTable,
  column: string,
  prefix: string,
  _pad = 4,
  dbOverride?: ReturnType<typeof getDb>
): string {
  const seqKey = SEQ_KEY_BY_TABLE[table] || table;
  return allocateDocumentNumber(seqKey, table, column, prefix, dbOverride);
}

function handleZodError(res: Response, error: z.ZodError): void {
  const first = error.issues[0];
  res.status(400).json({
    error: first?.message || 'Invalid request data',
    issues: error.issues,
  });
}

function parseId(raw: string | string[] | undefined): number | null {
  const str = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(str);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function getMonthLabel(ym: string): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [, m] = ym.split('-');
  const idx = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${months[idx]} ${ym.slice(2, 4)}`;
}

/**
 * Strictly projects production-only fields for a machine slip (ZERO financial fields).
 */
function buildProductionSlipPayload(db: ReturnType<typeof getDb>, slipId: number) {
  const slip = db
    .prepare(
      `SELECT ms.id, ms.slip_number, ms.job_order_id, ms.machine_id, ms.machine_name,
              ms.operator_name, ms.slip_date, ms.production_notes, ms.reprint_count,
              ms.created_by, ms.created_at,
              jo.order_number, jo.due_date AS delivery_date,
              c.name AS customer_name, c.company_name AS customer_company
       FROM machine_slips ms
       JOIN job_orders jo ON jo.id = ms.job_order_id
       JOIN customers c ON c.id = jo.customer_id
       WHERE ms.id = ?`
    )
    .get(slipId);

  if (!slip) return null;

  const rawItems = db
    .prepare(
      `SELECT product_name, quantity, unit, custom_width, custom_height, paper_type, gsm,
              paper_size, printing_colours, printing_sides, finishing, special_instructions
       FROM job_order_items
       WHERE job_order_id = ?
       ORDER BY id ASC`
    )
    .all(Number(slip.job_order_id));

  const items = rawItems.map((it) => {
    const w = String(it.custom_width || '').trim();
    const h = String(it.custom_height || '').trim();
    const productSize = w && h ? `${w} × ${h}` : w || h || String(it.paper_size || 'Standard');
    return {
      product_name: String(it.product_name),
      quantity: Number(it.quantity),
      unit: String(it.unit || 'pcs'),
      product_size: productSize,
      paper_type: String(it.paper_type || ''),
      gsm: String(it.gsm || ''),
      paper_size: String(it.paper_size || ''),
      printing_colours: String(it.printing_colours || ''),
      printing_sides: String(it.printing_sides || ''),
      finishing: String(it.finishing || ''),
      special_instructions: String(it.special_instructions || ''),
    };
  });

  return {
    id: Number(slip.id),
    slip_number: String(slip.slip_number),
    job_order_id: Number(slip.job_order_id),
    order_number: String(slip.order_number),
    customer_name: String(slip.customer_name),
    customer_company: String(slip.customer_company || ''),
    machine_id: slip.machine_id ? Number(slip.machine_id) : null,
    machine_name: String(slip.machine_name || ''),
    operator_name: String(slip.operator_name || ''),
    slip_date: String(slip.slip_date),
    delivery_date: String(slip.delivery_date),
    production_notes: String(slip.production_notes || ''),
    reprint_count: Number(slip.reprint_count || 0),
    created_by: String(slip.created_by || 'system'),
    created_at: String(slip.created_at),
    items,
  };
}

/**
 * Single authoritative customer balance computation helper (used across Dashboard, Customers, Profile, Ledger).
 */
function getCustomerBalanceTotals(db: ReturnType<typeof getDb>, customerId?: number) {
  const whereCust = customerId ? `WHERE id = ?` : '';
  const whereFk = customerId ? `WHERE customer_id = ?` : '';
  const whereInv = customerId
    ? `WHERE customer_id = ? AND status NOT IN ('Cancelled', 'Void')`
    : `WHERE status NOT IN ('Cancelled', 'Void')`;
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
    pending: calculatePendingBalance(opening, invoiced, paid, debitAdj, creditAdj),
  };
}

/**
 * Returns the active (non-cancelled) invoice ID for a given job order, if one exists.
 */
function getActiveInvoiceIdForJobOrder(tx: ReturnType<typeof getDb>, jobOrderId: number): number | null {
  const row = tx
    .prepare(`SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`)
    .get(jobOrderId);
  return row ? Number(row.id) : null;
}

/**
 * Recomputes authoritative Invoice paid_amount/status and Job Order remaining_balance
 * strictly from the central `payments` table (single source of truth, zero duplication).
 */
function recomputeInvoiceAndJobOrder(
  tx: ReturnType<typeof getDb>,
  invoiceId: number | null | undefined,
  jobOrderId: number | null | undefined
): void {
  let effectiveJoId = jobOrderId ? Number(jobOrderId) : null;

  if (invoiceId) {
    const inv = tx
      .prepare(`SELECT id, job_order_id, total_amount, status FROM invoices WHERE id = ?`)
      .get(Number(invoiceId));
    if (inv) {
      if (!effectiveJoId && inv.job_order_id) {
        effectiveJoId = Number(inv.job_order_id);
      }
      const paidRow = effectiveJoId
        ? tx
            .prepare(
              `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
               WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
            )
            .get(Number(inv.id), effectiveJoId)
        : tx
            .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ?`)
            .get(Number(inv.id));
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const nextStatus =
        String(inv.status) === 'Cancelled'
          ? 'Cancelled'
          : deriveInvoiceStatus(Number(inv.total_amount ?? 0), totalPaid);
      tx.prepare(
        `UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(totalPaid, nextStatus, Number(inv.id));
    }
  }

  if (effectiveJoId) {
    const jo = tx.prepare(`SELECT id, total_amount FROM job_orders WHERE id = ?`).get(effectiveJoId);
    if (jo) {
      const paidRow = tx
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
           WHERE job_order_id = ?
              OR (invoice_id IS NOT NULL AND invoice_id IN (
                    SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'
                  ))`
        )
        .get(effectiveJoId, effectiveJoId);
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const remaining = Math.max(0, Math.round((Number(jo.total_amount ?? 0) - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE job_orders SET remaining_balance = ?, updated_at = datetime('now') WHERE id = ?`).run(
        remaining,
        effectiveJoId
      );
    }
  }
}

/**
 * Keeps exactly ONE central Advance payment row in `payments` synchronized with a Job Order's
 * `advance_received` field. Never duplicates records and never touches additional `Payment` rows.
 */
function syncJobOrderAdvancePayment(
  tx: ReturnType<typeof getDb>,
  opts: {
    jobOrderId: number;
    orderNumber: string;
    customerId: number;
    desiredAdvance: number;
    paymentDate: string;
    method?: string;
    invoiceId?: number | null;
    onlyIfNoPaymentsExist?: boolean;
  }
): void {
  const advance = Math.max(0, Math.round(opts.desiredAdvance * 100) / 100);
  if (opts.onlyIfNoPaymentsExist) {
    const existingCount = Number(
      tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE job_order_id = ?`).get(opts.jobOrderId)?.c ?? 0
    );
    if (existingCount > 0) return;
  }

  const existingAdv = tx
    .prepare(`SELECT id, invoice_id, amount, customer_id, payment_date FROM payments WHERE job_order_id = ? AND payment_type = 'Advance' ORDER BY id ASC LIMIT 1`)
    .get(opts.jobOrderId);
  const linkedInvId = opts.invoiceId !== undefined ? opts.invoiceId : getActiveInvoiceIdForJobOrder(tx, opts.jobOrderId);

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
      const receiptNumber = nextSequenceForTable('payments', 'receipt_number', settings.prefix_payment || 'REC', 4, tx);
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
        opts.method || 'Cash',
        `Advance payment for ${opts.orderNumber}`
      );
    }
  } else if (existingAdv) {
    tx.prepare(`DELETE FROM payments WHERE id = ?`).run(Number(existingAdv.id));
  }
}

/**
 * Links any unattached Job Order payments (e.g. Advance paid before invoicing) to the newly created invoice.
 */
function linkJobOrderPaymentsToInvoice(
  tx: ReturnType<typeof getDb>,
  jobOrderId: number,
  invoiceId: number
): void {
  tx.prepare(`UPDATE payments SET invoice_id = ? WHERE job_order_id = ? AND invoice_id IS NULL`).run(
    invoiceId,
    jobOrderId
  );
}

type MasterKey =
  | 'machine_categories'
  | 'machines'
  | 'product_categories'
  | 'products'
  | 'paper_types'
  | 'gsm_options'
  | 'paper_sizes'
  | 'printing_colours'
  | 'finishing_options';

const MASTER_KEYS = new Set<string>([
  'machine_categories',
  'machines',
  'product_categories',
  'products',
  'paper_types',
  'gsm_options',
  'paper_sizes',
  'printing_colours',
  'finishing_options',
]);

export function createApiRouter(): Router {
  const router = Router();

  // ---------------- HEALTH (public summary) ----------------
  router.get('/health', (_req: Request, res: Response) => {
    try {
      const db = getDb();
      db.prepare('SELECT 1 AS ok').get();
      res.json({
        ok: true,
        db_engine: 'SQLite 3 (WAL Mode)',
        db_connected: true,
        app_version: APP_VERSION,
        uptime_seconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(500).json({ ok: false, db_connected: false, error: 'Database unavailable' });
    }
  });

  // ---------------- AUTH ROUTES ----------------
  router.get('/auth/status', (_req: Request, res: Response) => {
    const db = getDb();
    const count = Number(db.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
    const settings = getSettingsMap();
    const envAdminConfigured = Boolean(process.env.ADMIN_PASSWORD?.trim());
    res.json({
      setupRequired: count === 0 && !envAdminConfigured,
      hasUsers: count > 0,
      companyName: settings.company_name || 'US PRINTINGS',
      tagline: settings.tagline || 'Customized Printing Solutions',
      currency: settings.currency || 'PKR',
    });
  });

  router.post('/auth/setup', (req: Request, res: Response) => {
    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }

    if (process.env.ADMIN_PASSWORD?.trim()) {
      res.status(403).json({
        error: 'An administrator account is already configured via environment secrets (ADMIN_USERNAME / ADMIN_PASSWORD). Please switch to Sign In.',
      });
      return;
    }

    try {
      const created = withTransaction((tx) => {
        const count = Number(tx.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
        if (count > 0) throw new Error('ALREADY_INITIALIZED');
        const roleRow = tx.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
        if (!roleRow) throw new Error('MISSING_ROLE');
        const { hash, salt } = hashPassword(parsed.data.password);
        const info = tx
          .prepare(
            `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active, last_login_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'))`
          )
          .run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, Number(roleRow.id));
        return Number(info.lastInsertRowid);
      });

      const token = createSession(created);
      const user = loadUserWithPermissions(created);
      writeAuditLog({ id: created, username: user?.username || parsed.data.username }, 'SETUP_ADMIN', 'User', created, 'Initial administrator account claimed.');
      res.status(201).json({ token, user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ALREADY_INITIALIZED') {
        res.status(403).json({ error: 'Administrator account has already been configured. Please sign in.' });
        return;
      }
      res.status(500).json({ error: 'Failed to initialize administrator account.' });
    }
  });

  const loginAttempts = new Map<string, { count: number; resetAt: number }>();
  const LOGIN_WINDOW_MS = 15 * 60 * 1000;
  const LOGIN_MAX_ATTEMPTS = 15;

  router.post('/auth/login', (req: Request, res: Response) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }

    const attemptKey = `${req.ip || 'local'}:${parsed.data.username.toLowerCase()}`;
    const nowMs = Date.now();
    const attempt = loginAttempts.get(attemptKey);
    if (attempt && attempt.resetAt > nowMs && attempt.count >= LOGIN_MAX_ATTEMPTS) {
      const waitMin = Math.max(1, Math.ceil((attempt.resetAt - nowMs) / 60000));
      res.status(429).json({ error: `Too many failed sign-in attempts. Please wait ${waitMin} minute(s) and try again.` });
      return;
    }

    const db = getDb();
    const row = db
      .prepare(`SELECT id, username, password_hash, password_salt, is_active FROM users WHERE lower(username) = ?`)
      .get(parsed.data.username.toLowerCase());

    if (!row || !verifyPassword(parsed.data.password, String(row.password_hash), String(row.password_salt))) {
      const nextCount = attempt && attempt.resetAt > nowMs ? attempt.count + 1 : 1;
      loginAttempts.set(attemptKey, { count: nextCount, resetAt: nowMs + LOGIN_WINDOW_MS });
      if (loginAttempts.size > 500) {
        for (const [k, v] of loginAttempts) {
          if (v.resetAt <= nowMs) loginAttempts.delete(k);
        }
      }
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (Number(row.is_active) !== 1) {
      res.status(403).json({ error: 'This user account is deactivated. Contact an administrator.' });
      return;
    }

    loginAttempts.delete(attemptKey);
    const userId = Number(row.id);
    db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(userId);
    const token = createSession(userId);
    const user = loadUserWithPermissions(userId);
    writeAuditLog({ id: userId, username: String(row.username) }, 'LOGIN', 'Auth', userId, 'User signed into US Printings ERP.');
    res.json({ token, user });
  });

  router.post('/auth/logout', requireAuth, (req: Request, res: Response) => {
    if (req.sessionTokenHash) revokeSession(req.sessionTokenHash);
    if (req.authUser) writeAuditLog(req.authUser, 'LOGOUT', 'Auth', req.authUser.id, 'User signed out.');
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({ user: req.authUser });
  });

  // Protect all subsequent API endpoints
  router.use(requireAuth);

  // ---------------- GLOBAL SEARCH ----------------
  router.get('/search', (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q || q.length < 2) {
      res.json({ results: [] });
      return;
    }
    const db = getDb();
    const like = `%${q}%`;
    const results: Array<{
      type: 'customer' | 'product' | 'job_order' | 'invoice' | 'machine_slip' | 'payment';
      id: number;
      ref: string;
      title: string;
      subtitle: string;
      meta: string;
      customer_id?: number;
      job_order_id?: number;
    }> = [];

    for (const c of db
      .prepare(
        `SELECT id, customer_code, name, company_name, mobile FROM customers
         WHERE lower(name) LIKE ? OR lower(company_name) LIKE ? OR lower(mobile) LIKE ? OR lower(customer_code) LIKE ?
         LIMIT 5`
      )
      .all(like, like, like, like)) {
      results.push({
        type: 'customer',
        id: Number(c.id),
        ref: String(c.customer_code),
        title: String(c.name),
        subtitle: String(c.company_name || 'Individual Account'),
        meta: String(c.mobile),
        customer_id: Number(c.id),
      });
    }

    for (const jo of db
      .prepare(
        `SELECT jo.id, jo.order_number, jo.product_name, jo.status, jo.customer_id, c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN job_order_items joi ON joi.job_order_id = jo.id
         WHERE lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(joi.product_name, '')) LIKE ?
         GROUP BY jo.id
         LIMIT 6`
      )
      .all(like, like, like, like)) {
      results.push({
        type: 'job_order',
        id: Number(jo.id),
        ref: String(jo.order_number),
        title: String(jo.product_name),
        subtitle: String(jo.customer_name),
        meta: String(jo.status),
        customer_id: Number(jo.customer_id),
        job_order_id: Number(jo.id),
      });
    }

    const allowFinancials = canViewFinancials(req.authUser);

    if (allowFinancials) {
      for (const inv of db
        .prepare(
          `SELECT i.id, i.invoice_number, i.status, i.total_amount, i.customer_id, c.name AS customer_name
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
           LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
           WHERE lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(ii.product_name, '')) LIKE ?
           GROUP BY i.id
           LIMIT 5`
        )
        .all(like, like, like)) {
        results.push({
          type: 'invoice',
          id: Number(inv.id),
          ref: String(inv.invoice_number),
          title: `Invoice — ${String(inv.customer_name)}`,
          subtitle: `Total ${Number(inv.total_amount).toLocaleString()}`,
          meta: String(inv.status),
          customer_id: Number(inv.customer_id),
        });
      }
    }

    for (const ms of db
      .prepare(
        `SELECT ms.id, ms.slip_number, ms.machine_name, ms.job_order_id, jo.order_number, c.name AS customer_name
         FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         JOIN customers c ON c.id = jo.customer_id
         WHERE lower(ms.slip_number) LIKE ? OR lower(ms.machine_name) LIKE ? OR lower(jo.order_number) LIKE ?
         LIMIT 5`
      )
      .all(like, like, like)) {
      results.push({
        type: 'machine_slip',
        id: Number(ms.id),
        ref: String(ms.slip_number),
        title: `Machine Slip · ${String(ms.order_number)}`,
        subtitle: `${String(ms.customer_name)}`,
        meta: String(ms.machine_name),
        job_order_id: Number(ms.job_order_id),
      });
    }

    if (allowFinancials) {
      for (const pay of db
        .prepare(
          `SELECT p.id, p.receipt_number, p.amount, p.method, p.customer_id, c.name AS customer_name
           FROM payments p JOIN customers c ON c.id = p.customer_id
           WHERE lower(p.receipt_number) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(c.name) LIKE ?
           LIMIT 5`
        )
        .all(like, like, like)) {
        results.push({
          type: 'payment',
          id: Number(pay.id),
          ref: String(pay.receipt_number),
          title: `Receipt — ${String(pay.customer_name)}`,
          subtitle: `${String(pay.method)}`,
          meta: Number(pay.amount).toLocaleString(),
          customer_id: Number(pay.customer_id),
        });
      }
    }

    for (const prd of db
      .prepare(
        `SELECT p.id, p.code, p.name, pc.name AS category_name, p.unit
         FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE lower(p.name) LIKE ? OR lower(p.code) LIKE ?
         LIMIT 5`
      )
      .all(like, like)) {
      results.push({
        type: 'product',
        id: Number(prd.id),
        ref: String(prd.code),
        title: String(prd.name),
        subtitle: String(prd.category_name || 'Uncategorized'),
        meta: String(prd.unit || 'pcs'),
      });
    }

    res.json({ results });
  });

  // ---------------- SYSTEM INFO ----------------
  router.get('/system/info', requireAnyPermission(['settings.manage', 'backups.manage']), (_req: Request, res: Response) => {
    const db = getDb();
    const tables = [
      'customers', 'job_orders', 'job_order_items', 'machine_slips', 'invoices',
      'payments', 'expenses', 'suppliers', 'purchases', 'employees', 'machines',
      'products', 'users', 'audit_logs',
    ];
    const table_counts: Record<string, number> = {};
    for (const t of tables) {
      table_counts[t] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()?.c ?? 0);
    }
    res.json({
      ok: true,
      db_engine: 'SQLite 3 (WAL Mode)',
      db_path: DB_PATH,
      db_connected: true,
      db_size_bytes: getDbFileSize(),
      app_version: APP_VERSION,
      table_counts,
      timestamp: new Date().toISOString(),
    });
  });

  // ---------------- DASHBOARD ----------------
  router.get('/dashboard', (req: Request, res: Response) => {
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

    const latestMonthRow = db
      .prepare(
        `SELECT MAX(ym) AS max_ym FROM (
           SELECT substr(invoice_date, 1, 7) AS ym FROM invoices
           UNION
           SELECT substr(expense_date, 1, 7) AS ym FROM expenses
           UNION
           SELECT substr(payment_date, 1, 7) AS ym FROM payments
         )`
      )
      .get();

    const anchorYm = String(latestMonthRow?.max_ym || new Date().toISOString().slice(0, 7));
    const [ay, am] = anchorYm.split('-').map((n) => parseInt(n, 10));
    const monthsList: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(ay, am - 1 - i, 1));
      monthsList.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }

    const salesByMonth = new Map<string, number>();
    for (const r of db
      .prepare(`SELECT substr(invoice_date, 1, 7) AS ym, SUM(total_amount) AS total FROM invoices WHERE status NOT IN ('Cancelled', 'Void') GROUP BY ym`)
      .all()) salesByMonth.set(String(r.ym), Number(r.total ?? 0));

    const expByMonth = new Map<string, number>();
    for (const r of db.prepare(`SELECT substr(expense_date, 1, 7) AS ym, SUM(amount) AS total FROM expenses GROUP BY ym`).all()) {
      expByMonth.set(String(r.ym), Number(r.total ?? 0));
    }

    const payByMonth = new Map<string, number>();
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

    const job_status_breakdown = db
      .prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount FROM job_orders GROUP BY status ORDER BY count DESC`)
      .all()
      .map((r) => ({ status: String(r.status), count: Number(r.count), amount: Number(r.amount) }));

    const recent_orders = db
      .prepare(
        `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         ORDER BY jo.order_date DESC, jo.id DESC
         LIMIT 8`
      )
      .all();

    const notifications: Array<{ id: string; title: string; detail: string; severity: 'info' | 'warning' | 'urgent'; date: string }> = [];
    for (const u of db
      .prepare(`SELECT order_number, product_name, due_date, status FROM job_orders WHERE priority = 'Urgent' AND status NOT IN ('Delivered', 'Cancelled') ORDER BY due_date ASC LIMIT 3`)
      .all()) {
      notifications.push({
        id: `urg-${u.order_number}`,
        title: `Urgent Order ${u.order_number}`,
        detail: `${u.product_name} · ${u.status} · Due ${u.due_date}`,
        severity: 'urgent',
        date: String(u.due_date),
      });
    }

    const unpaidCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status IN ('Unpaid', 'Partially Paid')`).get()?.c ?? 0
    );
    if (allowFinancials && unpaidCount > 0) {
      notifications.push({
        id: 'unpaid-invoices',
        title: `${unpaidCount} Open Invoice${unpaidCount > 1 ? 's' : ''}`,
        detail: `Outstanding receivables across customer ledgers.`,
        severity: 'warning',
        date: new Date().toISOString().slice(0, 10),
      });
    }

    for (const m of db.prepare(`SELECT code, name FROM machines WHERE status = 'Maintenance' LIMIT 2`).all()) {
      notifications.push({
        id: `maint-${m.code}`,
        title: 'Machine Maintenance',
        detail: `${m.name} (${m.code}) is marked under maintenance.`,
        severity: 'info',
        date: new Date().toISOString().slice(0, 10),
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
        current_month_expenses: allowFinancials ? currentMonthExpenses : 0,
      },
      monthly_overview: allowFinancials
        ? monthly_overview
        : monthly_overview.map((m) => ({ ...m, sales: 0, expenses: 0, payments: 0, profit: 0 })),
      job_status_breakdown: allowFinancials
        ? job_status_breakdown
        : job_status_breakdown.map((s) => ({ ...s, amount: 0 })),
      recent_orders: allowFinancials
        ? recent_orders
        : recent_orders.map((o) => maskJobOrderFinancials(o as Record<string, unknown>)),
      notifications,
    });
  });

  // ---------------- CUSTOMERS ----------------
  router.get('/customers', requirePermission('customers.view'), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const typeFilter = String(req.query.type || 'all').trim();
    const statusFilter = String(req.query.status || 'all').trim();

    const conditions: string[] = [];
    const params: string[] = [];

    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR lower(c.mobile) LIKE ? OR lower(c.whatsapp) LIKE ? OR lower(c.customer_code) LIKE ?)`);
      params.push(like, like, like, like, like);
    }
    if (typeFilter && typeFilter !== 'all') {
      conditions.push(`c.customer_type = ?`);
      params.push(typeFilter);
    }
    if (statusFilter === 'active') conditions.push(`c.is_active = 1`);
    else if (statusFilter === 'inactive') conditions.push(`c.is_active = 0`);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT c.*,
                COALESCE((SELECT SUM(i.total_amount) FROM invoices i WHERE i.customer_id = c.id AND i.status NOT IN ('Cancelled', 'Void')), 0) AS total_invoiced,
                COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.customer_id = c.id), 0) AS total_paid,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Debit'), 0) AS total_debit_adj,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Credit'), 0) AS total_credit_adj,
                COALESCE((SELECT COUNT(*) FROM job_orders jo WHERE jo.customer_id = c.id), 0) AS job_order_count
         FROM customers c
         ${where}
         ORDER BY c.id DESC`
      )
      .all(...params);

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
      ),
    }));

    res.json({ customers });
  });

  router.get('/customers/:id/profile', requirePermission('customers.view'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }

    const db = getDb();
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!customer) { res.status(404).json({ error: 'Customer not found' }); return; }

    const job_orders = db
      .prepare(
        `SELECT jo.*, m.name AS machine_name,
                (SELECT COUNT(*) FROM machine_slips ms WHERE ms.job_order_id = jo.id) AS slip_count,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number
         FROM job_orders jo
         LEFT JOIN machines m ON m.id = jo.machine_id
         WHERE jo.customer_id = ?
         ORDER BY jo.order_date DESC, jo.id DESC`
      )
      .all(id);

    const invoices = db
      .prepare(
        `SELECT i.*, jo.order_number,
                (SELECT GROUP_CONCAT(ii.product_name, ', ') FROM invoice_items ii WHERE ii.invoice_id = i.id) AS product_summary
         FROM invoices i
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.customer_id = ?
         ORDER BY i.invoice_date DESC, i.id DESC`
      )
      .all(id);

    const payments = db
      .prepare(
        `SELECT p.*, i.invoice_number
         FROM payments p
         LEFT JOIN invoices i ON i.id = p.invoice_id
         WHERE p.customer_id = ?
         ORDER BY p.payment_date DESC, p.id DESC`
      )
      .all(id);

    const adjustments = db
      .prepare(`SELECT * FROM ledger_adjustments WHERE customer_id = ? ORDER BY adjustment_date DESC, id DESC`)
      .all(id);

    const slipIds = db
      .prepare(
        `SELECT ms.id FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         WHERE jo.customer_id = ?
         ORDER BY ms.slip_date DESC, ms.id DESC`
      )
      .all(id);
    const machine_slips = slipIds
      .map((s) => buildProductionSlipPayload(db, Number(s.id)))
      .filter((s): s is NonNullable<typeof s> => s !== null);

    const totals = getCustomerBalanceTotals(db, id);
    const totalSales = job_orders
      .filter((j) => String(j.status) !== 'Cancelled')
      .reduce((acc, j) => acc + Number(j.total_amount ?? 0), 0);
    const activeOrders = job_orders.filter((j) => !['Delivered', 'Cancelled'].includes(String(j.status))).length;
    const completedOrders = job_orders.filter((j) => ['Completed', 'Delivered'].includes(String(j.status))).length;

    const ledger = buildCustomerLedger(
      totals.opening,
      String(customer.registration_date),
      invoices.map((i) => ({
        id: Number(i.id),
        invoice_number: String(i.invoice_number),
        invoice_date: String(i.invoice_date),
        total_amount: Number(i.total_amount),
        status: String(i.status),
        notes: String(i.notes || ''),
      })),
      payments.map((p) => ({
        id: Number(p.id),
        receipt_number: String(p.receipt_number),
        payment_date: String(p.payment_date),
        amount: Number(p.amount),
        method: String(p.method),
        reference_no: String(p.reference_no || ''),
      })),
      adjustments.map((a) => ({
        id: Number(a.id),
        adjustment_number: String(a.adjustment_number),
        adjustment_date: String(a.adjustment_date),
        type: String(a.type) as 'Debit' | 'Credit',
        amount: Number(a.amount),
        reason: String(a.reason || ''),
      })),
      job_orders.map((jo) => ({
        id: Number(jo.id),
        order_number: String(jo.order_number),
        order_date: String(jo.order_date),
        product_name: String(jo.product_name),
        total_amount: Number(jo.total_amount),
        status: String(jo.status),
      }))
    );

    const monthlyMap = new Map<string, { sales: number; payments: number }>();
    for (const inv of invoices) {
      if (String(inv.status) === 'Cancelled') continue;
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
    const monthly_sales = Array.from(monthlyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ym, vals]) => ({ month: getMonthLabel(ym), sales: vals.sales, payments: vals.payments }));

    res.json({
      customer: {
        ...customer,
        total_invoiced: totals.invoiced,
        total_paid: totals.paid,
        pending_balance: totals.pending,
        job_order_count: job_orders.length,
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
        completed_orders: completedOrders,
      },
      job_orders,
      invoices,
      payments,
      machine_slips,
      adjustments,
      ledger,
      monthly_sales,
    });
  });

  router.post('/customers/:id/adjustments', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }
    const parsed = ledgerAdjustmentSchema.safeParse({ ...req.body, customer_id: id });
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(id);
        if (!cust) throw new Error('NOT_FOUND');
        const settings = getSettingsMap();
        const adjNo = nextSequenceForTable('ledger_adjustments', 'adjustment_number', settings.prefix_adjustment || 'ADJ', 4, tx);
        const info = tx
          .prepare(
            `INSERT INTO ledger_adjustments (adjustment_number, customer_id, adjustment_date, type, amount, reason, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(adjNo, id, parsed.data.adjustment_date, parsed.data.type, parsed.data.amount, parsed.data.reason, req.authUser?.username || 'system');
        return { id: Number(info.lastInsertRowid), adjNo, name: String(cust.name) };
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, 'ADJUSTMENT', 'Customer', created.adjNo, `${parsed.data.type} adjustment of ${parsed.data.amount} for ${created.name}: ${parsed.data.reason}`);
      }
      res.status(201).json({ adjustment: getDb().prepare(`SELECT * FROM ledger_adjustments WHERE id = ?`).get(created.id) });
    } catch (err) {
      if (err instanceof Error && err.message === 'NOT_FOUND') {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to post ledger adjustment' });
    }
  });

  router.post('/customers', requirePermission('customers.manage'), (req: Request, res: Response) => {
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const settings = getSettingsMap();
    const regDate = parsed.data.registration_date || new Date().toISOString().slice(0, 10);
    const { created, code } = withTransaction((tx) => {
      const nextCode = nextSequenceForTable('customers', 'customer_code', settings.prefix_customer || 'CUST', 4, tx);
      const info = tx
        .prepare(
          `INSERT INTO customers (
             customer_code, name, company_name, mobile, whatsapp, address,
             customer_type, opening_balance, notes, registration_date, is_active
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          nextCode, parsed.data.name, parsed.data.company_name, parsed.data.mobile,
          parsed.data.whatsapp || parsed.data.mobile, parsed.data.address, parsed.data.customer_type,
          parsed.data.opening_balance, parsed.data.notes, regDate, parsed.data.is_active
        );
      return {
        code: nextCode,
        created: tx.prepare(`SELECT * FROM customers WHERE id = ?`).get(Number(info.lastInsertRowid)),
      };
    });

    if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Customer', code, `Added customer ${parsed.data.name}`);
    res.status(201).json({ customer: created });
  });

  router.put('/customers/:id', requirePermission('customers.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Customer not found' }); return; }

    db.prepare(
      `UPDATE customers
       SET name = ?, company_name = ?, mobile = ?, whatsapp = ?, address = ?,
           customer_type = ?, opening_balance = ?, notes = ?, registration_date = ?,
           is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      parsed.data.name, parsed.data.company_name, parsed.data.mobile, parsed.data.whatsapp,
      parsed.data.address, parsed.data.customer_type, parsed.data.opening_balance, parsed.data.notes,
      parsed.data.registration_date || String(existing.registration_date), parsed.data.is_active, id
    );

    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Customer', String(existing.customer_code), `Updated customer ${parsed.data.name}`);
    res.json({ customer: db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id) });
  });

  router.delete('/customers/:id', requirePermission('customers.delete'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }

    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Customer not found' }); return; }

    const jobOrders = Number(db.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE customer_id = ?`).get(id)?.c ?? 0);
    const invoices = Number(db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?`).get(id)?.c ?? 0);
    const payments = Number(db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE customer_id = ?`).get(id)?.c ?? 0);
    const adjustments = Number(db.prepare(`SELECT COUNT(*) AS c FROM ledger_adjustments WHERE customer_id = ?`).get(id)?.c ?? 0);

    const check = canSafelyDeleteCustomer({ jobOrders, invoices, payments });
    if (!check.allowed || adjustments > 0) {
      res.status(409).json({
        error: !check.allowed
          ? check.reason
          : 'Cannot delete customer with recorded ledger adjustments. Deactivate the account instead.',
        linked: { jobOrders, invoices, payments, adjustments },
      });
      return;
    }

    db.prepare(`DELETE FROM customers WHERE id = ?`).run(id);
    if (req.authUser) writeAuditLog(req.authUser, 'DELETE', 'Customer', String(existing.customer_code), `Deleted customer ${existing.name}`);
    res.json({ ok: true });
  });

  // ---------------- CUSTOM PRODUCTION FIELDS LIBRARY ----------------
  const RESERVED_PREDEFINED_PRODUCTION_LABELS = new Set<string>([
    ...PREDEFINED_PRODUCTION_FIELD_NAMES.map((s) => s.toLowerCase()),
    'custom width',
    'custom height',
    'paper type',
    'paper gsm',
    'paper size',
    'printing colours',
    'printing sides',
    'machine',
    'finishing',
    'special instructions',
  ]);

  function mapCustomProductionFieldRow(row: Record<string, unknown>) {
    let options: string[] = [];
    try {
      const parsed = JSON.parse(String(row.options_json || '[]'));
      if (Array.isArray(parsed)) {
        options = parsed.map((o) => String(o)).filter((o) => o.trim().length > 0);
      }
    } catch {
      options = [];
    }
    return {
      id: Number(row.id),
      label: String(row.label),
      field_type: String(row.field_type || 'text'),
      placeholder: String(row.placeholder || ''),
      options,
      created_at: String(row.created_at || ''),
      updated_at: String(row.updated_at || ''),
    };
  }

  router.get('/production-fields', (_req: Request, res: Response) => {
    const db = getDb();
    const rows = db
      .prepare(`SELECT * FROM custom_production_fields ORDER BY label COLLATE NOCASE ASC`)
      .all() as Array<Record<string, unknown>>;
    res.json({ fields: rows.map(mapCustomProductionFieldRow) });
  });

  router.post(
    '/production-fields',
    requireAnyPermission(['orders.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const parsed = customProductionFieldSchema.safeParse(req.body);
      if (!parsed.success) { handleZodError(res, parsed.error); return; }
      const d = parsed.data;
      if (RESERVED_PREDEFINED_PRODUCTION_LABELS.has(d.label.toLowerCase())) {
        res.status(409).json({ error: 'A predefined field with this name already exists.' });
        return;
      }
      const seenOpts = new Set<string>();
      const cleanOptions =
        d.field_type === 'dropdown'
          ? (d.options || []).filter((o) => {
              const key = o.toLowerCase();
              if (seenOpts.has(key)) return false;
              seenOpts.add(key);
              return true;
            })
          : [];
      if (d.field_type === 'dropdown' && cleanOptions.length === 0) {
        res.status(400).json({ error: 'Please add at least one option for a Dropdown field.' });
        return;
      }
      const db = getDb();
      try {
        const info = db
          .prepare(
            `INSERT INTO custom_production_fields (label, field_type, placeholder, options_json)
             VALUES (?, ?, ?, ?)`
          )
          .run(d.label, d.field_type, d.placeholder || '', JSON.stringify(cleanOptions));
        const row = db
          .prepare(`SELECT * FROM custom_production_fields WHERE id = ?`)
          .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
        if (req.authUser) {
          writeAuditLog(req.authUser, 'CREATE', 'custom_production_field', String(info.lastInsertRowid), `Created custom field "${d.label}" (${d.field_type})`);
        }
        res.status(201).json({ field: mapCustomProductionFieldRow(row) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          res.status(409).json({ error: 'A custom field with this name already exists.' });
          return;
        }
        res.status(500).json({ error: 'Failed to create custom field.' });
      }
    }
  );

  router.put(
    '/production-fields/:id',
    requireAnyPermission(['orders.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid field ID.' }); return; }
      const parsed = customProductionFieldSchema.safeParse(req.body);
      if (!parsed.success) { handleZodError(res, parsed.error); return; }
      const d = parsed.data;
      if (RESERVED_PREDEFINED_PRODUCTION_LABELS.has(d.label.toLowerCase())) {
        res.status(409).json({ error: 'A predefined field with this name already exists.' });
        return;
      }
      const seenOpts = new Set<string>();
      const cleanOptions =
        d.field_type === 'dropdown'
          ? (d.options || []).filter((o) => {
              const key = o.toLowerCase();
              if (seenOpts.has(key)) return false;
              seenOpts.add(key);
              return true;
            })
          : [];
      if (d.field_type === 'dropdown' && cleanOptions.length === 0) {
        res.status(400).json({ error: 'Please add at least one option for a Dropdown field.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM custom_production_fields WHERE id = ?`).get(id);
      if (!existing) { res.status(404).json({ error: 'Custom field not found.' }); return; }
      try {
        db.prepare(
          `UPDATE custom_production_fields
           SET label = ?, field_type = ?, placeholder = ?, options_json = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(d.label, d.field_type, d.placeholder || '', JSON.stringify(cleanOptions), id);
        const row = db
          .prepare(`SELECT * FROM custom_production_fields WHERE id = ?`)
          .get(id) as Record<string, unknown>;
        if (req.authUser) {
          writeAuditLog(req.authUser, 'UPDATE', 'custom_production_field', String(id), `Updated custom field "${d.label}" (${d.field_type})`);
        }
        res.json({ field: mapCustomProductionFieldRow(row) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          res.status(409).json({ error: 'A custom field with this name already exists.' });
          return;
        }
        res.status(500).json({ error: 'Failed to update custom field.' });
      }
    }
  );

  router.delete(
    '/production-fields/:id',
    requireAnyPermission(['orders.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid field ID.' }); return; }
      const db = getDb();
      const existing = db
        .prepare(`SELECT id, label FROM custom_production_fields WHERE id = ?`)
        .get(id) as { id: number; label: string } | undefined;
      if (!existing) { res.status(404).json({ error: 'Custom field not found.' }); return; }
      db.prepare(`DELETE FROM custom_production_fields WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, 'DELETE', 'custom_production_field', String(id), `Removed custom field "${existing.label}" from library (saved job order values preserved)`);
      }
      res.json({ ok: true });
    }
  );

  // ---------------- JOB ORDERS ----------------
  router.get('/job-orders', (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim();
    const machineId = String(req.query.machine_id || '').trim();

    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR EXISTS (SELECT 1 FROM job_order_items joi WHERE joi.job_order_id = jo.id AND lower(joi.product_name) LIKE ?))`);
      params.push(like, like, like, like, like);
    }
    if (status && status !== 'all') {
      conditions.push(`jo.status = ?`);
      params.push(status);
    }
    if (machineId && Number.isInteger(Number(machineId))) {
      conditions.push(`jo.machine_id = ?`);
      params.push(Number(machineId));
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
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
      )
      .all(...params);

    const allowFinance = canViewFinancials(req.authUser);
    res.json({
      job_orders: allowFinance
        ? rows.map((r) => ({
            ...r,
            total_paid: Math.round(Number(r.total_paid ?? 0) * 100) / 100,
          }))
        : rows.map((r) => maskJobOrderFinancials(r as Record<string, unknown>)),
    });
  });

  router.get('/job-orders/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid job order ID' }); return; }

    const db = getDb();
    const order = db
      .prepare(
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
      )
      .get(id);

    if (!order) { res.status(404).json({ error: 'Job order not found' }); return; }

    const rawItems = db
      .prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`)
      .all(id);
    const items = rawItems.map((it) => {
      let extra_fields: Array<{ label: string; value: string }> = [];
      try {
        const parsed = JSON.parse(String(it.extra_fields_json || '[]'));
        if (Array.isArray(parsed)) {
          extra_fields = parsed
            .filter((x): x is { label: string; value: string } => Boolean(x && typeof x.label === 'string'))
            .map((x) => ({ label: String(x.label), value: String(x.value ?? '') }));
        }
      } catch {
        extra_fields = [];
      }
      return { ...it, extra_fields };
    });
    const history = db
      .prepare(`SELECT * FROM production_history WHERE job_order_id = ? ORDER BY id DESC`)
      .all(id);
    const slipIds = db
      .prepare(`SELECT id FROM machine_slips WHERE job_order_id = ? ORDER BY id DESC`)
      .all(id);
    const slips = slipIds
      .map((s) => buildProductionSlipPayload(db, Number(s.id)))
      .filter((s): s is NonNullable<typeof s> => s !== null);

    const allowFinance = canViewFinancials(req.authUser);
    const payments = allowFinance
      ? db
          .prepare(
            `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.job_order_id = ?
                OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                      SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = ? AND i2.status != 'Cancelled'
                    ))
             ORDER BY p.payment_date ASC, p.id ASC`
          )
          .all(id, id)
      : [];
    const safeItems = allowFinance
      ? items
      : items.map((it) => ({ ...(it as Record<string, unknown>), unit_rate: 0, line_total: 0 }));
    const safeOrder = allowFinance
      ? {
          ...order,
          total_paid: Math.round(Number(order.total_paid ?? 0) * 100) / 100,
          items: safeItems,
          payments,
        }
      : { ...maskJobOrderFinancials(order as Record<string, unknown>), items: safeItems };

    res.json({ job_order: safeOrder, items: safeItems, history, slips, payments });
  });

  router.post('/job-orders', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const data = parsed.data;
    const itemsInput =
      data.items && data.items.length > 0
        ? data.items
        : data.product_name
        ? [{
            product_id: data.product_id ?? null,
            product_category: data.product_category || '',
            product_name: data.product_name,
            quantity: data.quantity || 1,
            custom_width: data.custom_width || '',
            custom_height: data.custom_height || '',
            unit: data.unit || 'pcs',
            paper_type: data.paper_type || '',
            gsm: data.gsm || '',
            paper_size: data.paper_size || '',
            printing_colours: data.colour || '',
            printing_sides: data.printing_sides || 'Double Side',
            machine_id: data.machine_id ?? null,
            finishing: data.finishing || '',
            special_instructions: data.notes || '',
            extra_fields: [] as Array<{ label: string; value: string }>,
            unit_rate: data.unit_price || 0,
          }]
        : [];

    if (itemsInput.length === 0) {
      res.status(400).json({ error: 'Please add at least one product item to this job order.' });
      return;
    }

    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        const settings = getSettingsMap();
        const orderNumber = nextSequenceForTable('job_orders', 'order_number', settings.prefix_job_order || 'JO', 4, tx);
        const fin = calculateOrderFinancials(itemsInput, data.discount_amount, data.advance_received);
        const first = itemsInput[0];
        const summaryProduct =
          itemsInput.length > 1
            ? `${first.product_name} (+${itemsInput.length - 1} more)`
            : first.product_name;
        const totalQty = itemsInput.reduce((s, it) => s + it.quantity, 0);

        let machineName = '';
        if (first.machine_id) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(first.machine_id);
          machineName = m ? String(m.name) : '';
        }

        const info = tx
          .prepare(
            `INSERT INTO job_orders (
               order_number, customer_id, product_id, product_category, product_name,
               paper_type, gsm, paper_size, colour, printing_sides, custom_width, custom_height,
               unit, finishing, quantity, unit_price, subtotal, discount_amount, total_amount,
               advance_received, remaining_balance, machine_id, status, priority, order_date, due_date, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            orderNumber, data.customer_id, first.product_id ?? null, first.product_category,
            summaryProduct, first.paper_type, first.gsm, first.paper_size, first.printing_colours,
            first.printing_sides, first.custom_width, first.custom_height, first.unit, first.finishing,
            totalQty, first.unit_rate, fin.subtotal, fin.discount, fin.total, fin.advance, fin.remaining,
            first.machine_id ?? null, data.status, data.priority, data.order_date, data.due_date, data.notes
          );

        const jobOrderId = Number(info.lastInsertRowid);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total, extra_fields_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const it of itemsInput) {
          let mName = '';
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : '';
          }
          const seenLabels = new Set<string>();
          const dedupedExtra = (it.extra_fields || []).filter((f) => {
            if (seenLabels.has(f.label)) return false;
            seenLabels.add(f.label);
            return true;
          });
          insItem.run(
            jobOrderId, it.product_id ?? null, it.product_category, it.product_name,
            it.quantity, it.custom_width, it.custom_height, it.unit, it.paper_type,
            it.gsm, it.paper_size, it.printing_colours, it.printing_sides,
            it.machine_id ?? null, mName, it.finishing, it.special_instructions,
            it.unit_rate, calculateJobOrderTotal(it.quantity, it.unit_rate),
            JSON.stringify(dedupedExtra)
          );
        }

        if (fin.advance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId,
            orderNumber,
            customerId: data.customer_id,
            desiredAdvance: fin.advance,
            paymentDate: data.order_date,
            method: data.advance_method || 'Cash',
            invoiceId: null,
          });
          recomputeInvoiceAndJobOrder(tx, null, jobOrderId);
        }

        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, '', ?, ?, ?, ?, ?)`
        ).run(jobOrderId, data.status, first.machine_id ?? null, machineName, req.authUser?.username || 'system', 'Job order created');

        if (req.authUser) {
          writeAuditLog(req.authUser, 'CREATE', 'JobOrder', orderNumber, `Created order for ${cust.name} (${itemsInput.length} item(s), total ${fin.total})`);
        }
        return jobOrderId;
      });

      const created = getDb()
        .prepare(
          `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
           FROM job_orders jo JOIN customers c ON c.id = jo.customer_id LEFT JOIN machines m ON m.id = jo.machine_id WHERE jo.id = ?`
        )
        .get(createdId);
      res.status(201).json({ job_order: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'CUSTOMER_NOT_FOUND') {
        res.status(404).json({ error: 'Selected customer does not exist' });
        return;
      }
      if (msg.includes('FOREIGN KEY')) {
        res.status(400).json({ error: 'One or more referenced products or machines do not exist.' });
        return;
      }
      res.status(500).json({ error: 'Failed to create job order' });
    }
  });

  router.put('/job-orders/:id', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid order ID' }); return; }
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const data = parsed.data;
    if (!data.items || data.items.length === 0) {
      res.status(400).json({ error: 'Provide at least one product item.' });
      return;
    }

    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error('NOT_FOUND');
        const cust = tx.prepare(`SELECT id FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        const fin = calculateOrderFinancials(data.items!, data.discount_amount, data.advance_received);
        const first = data.items![0];
        const summaryProduct =
          data.items!.length > 1
            ? `${first.product_name} (+${data.items!.length - 1} more)`
            : first.product_name;
        const totalQty = data.items!.reduce((s, it) => s + it.quantity, 0);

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
          data.customer_id, first.product_id ?? null, first.product_category, summaryProduct,
          first.paper_type, first.gsm, first.paper_size, first.printing_colours, first.printing_sides,
          first.custom_width, first.custom_height, first.unit, first.finishing, totalQty,
          first.unit_rate, fin.subtotal, fin.discount, fin.total, fin.advance, fin.remaining,
          first.machine_id ?? null, data.status, data.priority, data.order_date, data.due_date, data.notes, id
        );

        tx.prepare(`DELETE FROM job_order_items WHERE job_order_id = ?`).run(id);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total, extra_fields_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of data.items!) {
          let mName = '';
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : '';
          }
          const seenLabels = new Set<string>();
          const dedupedExtra = (it.extra_fields || []).filter((f) => {
            if (seenLabels.has(f.label)) return false;
            seenLabels.add(f.label);
            return true;
          });
          insItem.run(
            id, it.product_id ?? null, it.product_category, it.product_name,
            it.quantity, it.custom_width, it.custom_height, it.unit, it.paper_type,
            it.gsm, it.paper_size, it.printing_colours, it.printing_sides,
            it.machine_id ?? null, mName, it.finishing, it.special_instructions,
            it.unit_rate, calculateJobOrderTotal(it.quantity, it.unit_rate),
            JSON.stringify(dedupedExtra)
          );
        }

        const activeInvId = getActiveInvoiceIdForJobOrder(tx, id);
        syncJobOrderAdvancePayment(tx, {
          jobOrderId: id,
          orderNumber: String(existing.order_number),
          customerId: data.customer_id,
          desiredAdvance: fin.advance,
          paymentDate: data.order_date,
          method: data.advance_method || 'Cash',
          invoiceId: activeInvId,
        });
        recomputeInvoiceAndJobOrder(tx, activeInvId, id);

        if (String(existing.status) !== data.status) {
          tx.prepare(
            `INSERT INTO production_history (job_order_id, previous_status, new_status, changed_by, notes)
             VALUES (?, ?, ?, ?, ?)`
          ).run(id, String(existing.status), data.status, req.authUser?.username || 'system', 'Order updated');
        }
        if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'JobOrder', String(existing.order_number), `Updated job order details (${data.items!.length} item(s))`);
      });
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'NOT_FOUND') {
        res.status(404).json({ error: 'Job order not found' });
        return;
      }
      if (msg === 'CUSTOMER_NOT_FOUND') {
        res.status(404).json({ error: 'Selected customer does not exist' });
        return;
      }
      if (msg.includes('FOREIGN KEY')) {
        res.status(400).json({ error: 'One or more referenced products or machines do not exist.' });
        return;
      }
      res.status(500).json({ error: 'Failed to update job order' });
    }
  });

  router.patch('/job-orders/:id/status', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid order ID' }); return; }
    const parsed = jobOrderStatusSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status, machine_id FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error('NOT_FOUND');

        const machineId = parsed.data.machine_id ?? (existing.machine_id ? Number(existing.machine_id) : null);
        let machineName = '';
        if (machineId) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(machineId);
          machineName = m ? String(m.name) : '';
        }

        tx.prepare(`UPDATE job_orders SET status = ?, machine_id = COALESCE(?, machine_id), updated_at = datetime('now') WHERE id = ?`).run(
          parsed.data.status, parsed.data.machine_id ?? null, id
        );
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id, String(existing.status), parsed.data.status, machineId, machineName,
          req.authUser?.username || 'system', parsed.data.notes || `Status changed to ${parsed.data.status}`
        );

        if (req.authUser) {
          writeAuditLog(req.authUser, 'STATUS', 'JobOrder', String(existing.order_number), `${existing.status} → ${parsed.data.status}`);
        }
      });
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'NOT_FOUND') {
        res.status(404).json({ error: 'Job order not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to update status' });
    }
  });

  // Send to Machine → create Machine Slip (production-only) + assign machine + update status + history
  router.post('/job-orders/:id/assign-machine', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid order ID' }); return; }
    const parsed = assignMachineSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const slipId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT id, order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error('ORDER_NOT_FOUND');
        const machine = tx.prepare(`SELECT id, name, assigned_operator FROM machines WHERE id = ?`).get(parsed.data.machine_id);
        if (!machine) throw new Error('MACHINE_NOT_FOUND');

        const operatorName = parsed.data.operator_name || String(machine.assigned_operator || '');
        const slipDate = parsed.data.slip_date || new Date().toISOString().slice(0, 10);
        const settings = getSettingsMap();
        const slipNumber = nextSequenceForTable('machine_slips', 'slip_number', settings.prefix_machine_slip || 'MS', 4, tx);

        tx.prepare(
          `UPDATE job_orders SET machine_id = ?, assigned_operator = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(Number(machine.id), operatorName, parsed.data.new_status, id);

        tx.prepare(
          `UPDATE job_order_items SET machine_id = ?, machine_name = ? WHERE job_order_id = ?`
        ).run(Number(machine.id), String(machine.name), id);

        const info = tx
          .prepare(
            `INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, operator_name, slip_date, production_notes, reprint_count, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            slipNumber, id, Number(machine.id), String(machine.name), operatorName,
            slipDate, parsed.data.production_notes, req.authUser?.username || 'system'
          );

        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id, String(order.status), parsed.data.new_status, Number(machine.id), String(machine.name),
          req.authUser?.username || 'system',
          `Issued slip ${slipNumber} to ${machine.name}${operatorName ? ` (Operator: ${operatorName})` : ''}`
        );

        if (req.authUser) {
          writeAuditLog(req.authUser, 'MACHINE_SLIP', 'JobOrder', String(order.order_number), `Assigned to ${machine.name} and generated slip ${slipNumber}`);
        }
        return Number(info.lastInsertRowid);
      });

      const slip = buildProductionSlipPayload(getDb(), slipId);
      res.status(201).json({ slip });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ORDER_NOT_FOUND') { res.status(404).json({ error: 'Job order not found' }); return; }
      if (msg === 'MACHINE_NOT_FOUND') { res.status(404).json({ error: 'Selected machine not found' }); return; }
      res.status(500).json({ error: 'Failed to assign machine' });
    }
  });

  // Create Invoice directly from Job Order (with duplicate guard)
  router.post('/job-orders/:id/create-invoice', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid job order ID' }); return; }

    const overrideSchema = z.object({
      invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      discount_amount: z.coerce.number().finite().min(0).optional(),
      tax_amount: z.coerce.number().finite().min(0).optional(),
      notes: z.string().trim().max(1000).optional(),
      items: z
        .array(
          z.object({
            product_id: z.coerce.number().int().positive().nullable().optional(),
            product_name: z.string().trim().min(1),
            description: z.string().trim().default(''),
            quantity: z.coerce.number().finite().positive(),
            unit: z.string().trim().default('pcs'),
            unit_rate: z.coerce.number().finite().min(0),
          })
        )
        .optional(),
    });
    const parsed = overrideSchema.safeParse(req.body || {});
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const invoiceId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT * FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error('ORDER_NOT_FOUND');

        const dup = tx
          .prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`)
          .get(id);
        if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);

        const orderItems = tx.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(id);
        const items =
          parsed.data.items && parsed.data.items.length > 0
            ? parsed.data.items
            : orderItems.map((it) => ({
                product_id: it.product_id ? Number(it.product_id) : null,
                product_name: String(it.product_name),
                description: [it.paper_type, it.gsm, it.paper_size, it.finishing].filter(Boolean).join(' · '),
                quantity: Number(it.quantity),
                unit: String(it.unit || 'pcs'),
                unit_rate: Number(it.unit_rate),
              }));

        const subtotal = items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0);
        const discount = parsed.data.discount_amount ?? Number(order.discount_amount || 0);
        const tax = parsed.data.tax_amount ?? 0;
        const total = Math.max(0, Math.round((subtotal + tax - discount) * 100) / 100);
        const invDate = parsed.data.invoice_date || new Date().toISOString().slice(0, 10);
        const dueDate = parsed.data.due_date || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
        const settings = getSettingsMap();
        const invoiceNumber = nextSequenceForTable('invoices', 'invoice_number', settings.prefix_invoice || 'INV', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            invoiceNumber, Number(order.customer_id), id, invDate, dueDate,
            subtotal, tax, discount, total, deriveInvoiceStatus(total, 0),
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

        // Backfill legacy advance payment rows (created before central sync) without duplicating existing records
        const legacyAdvance = Number(order.advance_received || 0);
        if (legacyAdvance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId: id,
            orderNumber: String(order.order_number),
            customerId: Number(order.customer_id),
            desiredAdvance: legacyAdvance,
            paymentDate: String(order.order_date || invDate),
            method: 'Cash',
            invoiceId: newInvId,
            onlyIfNoPaymentsExist: true,
          });
        }
        linkJobOrderPaymentsToInvoice(tx, id, newInvId);
        recomputeInvoiceAndJobOrder(tx, newInvId, id);

        if (req.authUser) {
          writeAuditLog(req.authUser, 'CREATE', 'Invoice', invoiceNumber, `Generated from ${String(order.order_number)} for ${total}`);
        }
        return newInvId;
      });

      const db = getDb();
      const inv = db
        .prepare(
          `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
        )
        .get(invoiceId);
      const payments = db
        .prepare(
          `SELECT p.*, i.invoice_number, jo.order_number
           FROM payments p
           LEFT JOIN invoices i ON i.id = p.invoice_id
           LEFT JOIN job_orders jo ON jo.id = p.job_order_id
           WHERE p.invoice_id = ?
           ORDER BY p.payment_date ASC, p.id ASC`
        )
        .all(invoiceId);
      res.status(201).json({ invoice: { ...inv, payments } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ORDER_NOT_FOUND') { res.status(404).json({ error: 'Job order not found' }); return; }
      if (msg.startsWith('DUPLICATE:')) {
        res.status(409).json({ error: `Invoice ${msg.split(':')[1]} already exists for this job order. Duplicate invoicing is prevented.` });
        return;
      }
      res.status(500).json({ error: 'Failed to create invoice from job order' });
    }
  });

  // ---------------- MACHINE SLIPS (STRICTLY NO FINANCIAL FIELDS) ----------------
  router.get('/machine-slips/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid slip ID' }); return; }
    const slip = buildProductionSlipPayload(getDb(), id);
    if (!slip) { res.status(404).json({ error: 'Machine slip not found' }); return; }
    res.json({ slip });
  });

  router.post('/machine-slips/:id/reprint', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid slip ID' }); return; }
    const db = getDb();
    const row = db.prepare(`SELECT slip_number FROM machine_slips WHERE id = ?`).get(id);
    if (!row) { res.status(404).json({ error: 'Machine slip not found' }); return; }
    db.prepare(`UPDATE machine_slips SET reprint_count = reprint_count + 1 WHERE id = ?`).run(id);
    if (req.authUser) {
      writeAuditLog(req.authUser, 'REPRINT', 'MachineSlip', String(row.slip_number), 'Reprinted machine production slip');
    }
    res.json({ slip: buildProductionSlipPayload(db, id) });
  });

  router.get('/machines/:id/orders', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid machine ID' }); return; }
    const orders = getDb()
      .prepare(
        `SELECT jo.id, jo.order_number, jo.product_name, jo.quantity, jo.unit, jo.status, jo.priority, jo.order_date, jo.due_date, jo.assigned_operator,
                c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         WHERE jo.machine_id = ?
         ORDER BY jo.due_date ASC, jo.id DESC`
      )
      .all(id);
    res.json({ orders });
  });

  // ---------------- INVOICES ----------------
  router.get('/invoices', requireAnyPermission(['invoices.manage', 'payments.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim();
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: string[] = [];

    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ? OR EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id = i.id AND lower(ii.product_name) LIKE ?))`);
      params.push(like, like, like, like);
    }
    if (status && status !== 'all') {
      conditions.push(`i.status = ?`);
      params.push(status);
    }
    if (from) { conditions.push(`i.invoice_date >= ?`); params.push(from); }
    if (to) { conditions.push(`i.invoice_date <= ?`); params.push(to); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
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
      )
      .all(...params);
    res.json({ invoices: rows });
  });

  router.get('/invoices/:id', requireAnyPermission(['invoices.manage', 'payments.manage', 'reports.view']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }
    const db = getDb();
    const invoice = db
      .prepare(
        `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile, c.address AS customer_address,
                jo.order_number
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.id = ?`
      )
      .get(id);
    if (!invoice) { res.status(404).json({ error: 'Invoice not found' }); return; }
    const items = db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
    const linkedJobOrderId = invoice.job_order_id ? Number(invoice.job_order_id) : null;
    const payments = linkedJobOrderId
      ? db
          .prepare(
            `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
             ORDER BY p.payment_date ASC, p.id ASC`
          )
          .all(id, linkedJobOrderId)
      : db
          .prepare(
            `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ?
             ORDER BY p.payment_date ASC, p.id ASC`
          )
          .all(id);
    const advanceAmount = Math.round(
      payments
        .filter((p) => String(p.payment_type || 'Payment') === 'Advance')
        .reduce((s, p) => s + Number(p.amount || 0), 0) * 100
    ) / 100;
    const computedPaid = Math.round(payments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
    const paidAmount = payments.length > 0 ? computedPaid : Number(invoice.paid_amount ?? 0);
    res.json({
      invoice: {
        ...invoice,
        paid_amount: paidAmount,
        advance_amount: advanceAmount,
        items,
        payments,
      },
      items,
      payments,
    });
  });

  router.post('/invoices', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        if (parsed.data.job_order_id) {
          const jo = tx.prepare(`SELECT id FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id);
          if (!jo) throw new Error('JOB_ORDER_NOT_FOUND');
          const dup = tx
            .prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`)
            .get(parsed.data.job_order_id);
          if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);
        }

        const items = parsed.data.items || [];
        const subtotal =
          items.length > 0
            ? items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0)
            : Number(parsed.data.subtotal || 0);
        if (items.length === 0 && subtotal <= 0) {
          throw new Error('EMPTY_INVOICE');
        }
        const total = Math.max(0, Math.round((subtotal + parsed.data.tax_amount - parsed.data.discount_amount) * 100) / 100);
        const settings = getSettingsMap();
        const invoiceNumber = nextSequenceForTable('invoices', 'invoice_number', settings.prefix_invoice || 'INV', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            invoiceNumber, parsed.data.customer_id, parsed.data.job_order_id ?? null,
            parsed.data.invoice_date, parsed.data.due_date, subtotal, parsed.data.tax_amount,
            parsed.data.discount_amount, total, deriveInvoiceStatus(total, 0), parsed.data.notes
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
          `).run(newId, parsed.data.notes || 'Commercial Printing Services', '', subtotal, subtotal);
        }

        if (parsed.data.job_order_id) {
          const jo = tx
            .prepare(`SELECT id, order_number, customer_id, order_date, advance_received FROM job_orders WHERE id = ?`)
            .get(parsed.data.job_order_id);
          if (jo && Number(jo.advance_received || 0) > 0) {
            syncJobOrderAdvancePayment(tx, {
              jobOrderId: Number(jo.id),
              orderNumber: String(jo.order_number),
              customerId: Number(jo.customer_id),
              desiredAdvance: Number(jo.advance_received),
              paymentDate: String(jo.order_date || parsed.data.invoice_date),
              method: 'Cash',
              invoiceId: newId,
              onlyIfNoPaymentsExist: true,
            });
          }
          linkJobOrderPaymentsToInvoice(tx, parsed.data.job_order_id, newId);
          recomputeInvoiceAndJobOrder(tx, newId, parsed.data.job_order_id);
        }

        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Invoice', invoiceNumber, `Issued invoice to ${cust.name} for ${total}`);
        return newId;
      });

      const created = getDb()
        .prepare(
          `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
        )
        .get(createdId);
      res.status(201).json({ invoice: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Customer not found' }); return; }
      if (msg === 'JOB_ORDER_NOT_FOUND') { res.status(404).json({ error: 'Linked job order not found' }); return; }
      if (msg === 'EMPTY_INVOICE') { res.status(400).json({ error: 'Add at least one invoice line item or a positive subtotal.' }); return; }
      if (msg.startsWith('DUPLICATE:')) {
        res.status(409).json({ error: `Invoice ${msg.split(':')[1]} already exists for this job order.` });
        return;
      }
      if (msg.includes('FOREIGN KEY')) { res.status(400).json({ error: 'Referenced product or customer does not exist.' }); return; }
      res.status(500).json({ error: 'Failed to issue invoice' });
    }
  });

  router.patch('/invoices/:id/status', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }
    const parsed = invoiceStatusSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const db = getDb();
    const inv = db.prepare(`SELECT invoice_number, paid_amount FROM invoices WHERE id = ?`).get(id);
    if (!inv) { res.status(404).json({ error: 'Invoice not found' }); return; }
    if (parsed.data.status === 'Cancelled' && Number(inv.paid_amount) > 0) {
      res.status(409).json({ error: 'Cannot cancel an invoice that already has recorded payments. Record a Credit Adjustment in Customer Ledger instead.' });
      return;
    }

    db.prepare(`UPDATE invoices SET status = ?, notes = CASE WHEN ? != '' THEN notes || ' | ' || ? ELSE notes END, updated_at = datetime('now') WHERE id = ?`).run(
      parsed.data.status, parsed.data.notes, parsed.data.notes, id
    );
    if (req.authUser) writeAuditLog(req.authUser, 'STATUS', 'Invoice', String(inv.invoice_number), `Invoice marked ${parsed.data.status}`);
    res.json({ ok: true });
  });

  router.put('/invoices/:id', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    if (parsed.data.due_date < parsed.data.invoice_date) {
      res.status(400).json({ error: 'Due date cannot be earlier than invoice date.' });
      return;
    }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT * FROM invoices WHERE id = ?`).get(id);
        if (!existing) throw new Error('INVOICE_NOT_FOUND');
        if (String(existing.status) === 'Cancelled') throw new Error('INVOICE_CANCELLED');

        const oldCustomerId = Number(existing.customer_id);
        const linkedJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        const items = parsed.data.items || [];
        const subtotal =
          items.length > 0
            ? Math.round(items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100) / 100
            : Math.round(Number(parsed.data.subtotal || 0) * 100) / 100;
        if (items.length === 0 && subtotal <= 0) {
          throw new Error('EMPTY_INVOICE');
        }

        const taxAmount = Math.round(Number(parsed.data.tax_amount || 0) * 100) / 100;
        const discountAmount = Math.round(Number(parsed.data.discount_amount || 0) * 100) / 100;
        const total = Math.max(0, Math.round((subtotal + taxAmount - discountAmount) * 100) / 100);

        const linkedPayments = linkedJobOrderId
          ? tx
              .prepare(
                `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
              )
              .all(id, linkedJobOrderId)
          : tx
              .prepare(
                `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ?`
              )
              .all(id);

        const paymentsSum = Math.round(linkedPayments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
        const existingPaid = linkedPayments.length > 0 ? paymentsSum : Math.round(Number(existing.paid_amount || 0) * 100) / 100;

        if (total + 0.009 < existingPaid) {
          throw new Error(`TOTAL_BELOW_PAID:${existingPaid}:${total}`);
        }

        // Preserve invoice_number and job_order_id relationship; update editable fields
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

        // Replace invoice line items atomically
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
              it.unit || 'pcs',
              it.unit_rate,
              calculateJobOrderTotal(it.quantity, it.unit_rate)
            );
          }
        } else {
          tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
            VALUES (?, NULL, ?, ?, 1, 'job', ?, ?)
          `).run(id, parsed.data.notes || 'Commercial Printing Services', '', subtotal, subtotal);
        }

        // Keep linked payment customer_id synchronized if customer changed (prevents split ledger entries)
        if (parsed.data.customer_id !== oldCustomerId && linkedPayments.length > 0) {
          const updPayCust = tx.prepare(`UPDATE payments SET customer_id = ? WHERE id = ?`);
          for (const p of linkedPayments) {
            updPayCust.run(parsed.data.customer_id, Number(p.id));
          }
        }

        // Sync linked Job Order header financials, customer & due date (preserving technical specs & machine slips)
        if (linkedJobOrderId) {
          const jo = tx.prepare(`SELECT id FROM job_orders WHERE id = ?`).get(linkedJobOrderId);
          if (jo) {
            const firstItem = items[0];
            const summaryProduct = firstItem
              ? (items.length > 1 ? `${firstItem.product_name} (+${items.length - 1} more)` : firstItem.product_name)
              : (parsed.data.notes || 'Commercial Printing Services');
            const totalQty = items.length > 0
              ? Math.max(1, Math.round(items.reduce((s, it) => s + Number(it.quantity || 0), 0)))
              : 1;
            const firstRate = firstItem ? Number(firstItem.unit_rate || 0) : subtotal;
            const firstUnit = firstItem ? (firstItem.unit || 'pcs') : 'job';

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
          // Preserve legacy paid_amount if no rows exist in central payments table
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
            'UPDATE',
            'Invoice',
            String(existing.invoice_number),
            `Updated invoice (${cust.name}): total ${existing.total_amount} → ${total}, ${items.length || 1} item(s)`
          );
        }

        const refreshed = tx
          .prepare(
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
          )
          .get(id);
        const refreshedItems = tx.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
        const refreshedPayments = linkedJobOrderId
          ? tx
              .prepare(
                `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
                 ORDER BY p.payment_date ASC, p.id ASC`
              )
              .all(id, linkedJobOrderId)
          : tx
              .prepare(
                `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ?
                 ORDER BY p.payment_date ASC, p.id ASC`
              )
              .all(id);

        return { invoice: { ...refreshed, items: refreshedItems, payments: refreshedPayments }, items: refreshedItems, payments: refreshedPayments };
      });

      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Invoice not found' }); return; }
      if (msg === 'INVOICE_CANCELLED') { res.status(409).json({ error: 'Cancelled invoices cannot be edited. Create a new invoice instead.' }); return; }
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Selected customer does not exist.' }); return; }
      if (msg === 'EMPTY_INVOICE') { res.status(400).json({ error: 'Add at least one invoice line item or a positive subtotal.' }); return; }
      if (msg.startsWith('TOTAL_BELOW_PAID:')) {
        const [, paidStr, totalStr] = msg.split(':');
        res.status(409).json({
          error: `Invoice total (${totalStr}) cannot be less than already received payments (${paidStr}). Preserve or adjust linked payment records first.`,
        });
        return;
      }
      if (msg.includes('FOREIGN KEY')) { res.status(400).json({ error: 'Referenced product or customer does not exist.' }); return; }
      res.status(500).json({ error: 'Failed to update invoice' });
    }
  });

  router.delete('/invoices/:id', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }

    try {
      const result = withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, invoice_number, job_order_id, paid_amount, total_amount, status FROM invoices WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('INVOICE_NOT_FOUND');

        const linkedJoId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const payRow = linkedJoId
          ? tx
              .prepare(
                `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
              )
              .get(id, linkedJoId)
          : tx
              .prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?`)
              .get(id);

        const paymentCount = Number(payRow?.c ?? 0);
        const paidTotal = Math.max(Number(payRow?.total ?? 0), Number(existing.paid_amount ?? 0));
        if (paymentCount > 0 || paidTotal > 0) {
          throw new Error(`HAS_PAYMENTS:${paymentCount}:${Math.round(paidTotal * 100) / 100}`);
        }

        // Delete invoice and cascade invoice_items ONLY. Job Orders and payment history remain intact.
        tx.prepare(`DELETE FROM invoices WHERE id = ?`).run(id);

        if (linkedJoId) {
          recomputeInvoiceAndJobOrder(tx, null, linkedJoId);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'Invoice',
            String(existing.invoice_number),
            `Deleted unpaid invoice (total ${existing.total_amount})${linkedJoId ? '; linked Job Order preserved' : ''}`
          );
        }

        return {
          deleted: true,
          invoice_number: String(existing.invoice_number),
          unlinked_job_order_id: linkedJoId,
        };
      });

      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Invoice not found' }); return; }
      if (msg.startsWith('HAS_PAYMENTS:')) {
        const [, countStr, amountStr] = msg.split(':');
        const cnt = Number(countStr) || 0;
        const label = cnt > 0 ? `${cnt} linked payment receipt(s) totaling ${amountStr}` : `recorded paid amount of ${amountStr}`;
        res.status(409).json({
          error: `Cannot safely delete this invoice because it has ${label}. Advance and received payments must be preserved. Adjust or remove the linked payments first if this invoice needs to be deleted.`,
          code: 'INVOICE_HAS_PAYMENTS',
          payment_count: cnt,
          paid_amount: Number(amountStr) || 0,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to delete invoice' });
    }
  });

  // ---------------- PAYMENT METHODS (configurable) ----------------
  router.get('/payment-methods', (_req: Request, res: Response) => {
    const methods = getDb().prepare(`SELECT * FROM payment_methods WHERE is_active = 1 ORDER BY id ASC`).all();
    res.json({ methods });
  });

  router.post('/payment-methods', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const parsed = paymentMethodSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const info = getDb().prepare(`INSERT INTO payment_methods (name, is_active) VALUES (?, 1)`).run(parsed.data.name);
      res.status(201).json({ method: getDb().prepare(`SELECT * FROM payment_methods WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: 'Payment method already exists.' });
    }
  });

  // ---------------- PAYMENTS ----------------
  router.get('/payments', requireAnyPermission(['payments.manage', 'invoices.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const params: string[] = [];
    let where = '';
    if (search) {
      const like = `%${search}%`;
      where = `WHERE lower(p.receipt_number) LIKE ? OR lower(c.name) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(COALESCE(i.invoice_number, '')) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ?`;
      params.push(like, like, like, like, like);
    }
    const rows = db
      .prepare(
        `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                i.invoice_number, jo.order_number
         FROM payments p
         JOIN customers c ON c.id = p.customer_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN job_orders jo ON jo.id = p.job_order_id
         ${where}
         ORDER BY p.payment_date DESC, p.id DESC`
      )
      .all(...params);
    res.json({ payments: rows });
  });

  router.post('/payments', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        let effectiveInvoiceId: number | null = parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null;
        let effectiveJobOrderId: number | null = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;

        if (effectiveInvoiceId) {
          const linkedInvoice = tx
            .prepare(`SELECT id, job_order_id, total_amount, paid_amount, status FROM invoices WHERE id = ? AND customer_id = ?`)
            .get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error('INVOICE_NOT_FOUND');
          if (String(linkedInvoice.status) === 'Cancelled') throw new Error('INVOICE_CANCELLED');
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }

        if (effectiveJobOrderId) {
          const linkedJo = tx
            .prepare(`SELECT id, order_number FROM job_orders WHERE id = ? AND customer_id = ?`)
            .get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error('JOB_ORDER_NOT_FOUND');
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }

        const paymentType = parsed.data.payment_type || (effectiveJobOrderId && !effectiveInvoiceId ? 'Advance' : 'Payment');
        const settings = getSettingsMap();
        const receiptNumber = nextSequenceForTable('payments', 'receipt_number', settings.prefix_payment || 'REC', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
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
          writeAuditLog(req.authUser, 'CREATE', 'Payment', receiptNumber, `Recorded ${parsed.data.method} ${paymentType.toLowerCase()} of ${parsed.data.amount} from ${cust.name}`);
        }

        return tx
          .prepare(
            `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
          )
          .get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ payment: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Selected customer does not exist' }); return; }
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Selected invoice does not belong to this customer' }); return; }
      if (msg === 'JOB_ORDER_NOT_FOUND') { res.status(404).json({ error: 'Selected job order does not belong to this customer' }); return; }
      if (msg === 'INVOICE_CANCELLED') { res.status(409).json({ error: 'Cannot record payment against a cancelled invoice' }); return; }
      res.status(500).json({ error: 'Failed to record payment' });
    }
  });

  router.put('/payments/:id', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid payment ID' }); return; }
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount FROM payments WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PAYMENT_NOT_FOUND');

        const oldCustomerId = Number(existing.customer_id);
        const oldInvoiceId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const oldJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const oldPaymentType = String(existing.payment_type || 'Payment');

        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        let effectiveInvoiceId: number | null =
          parsed.data.invoice_id !== undefined
            ? (parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null)
            : (parsed.data.customer_id === oldCustomerId ? oldInvoiceId : null);

        let effectiveJobOrderId: number | null;
        if (parsed.data.job_order_id !== undefined) {
          effectiveJobOrderId = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;
        } else if (parsed.data.invoice_id !== undefined && effectiveInvoiceId !== oldInvoiceId) {
          effectiveJobOrderId = null;
        } else if (parsed.data.customer_id !== oldCustomerId) {
          effectiveJobOrderId = null;
        } else {
          effectiveJobOrderId = oldJobOrderId;
        }

        if (effectiveInvoiceId) {
          const linkedInvoice = tx
            .prepare(`SELECT id, job_order_id, status FROM invoices WHERE id = ? AND customer_id = ?`)
            .get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error('INVOICE_NOT_FOUND');
          if (String(linkedInvoice.status) === 'Cancelled') throw new Error('INVOICE_CANCELLED');
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }

        if (effectiveJobOrderId) {
          const linkedJo = tx
            .prepare(`SELECT id FROM job_orders WHERE id = ? AND customer_id = ?`)
            .get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error('JOB_ORDER_NOT_FOUND');
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }

        const nextPaymentType =
          parsed.data.payment_type ||
          (effectiveJobOrderId && !effectiveInvoiceId ? 'Advance' : oldPaymentType);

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

        // Recompute old links first (if changed), then new links so every affected balance stays exact
        if (oldInvoiceId !== effectiveInvoiceId || oldJobOrderId !== effectiveJobOrderId) {
          recomputeInvoiceAndJobOrder(tx, oldInvoiceId, oldJobOrderId);
        }
        recomputeInvoiceAndJobOrder(tx, effectiveInvoiceId, effectiveJobOrderId);

        const syncJobAdvance = (joId: number) => {
          const advRow = tx
            .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`)
            .get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        };
        if (oldJobOrderId && (oldPaymentType === 'Advance' || nextPaymentType === 'Advance')) {
          syncJobAdvance(oldJobOrderId);
        }
        if (effectiveJobOrderId && effectiveJobOrderId !== oldJobOrderId && nextPaymentType === 'Advance') {
          syncJobAdvance(effectiveJobOrderId);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'UPDATE',
            'Payment',
            String(existing.receipt_number),
            `Updated ${parsed.data.method} ${nextPaymentType.toLowerCase()} from ${existing.amount} to ${parsed.data.amount} (${cust.name})`
          );
        }

        return tx
          .prepare(
            `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
          )
          .get(id);
      });
      res.json({ payment: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PAYMENT_NOT_FOUND') { res.status(404).json({ error: 'Payment record not found' }); return; }
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Selected customer does not exist' }); return; }
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Selected invoice does not belong to this customer' }); return; }
      if (msg === 'JOB_ORDER_NOT_FOUND') { res.status(404).json({ error: 'Selected job order does not belong to this customer' }); return; }
      if (msg === 'INVOICE_CANCELLED') { res.status(409).json({ error: 'Cannot link payment to a cancelled invoice' }); return; }
      res.status(500).json({ error: 'Failed to update payment' });
    }
  });

  router.delete('/payments/:id', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid payment ID' }); return; }

    try {
      withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount, method FROM payments WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PAYMENT_NOT_FOUND');

        const invId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const joId = existing.job_order_id ? Number(existing.job_order_id) : null;

        tx.prepare(`DELETE FROM payments WHERE id = ?`).run(id);
        recomputeInvoiceAndJobOrder(tx, invId, joId);

        if (joId && String(existing.payment_type || '') === 'Advance') {
          const advRow = tx
            .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`)
            .get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'Payment',
            String(existing.receipt_number),
            `Deleted ${existing.method} ${String(existing.payment_type || 'Payment').toLowerCase()} of ${existing.amount}`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYMENT_NOT_FOUND') {
        res.status(404).json({ error: 'Payment record not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to delete payment' });
    }
  });

  // ---------------- EXPENSES & CATEGORIES ----------------
  router.get('/expense-categories', (_req: Request, res: Response) => {
    res.json({ categories: getDb().prepare(`SELECT * FROM expense_categories WHERE is_active = 1 ORDER BY name ASC`).all() });
  });

  router.post('/expense-categories', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = expenseCategorySchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const info = getDb().prepare(`INSERT INTO expense_categories (name, description) VALUES (?, ?)`).run(parsed.data.name, parsed.data.description);
      res.status(201).json({ category: getDb().prepare(`SELECT * FROM expense_categories WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: 'Expense category already exists.' });
    }
  });

  router.get('/expenses', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const category = String(req.query.category || 'all').trim();
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: string[] = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(expense_number) LIKE ? OR lower(title) LIKE ? OR lower(vendor) LIKE ? OR lower(category) LIKE ?)`);
      params.push(like, like, like, like);
    }
    if (category && category !== 'all') { conditions.push(`category = ?`); params.push(category); }
    if (from) { conditions.push(`expense_date >= ?`); params.push(from); }
    if (to) { conditions.push(`expense_date <= ?`); params.push(to); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const expenses = db.prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`).all(...params);
    const monthly_summary = db
      .prepare(`SELECT substr(expense_date, 1, 7) AS month, COUNT(*) AS count, SUM(amount) AS total FROM expenses GROUP BY month ORDER BY month DESC LIMIT 12`)
      .all();
    res.json({ expenses, monthly_summary });
  });

  router.post('/expenses', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const expense = withTransaction((tx) => {
        const settings = getSettingsMap();
        const expNo = nextSequenceForTable('expenses', 'expense_number', settings.prefix_expense || 'EXP', 4, tx);
        const info = tx
          .prepare(
            `INSERT INTO expenses (expense_number, category, title, vendor, amount, payment_method, expense_date, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(expNo, parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes);
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Expense', expNo, `Recorded expense: ${parsed.data.title} (${parsed.data.amount})`);
        return tx.prepare(`SELECT * FROM expenses WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ expense });
    } catch {
      res.status(500).json({ error: 'Failed to create expense.' });
    }
  });

  router.put('/expenses/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid expense ID' }); return; }
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT expense_number FROM expenses WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Expense not found' }); return; }
    db.prepare(
      `UPDATE expenses SET category = ?, title = ?, vendor = ?, amount = ?, payment_method = ?, expense_date = ?, notes = ? WHERE id = ?`
    ).run(parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes, id);
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Expense', String(existing.expense_number), `Updated expense: ${parsed.data.title}`);
    res.json({ expense: db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id) });
  });

  router.delete('/expenses/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid expense ID' }); return; }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT expense_number, title, amount FROM expenses WHERE id = ?`).get(id);
        if (!existing) throw new Error('EXPENSE_NOT_FOUND');
        tx.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'Expense',
            String(existing.expense_number),
            `Deleted expense: ${existing.title} (${existing.amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'EXPENSE_NOT_FOUND') {
        res.status(404).json({ error: 'Expense not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to delete expense' });
    }
  });

  // ---------------- SUPPLIERS, PURCHASES & LEDGER ----------------
  router.get('/suppliers', requireAnyPermission(['expenses.manage', 'reports.view']), (_req: Request, res: Response) => {
    const rows = getDb()
      .prepare(
        `SELECT s.*,
                COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE pu.supplier_id = s.id AND pu.status != 'Cancelled'), 0) AS total_purchased,
                COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS total_paid,
                (SELECT COUNT(*) FROM purchases pu WHERE pu.supplier_id = s.id) AS purchases_count,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payments_count
         FROM suppliers s
         ORDER BY s.id DESC`
      )
      .all()
      .map((s) => ({
        ...s,
        total_purchased: Number(s.total_purchased ?? 0),
        total_paid: Number(s.total_paid ?? 0),
        purchases_count: Number(s.purchases_count ?? 0),
        payments_count: Number(s.payments_count ?? 0),
        pending_payable: calculatePendingBalance(Number(s.opening_balance ?? 0), Number(s.total_purchased ?? 0), Number(s.total_paid ?? 0)),
      }));
    res.json({ suppliers: rows });
  });

  router.post('/suppliers', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const supplier = withTransaction((tx) => {
        const code = nextSequenceForTable('suppliers', 'supplier_code', 'SUP', 3, tx);
        const info = tx
          .prepare(
            `INSERT INTO suppliers (supplier_code, name, company_name, phone, category, address, opening_balance, notes, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(code, parsed.data.name, parsed.data.company_name, parsed.data.phone, parsed.data.category, parsed.data.address, parsed.data.opening_balance, parsed.data.notes, parsed.data.is_active);
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Supplier', code, `Added supplier ${parsed.data.company_name || parsed.data.name}`);
        return tx.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ supplier });
    } catch {
      res.status(500).json({ error: 'Failed to create supplier.' });
    }
  });

  router.put('/suppliers/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const supplier = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error('SUPPLIER_NOT_FOUND');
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
          writeAuditLog(req.authUser, 'UPDATE', 'Supplier', String(existing.supplier_code), `Updated supplier ${parsed.data.company_name || parsed.data.name}`);
        }
        const row = tx
          .prepare(
            `SELECT s.*,
                    COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE pu.supplier_id = s.id AND pu.status != 'Cancelled'), 0) AS total_purchased,
                    COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS total_paid,
                    (SELECT COUNT(*) FROM purchases pu WHERE pu.supplier_id = s.id) AS purchases_count,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payments_count
             FROM suppliers s WHERE s.id = ?`
          )
          .get(id);
        return row
          ? {
              ...row,
              total_purchased: Number(row.total_purchased ?? 0),
              total_paid: Number(row.total_paid ?? 0),
              purchases_count: Number(row.purchases_count ?? 0),
              payments_count: Number(row.payments_count ?? 0),
              pending_payable: calculatePendingBalance(Number(row.opening_balance ?? 0), Number(row.total_purchased ?? 0), Number(row.total_paid ?? 0)),
            }
          : null;
      });
      res.json({ supplier });
    } catch (err) {
      if (err instanceof Error && err.message === 'SUPPLIER_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to update supplier.' });
    }
  });

  router.delete('/suppliers/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error('SUPPLIER_NOT_FOUND');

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
          writeAuditLog(req.authUser, 'DELETE', 'Supplier', String(existing.supplier_code), `Deleted supplier ${existing.company_name || existing.name}`);
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      if (msg.startsWith('SUPPLIER_HAS_TRANSACTIONS:')) {
        const [, puCount, pyCount] = msg.split(':');
        res.status(409).json({
          error: `Cannot delete this supplier because it has ${puCount} purchase order(s) and ${pyCount} supplier payment(s). Preserve financial history by marking the supplier Inactive instead.`,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to delete supplier.' });
    }
  });

  router.get('/suppliers/:id/ledger', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    const db = getDb();
    const supplier = db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(id);
    if (!supplier) { res.status(404).json({ error: 'Supplier not found' }); return; }
    const purchases = db.prepare(`SELECT * FROM purchases WHERE supplier_id = ? ORDER BY purchase_date DESC, id DESC`).all(id);
    const payments = db
      .prepare(
        `SELECT sp.*, pu.purchase_number
         FROM supplier_payments sp LEFT JOIN purchases pu ON pu.id = sp.purchase_id
         WHERE sp.supplier_id = ? ORDER BY sp.payment_date DESC, sp.id DESC`
      )
      .all(id);

    const ledger = buildSupplierLedger(
      Number(supplier.opening_balance ?? 0),
      String(supplier.created_at),
      purchases.map((p) => ({
        id: Number(p.id), purchase_number: String(p.purchase_number), purchase_date: String(p.purchase_date),
        item_description: String(p.item_description), total_amount: Number(p.total_amount), status: String(p.status),
      })),
      payments.map((p) => ({
        id: Number(p.id), payment_number: String(p.payment_number), payment_date: String(p.payment_date),
        amount: Number(p.amount), method: String(p.method), reference_no: String(p.reference_no || ''),
      }))
    );

    const totalPurchased = purchases.filter((p) => String(p.status) !== 'Cancelled').reduce((s, p) => s + Number(p.total_amount ?? 0), 0);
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
        pending_payable: calculatePendingBalance(Number(supplier.opening_balance ?? 0), totalPurchased, totalPaid),
      },
    });
  });

  router.get('/purchases', requireAnyPermission(['expenses.manage', 'reports.view']), (_req: Request, res: Response) => {
    const rows = getDb()
      .prepare(
        `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
         FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id
         ORDER BY pu.purchase_date DESC, pu.id DESC`
      )
      .all()
      .map((pu) => ({
        ...pu,
        linked_payments_count: Number(pu.linked_payments_count ?? 0),
      }));
    res.json({ purchases: rows });
  });

  router.post('/purchases', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = purchaseSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const puId = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error('SUPPLIER_NOT_FOUND');

        const settings = getSettingsMap();
        const poNo = nextSequenceForTable('purchases', 'purchase_number', settings.prefix_purchase || 'PO', 4, tx);
        const total = calculateJobOrderTotal(parsed.data.quantity, parsed.data.unit_cost);
        const paid = Math.min(total, Math.max(0, parsed.data.paid_amount));
        const remaining = Math.round((total - paid) * 100) / 100;

        const info = tx
          .prepare(
            `INSERT INTO purchases (purchase_number, supplier_id, item_description, quantity, unit_cost, total_amount, paid_amount, remaining_amount, purchase_date, status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(poNo, parsed.data.supplier_id, parsed.data.item_description, parsed.data.quantity, parsed.data.unit_cost, total, paid, remaining, parsed.data.purchase_date, parsed.data.status, parsed.data.notes);
        const newPuId = Number(info.lastInsertRowid);

        if (paid > 0) {
          const spyNo = nextSequenceForTable('supplier_payments', 'payment_number', settings.prefix_supplier_payment || 'SPY', 4, tx);
          tx.prepare(
            `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, '', ?)`
          ).run(spyNo, parsed.data.supplier_id, newPuId, parsed.data.purchase_date, paid, parsed.data.payment_method, `Initial payment for ${poNo}`);
        }

        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Purchase', poNo, `Purchased ${parsed.data.item_description} (${total})`);
        return newPuId;
      });
      res.status(201).json({
        purchase: getDb()
          .prepare(
            `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
             FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
          )
          .get(puId),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'SUPPLIER_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to create purchase' });
    }
  });

  router.put('/purchases/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid purchase ID' }); return; }
    const parsed = purchaseUpdateSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, purchase_number, supplier_id, total_amount, paid_amount, status FROM purchases WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PURCHASE_NOT_FOUND');

        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error('SUPPLIER_NOT_FOUND');

        const payStats = tx
          .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_paid FROM supplier_payments WHERE purchase_id = ?`)
          .get(id);
        const linkedCount = Number(payStats?.cnt ?? 0);
        const linkedPaid = Math.round(Number(payStats?.total_paid ?? 0) * 100) / 100;
        const effectivePaid = linkedCount > 0 ? linkedPaid : Math.round(Number(existing.paid_amount ?? 0) * 100) / 100;

        if (linkedCount > 0 && parsed.data.supplier_id !== Number(existing.supplier_id)) {
          throw new Error('SUPPLIER_CHANGE_BLOCKED');
        }
        if (parsed.data.status === 'Cancelled' && effectivePaid > 0) {
          throw new Error('CANCEL_WITH_PAYMENTS');
        }

        const total = calculateJobOrderTotal(parsed.data.quantity, parsed.data.unit_cost);
        if (parsed.data.status !== 'Cancelled' && total < effectivePaid) {
          throw new Error(`TOTAL_BELOW_PAID:${effectivePaid}`);
        }

        const remaining =
          parsed.data.status === 'Cancelled'
            ? 0
            : Math.max(0, Math.round((total - effectivePaid) * 100) / 100);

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
            'UPDATE',
            'Purchase',
            String(existing.purchase_number),
            `Updated purchase ${parsed.data.item_description} (${existing.total_amount} -> ${total})`
          );
        }

        return tx
          .prepare(
            `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
             FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
          )
          .get(id);
      });
      res.json({ purchase: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PURCHASE_NOT_FOUND') { res.status(404).json({ error: 'Purchase order not found' }); return; }
      if (msg === 'SUPPLIER_NOT_FOUND') { res.status(404).json({ error: 'Supplier not found' }); return; }
      if (msg === 'SUPPLIER_CHANGE_BLOCKED') {
        res.status(409).json({ error: 'Cannot change the supplier for this purchase because it already has linked supplier payment(s).' });
        return;
      }
      if (msg === 'CANCEL_WITH_PAYMENTS') {
        res.status(409).json({ error: 'Cannot cancel a purchase order that already has linked supplier payments.' });
        return;
      }
      if (msg.startsWith('TOTAL_BELOW_PAID:')) {
        const paidVal = msg.split(':')[1];
        res.status(409).json({ error: `Purchase total cannot be less than the already paid amount (${paidVal}).` });
        return;
      }
      res.status(500).json({ error: 'Failed to update purchase' });
    }
  });

  router.delete('/purchases/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid purchase ID' }); return; }

    try {
      withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, purchase_number, item_description, total_amount, paid_amount FROM purchases WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PURCHASE_NOT_FOUND');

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
            'DELETE',
            'Purchase',
            String(existing.purchase_number),
            `Deleted purchase ${existing.item_description} (${existing.total_amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PURCHASE_NOT_FOUND') { res.status(404).json({ error: 'Purchase order not found' }); return; }
      if (msg.startsWith('PURCHASE_HAS_PAYMENTS:')) {
        const [, poNo, cnt] = msg.split(':');
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it has ${cnt} linked supplier payment(s). Preserve payment history to keep supplier balances accurate.`,
        });
        return;
      }
      if (msg.startsWith('PURCHASE_HAS_PAID_AMOUNT:')) {
        const [, poNo, amt] = msg.split(':');
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it records a paid amount of ${amt}.`,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to delete purchase' });
    }
  });

  router.post('/supplier-payments', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = supplierPaymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const paymentId = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error('SUPPLIER_NOT_FOUND');

        let linkedPurchase: { id: number; total_amount: number; paid_amount: number; status: string } | undefined;
        if (parsed.data.purchase_id) {
          linkedPurchase = tx
            .prepare(`SELECT id, total_amount, paid_amount, status FROM purchases WHERE id = ? AND supplier_id = ?`)
            .get(parsed.data.purchase_id, parsed.data.supplier_id) as typeof linkedPurchase;
          if (!linkedPurchase) throw new Error('PURCHASE_NOT_FOUND');
          if (String(linkedPurchase.status) === 'Cancelled') throw new Error('PURCHASE_CANCELLED');
        }

        const settings = getSettingsMap();
        const spyNo = nextSequenceForTable('supplier_payments', 'payment_number', settings.prefix_supplier_payment || 'SPY', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(spyNo, parsed.data.supplier_id, parsed.data.purchase_id ?? null, parsed.data.payment_date, parsed.data.amount, parsed.data.method, parsed.data.reference_no, parsed.data.notes);

        if (linkedPurchase) {
          const newPaid = Math.round((Number(linkedPurchase.paid_amount) + parsed.data.amount) * 100) / 100;
          const newRem = Math.max(0, Math.round((Number(linkedPurchase.total_amount) - newPaid) * 100) / 100);
          tx.prepare(`UPDATE purchases SET paid_amount = ?, remaining_amount = ? WHERE id = ?`).run(newPaid, newRem, Number(linkedPurchase.id));
        }
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'SupplierPayment', spyNo, `Paid ${parsed.data.amount} to ${sup.name}`);
        return Number(info.lastInsertRowid);
      });
      res.status(201).json({ payment: getDb().prepare(`SELECT * FROM supplier_payments WHERE id = ?`).get(paymentId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') { res.status(404).json({ error: 'Supplier not found' }); return; }
      if (msg === 'PURCHASE_NOT_FOUND') { res.status(404).json({ error: 'Selected purchase order does not belong to this supplier' }); return; }
      if (msg === 'PURCHASE_CANCELLED') { res.status(409).json({ error: 'Cannot record payment against a cancelled purchase order' }); return; }
      res.status(500).json({ error: 'Failed to record supplier payment' });
    }
  });

  // ---------------- EMPLOYEES & SALARIES (RBAC-PROTECTED) ----------------
  router.get('/employees', (req: Request, res: Response) => {
    const perms = req.authUser?.permissions || [];
    const canSeeSalary =
      req.authUser?.role_name === 'Administrator' ||
      perms.includes('employees.manage') ||
      perms.includes('salaries.view');
    const rows = getDb()
      .prepare(`SELECT * FROM employees ORDER BY id DESC`)
      .all()
      .map((emp) =>
        canSeeSalary
          ? emp
          : { ...emp, monthly_salary: 0, salary_restricted: true }
      );
    res.json({ employees: rows });
  });

  router.get('/employees/:id/history', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!employee) { res.status(404).json({ error: 'Employee not found' }); return; }
    const salaries = db
      .prepare(`SELECT * FROM salary_payments WHERE employee_id = ? ORDER BY payment_date DESC, id DESC`)
      .all(id);
    res.json({ employee, salaries });
  });

  router.post('/employees', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const employee = withTransaction((tx) => {
        const code = nextSequenceForTable('employees', 'employee_code', 'EMP', 3, tx);
        const info = tx
          .prepare(
            `INSERT INTO employees (employee_code, full_name, designation, department, phone, address, monthly_salary, salary_type, emergency_contact, notes, joining_date, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            code, parsed.data.full_name, parsed.data.designation, parsed.data.department,
            parsed.data.phone, parsed.data.address, parsed.data.monthly_salary, parsed.data.salary_type,
            parsed.data.emergency_contact, parsed.data.notes, parsed.data.joining_date, parsed.data.is_active
          );
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Employee', code, `Added employee ${parsed.data.full_name}`);
        return tx.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ employee });
    } catch {
      res.status(500).json({ error: 'Failed to create employee.' });
    }
  });

  router.put('/employees/:id', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT employee_code FROM employees WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }
    db.prepare(
      `UPDATE employees
       SET full_name = ?, designation = ?, department = ?, phone = ?, address = ?,
           monthly_salary = ?, salary_type = ?, emergency_contact = ?, notes = ?,
           joining_date = ?, is_active = ?
       WHERE id = ?`
    ).run(
      parsed.data.full_name, parsed.data.designation, parsed.data.department, parsed.data.phone,
      parsed.data.address, parsed.data.monthly_salary, parsed.data.salary_type, parsed.data.emergency_contact,
      parsed.data.notes, parsed.data.joining_date, parsed.data.is_active, id
    );
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Employee', String(existing.employee_code), `Updated employee ${parsed.data.full_name}`);
    res.json({ employee: db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) });
  });

  router.get('/salaries', requirePermission('salaries.view'), (_req: Request, res: Response) => {
    const rows = getDb()
      .prepare(
        `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
         FROM salary_payments sp
         JOIN employees e ON e.id = sp.employee_id
         ORDER BY sp.payment_date DESC, sp.id DESC`
      )
      .all();
    res.json({ salaries: rows });
  });

  router.post('/salaries', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const parsed = salaryPaymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();

    const calc = calculateSalaryTotals({
      baseSalary: parsed.data.base_salary,
      bonus: parsed.data.bonus,
      advanceAmount: parsed.data.advance_amount,
      deductions: parsed.data.deductions,
      paidAmount: parsed.data.amount,
    });

    try {
      const info = db
        .prepare(
          `INSERT INTO salary_payments (employee_id, month_label, base_salary, advance_amount, deductions, bonus, amount, remaining_salary, payment_date, payment_method, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          parsed.data.employee_id, parsed.data.month_label, parsed.data.base_salary,
          parsed.data.advance_amount, parsed.data.deductions, parsed.data.bonus,
          parsed.data.amount, calc.remainingSalary, parsed.data.payment_date,
          parsed.data.payment_method, calc.status, parsed.data.notes
        );

      const created = db
        .prepare(
          `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
           FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id WHERE sp.id = ?`
        )
        .get(Number(info.lastInsertRowid));
      if (req.authUser) {
        writeAuditLog(req.authUser, 'CREATE', 'SalaryPayment', `${parsed.data.employee_id}-${parsed.data.month_label}`, `Processed salary for ${parsed.data.month_label} (${parsed.data.amount})`);
      }
      res.status(201).json({ salary: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        res.status(409).json({ error: `A salary entry already exists for this employee in ${parsed.data.month_label}. Duplicate monthly salary entries are blocked.` });
        return;
      }
      res.status(500).json({ error: 'Failed to save salary entry.' });
    }
  });

  // ---------------- SETTINGS ----------------
  router.get('/settings', (_req: Request, res: Response) => {
    res.json({ settings: getSettingsMap() });
  });

  router.put('/settings', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const allowedKeys = new Set([
      'company_name', 'tagline', 'logo_url', 'address', 'phone', 'whatsapp', 'email',
      'ntn_number', 'invoice_footer', 'currency', 'date_format', 'prefix_customer',
      'prefix_job_order', 'prefix_invoice', 'prefix_payment', 'prefix_expense',
      'prefix_purchase', 'prefix_machine_slip', 'prefix_adjustment', 'prefix_supplier_payment',
      'theme', 'default_printer', 'db_mode', 'lan_server_port',
    ]);

    withTransaction((tx) => {
      const stmt = tx.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      );
      for (const [k, v] of Object.entries(parsed.data)) {
        if (!allowedKeys.has(k)) continue;
        if (k === 'logo_url' && v && !/^(https?:\/\/|\/|data:image\/(png|jpeg|webp);base64,)/i.test(v)) continue;
        stmt.run(k, v);
      }
    });

    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Settings', 'company_settings', 'Updated company & document configuration.');
    res.json({ settings: getSettingsMap() });
  });

  // ---------------- MASTER DATA (9 CONFIGURABLE TABLES) ----------------
  router.get('/master-data/:key', (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    if (!MASTER_KEYS.has(key)) { res.status(400).json({ error: 'Unknown master data type' }); return; }
    const db = getDb();
    let items: Array<Record<string, unknown>> = [];
    switch (key as MasterKey) {
      case 'machines':
        items = db
          .prepare(
            `SELECT m.*, mc.name AS category_name,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id AND jo.status NOT IN ('Delivered', 'Cancelled')) AS active_orders_count,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id) AS total_orders_count
             FROM machines m LEFT JOIN machine_categories mc ON mc.id = m.category_id ORDER BY m.id DESC`
          )
          .all();
        break;
      case 'products': {
        const rawProducts = db
          .prepare(
            `SELECT p.*, pc.name AS category_name FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id ORDER BY p.id DESC`
          )
          .all() as Array<Record<string, unknown>>;
        items = rawProducts.map((p) => {
          let extra_fields: Array<{ label: string; value: string }> = [];
          try {
            const parsed = JSON.parse(String(p.extra_fields_json || '[]'));
            if (Array.isArray(parsed)) {
              extra_fields = parsed
                .filter((x): x is { label: string; value: string } => Boolean(x && typeof x.label === 'string'))
                .map((x) => ({ label: String(x.label), value: String(x.value ?? '') }));
            }
          } catch {
            extra_fields = [];
          }
          return { ...p, extra_fields };
        });
        break;
      }
      case 'machine_categories':
        items = db.prepare(`SELECT * FROM machine_categories ORDER BY name ASC`).all();
        break;
      case 'product_categories':
        items = db.prepare(`SELECT * FROM product_categories ORDER BY name ASC`).all();
        break;
      case 'paper_types':
        items = db.prepare(`SELECT * FROM paper_types ORDER BY name ASC`).all();
        break;
      case 'gsm_options':
        items = db.prepare(`SELECT * FROM gsm_options ORDER BY gsm_value ASC`).all();
        break;
      case 'paper_sizes':
        items = db.prepare(`SELECT * FROM paper_sizes ORDER BY name ASC`).all();
        break;
      case 'printing_colours':
        items = db.prepare(`SELECT * FROM printing_colours ORDER BY name ASC`).all();
        break;
      case 'finishing_options':
        items = db.prepare(`SELECT * FROM finishing_options ORDER BY name ASC`).all();
        break;
    }
    res.json({ items });
  });

  router.post('/master-data/:key', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    if (!MASTER_KEYS.has(key)) { res.status(400).json({ error: 'Unknown master data type' }); return; }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const d = parsed.data;
    const db = getDb();

    try {
      let info: { lastInsertRowid: number | bigint };
      switch (key as MasterKey) {
        case 'machines':
          info = db
            .prepare(`INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(d.code || `MCH-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.model || '', d.capacity || '', d.status || 'Operational', d.assigned_operator || '', d.notes || '', d.is_active ?? 1);
          break;
        case 'products':
          info = db
            .prepare(`INSERT INTO products (code, name, category_id, unit, base_rate, default_paper_type, default_gsm, default_paper_size, default_colour, default_finishing, default_printing_sides, description, extra_fields_json, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(d.code || `PRD-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.unit || 'pcs', d.base_rate ?? 0, d.default_paper_type || '', d.default_gsm || '', d.default_paper_size || '', d.default_colour || '', d.default_finishing || '', d.default_printing_sides || '', d.description || '', JSON.stringify(d.extra_fields || []), d.is_active ?? 1);
          break;
        case 'machine_categories':
          info = db.prepare(`INSERT INTO machine_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'product_categories':
          info = db.prepare(`INSERT INTO product_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'paper_types':
          info = db.prepare(`INSERT INTO paper_types (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'gsm_options':
          info = db.prepare(`INSERT INTO gsm_options (name, gsm_value, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.gsm_value ?? (parseInt(d.name, 10) || 100), d.description || '', d.is_active ?? 1);
          break;
        case 'paper_sizes':
          info = db.prepare(`INSERT INTO paper_sizes (name, dimensions, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.dimensions || '', d.description || '', d.is_active ?? 1);
          break;
        case 'printing_colours':
          info = db.prepare(`INSERT INTO printing_colours (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'finishing_options':
          info = db.prepare(`INSERT INTO finishing_options (name, base_rate, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.base_rate ?? 0, d.description || '', d.is_active ?? 1);
          break;
      }

      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', key, String(info.lastInsertRowid), `Added ${d.name}`);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'An entry with this name or code already exists.' }); return; }
      res.status(500).json({ error: 'Failed to save master data entry.' });
    }
  });

  router.put('/master-data/:key/:id', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    const id = parseId(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) { res.status(400).json({ error: 'Invalid master data update request' }); return; }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const d = parsed.data;

    try {
      const result = withTransaction((tx): { status: number; error?: string } => {
        const selectMap: Record<MasterKey, string> = {
          machine_categories: 'SELECT * FROM machine_categories WHERE id = ?',
          machines: 'SELECT * FROM machines WHERE id = ?',
          product_categories: 'SELECT * FROM product_categories WHERE id = ?',
          products: 'SELECT * FROM products WHERE id = ?',
          paper_types: 'SELECT * FROM paper_types WHERE id = ?',
          gsm_options: 'SELECT * FROM gsm_options WHERE id = ?',
          paper_sizes: 'SELECT * FROM paper_sizes WHERE id = ?',
          printing_colours: 'SELECT * FROM printing_colours WHERE id = ?',
          finishing_options: 'SELECT * FROM finishing_options WHERE id = ?',
        };
        const existing = tx.prepare(selectMap[key as MasterKey]).get(id) as Record<string, unknown> | undefined;
        if (!existing) {
          return { status: 404, error: 'Record not found.' };
        }
        const oldName = String(existing.name ?? '').trim();
        const newName = d.name.trim();
        const isActive = d.is_active ?? Number(existing.is_active ?? 1);
        const nameChanged = oldName.length > 0 && oldName !== newName;

        switch (key as MasterKey) {
          case 'machines': {
            const nextCode = d.code !== undefined && d.code.trim() !== '' ? d.code.trim() : String(existing.code ?? '');
            const nextCategoryId = d.category_id !== undefined ? d.category_id : (existing.category_id as number | null ?? null);
            const nextModel = d.model !== undefined ? d.model : String(existing.model ?? '');
            const nextCapacity = d.capacity !== undefined ? d.capacity : String(existing.capacity ?? '');
            const nextStatus = d.status !== undefined && d.status.trim() !== '' ? d.status : String(existing.status ?? 'Operational');
            const nextOperator = d.assigned_operator !== undefined ? d.assigned_operator : String(existing.assigned_operator ?? '');
            const nextNotes = d.notes !== undefined ? d.notes : String(existing.notes ?? '');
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
          case 'products': {
            const nextCode = d.code !== undefined && d.code.trim() !== '' ? d.code.trim() : String(existing.code ?? '');
            const nextCategoryId = d.category_id !== undefined ? d.category_id : (existing.category_id as number | null ?? null);
            const nextUnit = d.unit !== undefined && d.unit.trim() !== '' ? d.unit.trim() : String(existing.unit ?? 'pcs');
            const nextRate = d.base_rate !== undefined ? d.base_rate : Number(existing.base_rate ?? 0);
            const nextPaperType = d.default_paper_type !== undefined ? d.default_paper_type : String(existing.default_paper_type ?? '');
            const nextGsm = d.default_gsm !== undefined ? d.default_gsm : String(existing.default_gsm ?? '');
            const nextPaperSize = d.default_paper_size !== undefined ? d.default_paper_size : String(existing.default_paper_size ?? '');
            const nextColour = d.default_colour !== undefined ? d.default_colour : String(existing.default_colour ?? '');
            const nextFinishing = d.default_finishing !== undefined ? d.default_finishing : String(existing.default_finishing ?? '');
            const nextSides = d.default_printing_sides !== undefined ? d.default_printing_sides : String(existing.default_printing_sides ?? '');
            const nextDesc = d.description !== undefined ? d.description : String(existing.description ?? '');
            const nextExtraJson = d.extra_fields !== undefined ? JSON.stringify(d.extra_fields) : String(existing.extra_fields_json ?? '[]');
            tx.prepare(
              `UPDATE products
               SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?,
                   default_paper_type = ?, default_gsm = ?, default_paper_size = ?,
                   default_colour = ?, default_finishing = ?, default_printing_sides = ?,
                   description = ?, extra_fields_json = ?, is_active = ?
               WHERE id = ?`
            ).run(
              nextCode, newName, nextCategoryId, nextUnit, nextRate,
              nextPaperType, nextGsm, nextPaperSize,
              nextColour, nextFinishing, nextSides,
              nextDesc, nextExtraJson, isActive, id
            );
            break;
          }
          case 'machine_categories':
            tx.prepare(`UPDATE machine_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            break;
          case 'product_categories':
            tx.prepare(`UPDATE product_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE job_orders SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'paper_types':
            tx.prepare(`UPDATE paper_types SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_type = ? WHERE lower(trim(default_paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'gsm_options':
            tx.prepare(`UPDATE gsm_options SET name = ?, gsm_value = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.gsm_value ?? Number(existing.gsm_value ?? 100),
              d.description !== undefined ? d.description : String(existing.description ?? ''),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_gsm = ? WHERE lower(trim(default_gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'paper_sizes':
            tx.prepare(`UPDATE paper_sizes SET name = ?, dimensions = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.dimensions !== undefined ? d.dimensions : String(existing.dimensions ?? ''),
              d.description !== undefined ? d.description : String(existing.description ?? ''),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_size = ? WHERE lower(trim(default_paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'printing_colours':
            tx.prepare(`UPDATE printing_colours SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_colour = ? WHERE lower(trim(default_colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET colour = ? WHERE lower(trim(colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET printing_colours = ? WHERE lower(trim(printing_colours)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'finishing_options':
            tx.prepare(`UPDATE finishing_options SET name = ?, base_rate = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.base_rate ?? Number(existing.base_rate ?? 0),
              d.description !== undefined ? d.description : String(existing.description ?? ''),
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
      if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', key, id, `Updated ${d.name}`);
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Another record already uses that name or code.' }); return; }
      res.status(500).json({ error: 'Failed to update entry.' });
    }
  });

  // Fetch a single product and its saved dynamic specifications by ID
  router.get('/products/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid product ID.' }); return; }
    const db = getDb();
    const row = db
      .prepare(
        `SELECT p.*, pc.name AS category_name
         FROM products p
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE p.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) { res.status(404).json({ error: 'Product not found.' }); return; }

    let extra_fields: Array<{ label: string; value: string }> = [];
    try {
      const parsed = JSON.parse(String(row.extra_fields_json || '[]'));
      if (Array.isArray(parsed)) {
        extra_fields = parsed
          .filter((x): x is { label: string; value: string } => Boolean(x && typeof x.label === 'string'))
          .map((x) => ({ label: String(x.label), value: String(x.value ?? '') }));
      }
    } catch {
      extra_fields = [];
    }

    res.json({ product: { ...row, extra_fields } });
  });

  // Check how many non-cancelled invoices reference a catalog product
  router.get(
    '/products/:id/invoice-usage',
    requireAnyPermission(['invoices.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid product ID.' }); return; }
      const db = getDb();
      const product = db.prepare(`SELECT id, name, code FROM products WHERE id = ?`).get(id);
      if (!product) { res.status(404).json({ error: 'Product not found.' }); return; }

      const stats = db
        .prepare(
          `SELECT COUNT(DISTINCT ii.invoice_id) AS invoice_count, COUNT(ii.id) AS item_count
           FROM invoice_items ii
           JOIN invoices i ON i.id = ii.invoice_id
           WHERE ii.product_id = ? AND i.status != 'Cancelled'`
        )
        .get(id) as { invoice_count?: number; item_count?: number } | undefined;

      res.json({
        product_id: id,
        invoice_count: Number(stats?.invoice_count ?? 0),
        item_count: Number(stats?.item_count ?? 0),
      });
    }
  );

  // Update an existing catalog product and propagate changes to all non-cancelled previous invoices containing it
  router.put(
    '/products/:id/propagate',
    requireAnyPermission(['invoices.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid product ID.' }); return; }

      const parsed = productPropagateUpdateSchema.safeParse(req.body);
      if (!parsed.success) { handleZodError(res, parsed.error); return; }
      const d = parsed.data;

      try {
        const result = withTransaction((tx) => {
          const existing = tx.prepare(`SELECT * FROM products WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
          if (!existing) {
            throw new Error('PRODUCT_NOT_FOUND');
          }

          const nextCategoryId =
            d.category_id !== undefined ? d.category_id : ((existing.category_id as number | null) ?? null);
          if (nextCategoryId !== null) {
            const catExists = tx.prepare(`SELECT id FROM product_categories WHERE id = ?`).get(nextCategoryId);
            if (!catExists) {
              throw new Error('INVALID_CATEGORY');
            }
          }

          const nextUnit = d.unit.trim() || String(existing.unit ?? 'pcs');
          const nextRate = Math.round(Number(d.base_rate) * 100) / 100;

          tx.prepare(
            `UPDATE products
             SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?,
                 default_paper_type = ?, default_gsm = ?, default_paper_size = ?,
                 default_colour = ?, default_finishing = ?, default_printing_sides = ?,
                 description = ?
             WHERE id = ?`
          ).run(
            d.code,
            d.name,
            nextCategoryId,
            nextUnit,
            nextRate,
            d.default_paper_type,
            d.default_gsm,
            d.default_paper_size,
            d.default_colour,
            d.default_finishing,
            d.default_printing_sides,
            d.description,
            id
          );

          // Fetch all line items for this product across non-cancelled invoices
          const affectedItems = tx
            .prepare(
              `SELECT ii.id, ii.invoice_id, ii.quantity
               FROM invoice_items ii
               JOIN invoices i ON i.id = ii.invoice_id
               WHERE ii.product_id = ? AND i.status != 'Cancelled'`
            )
            .all(id) as Array<{ id: number; invoice_id: number; quantity: number }>;

          const updateItemStmt = tx.prepare(
            `UPDATE invoice_items
             SET product_name = ?, description = ?, unit = ?, unit_rate = ?, line_total = ?
             WHERE id = ?`
          );

          const affectedInvoiceIds = new Set<number>();
          for (const item of affectedItems) {
            const lineTotal = calculateJobOrderTotal(Number(item.quantity) || 0, nextRate);
            updateItemStmt.run(d.name, d.description, nextUnit, nextRate, lineTotal, Number(item.id));
            affectedInvoiceIds.add(Number(item.invoice_id));
          }

          // Recalculate totals, paid_amount, status, and linked job order balances for every affected invoice
          const getInvStmt = tx.prepare(
            `SELECT id, job_order_id, tax_amount, discount_amount, paid_amount, status FROM invoices WHERE id = ?`
          );
          const getSubtotalStmt = tx.prepare(
            `SELECT COALESCE(SUM(line_total), 0) AS subtotal FROM invoice_items WHERE invoice_id = ?`
          );
          const getPayCountStmt = tx.prepare(
            `SELECT COUNT(*) AS cnt FROM payments
             WHERE invoice_id = ? OR (? IS NOT NULL AND job_order_id = ? AND invoice_id IS NULL)`
          );
          const updateInvTotalsStmt = tx.prepare(
            `UPDATE invoices SET subtotal = ?, total_amount = ?, updated_at = datetime('now') WHERE id = ?`
          );
          const updateInvStatusStmt = tx.prepare(
            `UPDATE invoices SET status = ?, updated_at = datetime('now') WHERE id = ?`
          );

          for (const invoiceId of affectedInvoiceIds) {
            const inv = getInvStmt.get(invoiceId) as
              | {
                  id: number;
                  job_order_id: number | null;
                  tax_amount: number;
                  discount_amount: number;
                  paid_amount: number;
                  status: string;
                }
              | undefined;
            if (!inv || inv.status === 'Cancelled') continue;

            const subRow = getSubtotalStmt.get(invoiceId) as { subtotal?: number } | undefined;
            const nextSubtotal = Math.round(Number(subRow?.subtotal ?? 0) * 100) / 100;
            const nextTotal = Math.max(
              0,
              Math.round((nextSubtotal + Number(inv.tax_amount ?? 0) - Number(inv.discount_amount ?? 0)) * 100) / 100
            );
            updateInvTotalsStmt.run(nextSubtotal, nextTotal, invoiceId);

            const joId = inv.job_order_id ? Number(inv.job_order_id) : null;
            const payRow = getPayCountStmt.get(invoiceId, joId, joId) as { cnt?: number } | undefined;
            if (Number(payRow?.cnt ?? 0) > 0) {
              recomputeInvoiceAndJobOrder(tx, invoiceId, joId);
            } else {
              const nextStatus = deriveInvoiceStatus(nextTotal, Number(inv.paid_amount ?? 0));
              updateInvStatusStmt.run(nextStatus, invoiceId);
            }
          }

          const refreshedProduct = tx
            .prepare(
              `SELECT p.*, pc.name AS category_name
               FROM products p
               LEFT JOIN product_categories pc ON pc.id = p.category_id
               WHERE p.id = ?`
            )
            .get(id);

          if (req.authUser) {
            writeAuditLog(
              req.authUser,
              'UPDATE',
              'Product',
              id,
              `Updated ${d.code} (${d.name}) rate ${existing.base_rate} → ${nextRate} and propagated to ${affectedInvoiceIds.size} invoice(s) (${affectedItems.length} item(s))`
            );
          }

          return {
            product: refreshedProduct,
            updated_invoices_count: affectedInvoiceIds.size,
            updated_items_count: affectedItems.length,
          };
        });

        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'PRODUCT_NOT_FOUND') { res.status(404).json({ error: 'Product not found.' }); return; }
        if (msg === 'INVALID_CATEGORY') { res.status(400).json({ error: 'Selected product category does not exist.' }); return; }
        if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Another product already uses that SKU / code.' }); return; }
        res.status(500).json({ error: 'Failed to update product and previous invoices.' });
      }
    }
  );

  router.delete('/master-data/:key/:id', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    const id = parseId(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) { res.status(400).json({ error: 'Invalid master data delete request' }); return; }

    try {
      const result = withTransaction((tx): { status: number; error?: string; label?: string } => {
        const selectMap: Record<MasterKey, string> = {
          machine_categories: 'SELECT * FROM machine_categories WHERE id = ?',
          machines: 'SELECT * FROM machines WHERE id = ?',
          product_categories: 'SELECT * FROM product_categories WHERE id = ?',
          products: 'SELECT * FROM products WHERE id = ?',
          paper_types: 'SELECT * FROM paper_types WHERE id = ?',
          gsm_options: 'SELECT * FROM gsm_options WHERE id = ?',
          paper_sizes: 'SELECT * FROM paper_sizes WHERE id = ?',
          printing_colours: 'SELECT * FROM printing_colours WHERE id = ?',
          finishing_options: 'SELECT * FROM finishing_options WHERE id = ?',
        };
        const existing = tx.prepare(selectMap[key as MasterKey]).get(id) as Record<string, unknown> | undefined;
        if (!existing) {
          return { status: 404, error: 'Record not found.' };
        }
        const name = String(existing.name ?? '').trim();

        const reasons: string[] = [];
        switch (key as MasterKey) {
          case 'machine_categories': {
            const linkedMachines = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machines WHERE category_id = ?`).get(id)?.c ?? 0);
            if (linkedMachines > 0) reasons.push(`${linkedMachines} machine(s)`);
            break;
          }
          case 'machines': {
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
          case 'product_categories': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE category_id = ?`).get(id)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'products': {
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedInvItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE product_id = ?`).get(id)?.c ?? 0);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            if (linkedInvItems > 0) reasons.push(`${linkedInvItems} invoice item(s)`);
            break;
          }
          case 'paper_types': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'gsm_options': {
            const gsmVal = String(existing.gsm_value ?? '').trim();
            const candidates = Array.from(new Set([name.toLowerCase(), gsmVal.toLowerCase(), `${gsmVal}gsm`.toLowerCase(), `${gsmVal} gsm`.toLowerCase()].filter(Boolean)));
            const ph = candidates.map(() => '?').join(',');
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'paper_sizes': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'printing_colours': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(printing_colours)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'finishing_options': {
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
            error: `Cannot delete "${name}" because it is currently used by ${reasons.join(', ')}. Reassign or mark it as Inactive instead.`,
          };
        }

        const stmtMap: Record<MasterKey, string> = {
          machine_categories: 'DELETE FROM machine_categories WHERE id = ?',
          machines: 'DELETE FROM machines WHERE id = ?',
          product_categories: 'DELETE FROM product_categories WHERE id = ?',
          products: 'DELETE FROM products WHERE id = ?',
          paper_types: 'DELETE FROM paper_types WHERE id = ?',
          gsm_options: 'DELETE FROM gsm_options WHERE id = ?',
          paper_sizes: 'DELETE FROM paper_sizes WHERE id = ?',
          printing_colours: 'DELETE FROM printing_colours WHERE id = ?',
          finishing_options: 'DELETE FROM finishing_options WHERE id = ?',
        };
        const info = tx.prepare(stmtMap[key as MasterKey]).run(id);
        if (info.changes === 0) {
          return { status: 404, error: 'Record not found.' };
        }
        return { status: 200, label: name };
      });

      if (result.error) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (req.authUser) writeAuditLog(req.authUser, 'DELETE', key, id, `Removed ${result.label || `entry #${id}`}`);
      res.json({ ok: true });
    } catch {
      res.status(409).json({ error: 'This item is referenced by existing records and cannot be deleted.' });
    }
  });

  // ---------------- USERS, ROLES & PERMISSIONS ----------------
  router.get('/roles', requirePermission('users.manage'), (_req: Request, res: Response) => {
    const db = getDb();
    const roles = db.prepare(`SELECT id, name, description, is_system FROM roles ORDER BY id ASC`).all();
    const permissions = db.prepare(`SELECT id, code, module, label FROM permissions ORDER BY module ASC, code ASC`).all();
    const links = db.prepare(`SELECT role_id, permission_id FROM role_permissions`).all();

    const permCodeById = new Map<number, string>();
    for (const p of permissions) permCodeById.set(Number(p.id), String(p.code));

    const permsByRole = new Map<number, string[]>();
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
      permissions,
    });
  });

  router.get('/users', requirePermission('users.manage'), (_req: Request, res: Response) => {
    const rows = getDb()
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
                u.is_active, u.last_login_at, u.created_at
         FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.id ASC`
      )
      .all();
    res.json({ users: rows });
  });

  router.post('/users', requirePermission('users.manage'), (req: Request, res: Response) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const roleExists = db.prepare(`SELECT id FROM roles WHERE id = ?`).get(parsed.data.role_id);
    if (!roleExists) { res.status(400).json({ error: 'Selected role does not exist.' }); return; }
    const { hash, salt } = hashPassword(parsed.data.password);
    try {
      const info = db
        .prepare(
          `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, parsed.data.role_id, parsed.data.is_active);
      const user = loadUserWithPermissions(Number(info.lastInsertRowid));
      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'User', parsed.data.username, `Created user account ${parsed.data.full_name}`);
      res.status(201).json({ user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Username already exists.' }); return; }
      res.status(500).json({ error: 'Failed to create user.' });
    }
  });

  router.put('/users/:id', requirePermission('users.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid user ID' }); return; }
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db
      .prepare(
        `SELECT u.id, u.username, u.role_id, u.is_active, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
      )
      .get(id) as { id: number; username: string; role_id: number; is_active: number; role_name: string } | undefined;
    if (!existing) { res.status(404).json({ error: 'User not found' }); return; }

    const targetRole = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(parsed.data.role_id) as { id: number; name: string } | undefined;
    if (!targetRole) { res.status(400).json({ error: 'Selected role does not exist.' }); return; }

    if (req.authUser && id === req.authUser.id && parsed.data.is_active === 0) {
      res.status(409).json({ error: 'You cannot deactivate your own active account.' });
      return;
    }

    if (existing.role_name === 'Administrator' && existing.is_active === 1 && (parsed.data.is_active === 0 || targetRole.name !== 'Administrator')) {
      const adminCount = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
             WHERE r.name = 'Administrator' AND u.is_active = 1`
          )
          .get()?.c ?? 0
      );
      if (adminCount <= 1) {
        res.status(409).json({ error: 'Cannot deactivate or demote the last active Administrator account.' });
        return;
      }
    }

    if (parsed.data.new_password) {
      const { hash, salt } = hashPassword(parsed.data.new_password);
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name, parsed.data.email, parsed.data.role_id, parsed.data.is_active, hash, salt, id
      );
      revokeUserSessions(id);
    } else {
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name, parsed.data.email, parsed.data.role_id, parsed.data.is_active, id
      );
      if (parsed.data.is_active === 0) {
        revokeUserSessions(id);
      }
    }
    const user = loadUserWithPermissions(id);
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'User', String(existing.username), `Updated user account ${parsed.data.full_name}`);
    res.json({ user });
  });

  router.delete('/users/:id', requirePermission('users.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid user ID' }); return; }

    if (req.authUser && id === req.authUser.id) {
      res.status(409).json({ error: 'You cannot delete your own logged-in account.' });
      return;
    }

    const result = withTransaction((tx): { status: number; error?: string; deleted?: { id: number; username: string; full_name: string } } => {
      const existing = tx
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.is_active, r.name AS role_name
           FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
        )
        .get(id) as { id: number; username: string; full_name: string; is_active: number; role_name: string } | undefined;
      if (!existing) {
        return { status: 404, error: 'User not found.' };
      }

      if (existing.role_name === 'Administrator') {
        const totalAdminCount = Number(
          tx
            .prepare(
              `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
               WHERE r.name = 'Administrator'`
            )
            .get()?.c ?? 0
        );
        if (totalAdminCount <= 1) {
          return { status: 409, error: 'Cannot delete the last remaining Administrator account.' };
        }
        if (existing.is_active === 1) {
          const activeAdminCount = Number(
            tx
              .prepare(
                `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
                 WHERE r.name = 'Administrator' AND u.is_active = 1`
              )
              .get()?.c ?? 0
          );
          if (activeAdminCount <= 1) {
            return { status: 409, error: 'Cannot delete the last active Administrator account.' };
          }
        }
      }

      tx.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
      tx.prepare(`DELETE FROM users WHERE id = ?`).run(id);
      return {
        status: 200,
        deleted: { id: existing.id, username: existing.username, full_name: existing.full_name },
      };
    });

    if (result.error || !result.deleted) {
      res.status(result.status).json({ error: result.error || 'Failed to delete user.' });
      return;
    }

    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'DELETE',
        'User',
        result.deleted.username,
        `Deleted user account ${result.deleted.full_name}`
      );
    }
    res.json({ ok: true, deletedId: result.deleted.id });
  });

  router.post('/roles', requirePermission('users.manage'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(60),
      description: z.string().trim().max(300).default(''),
      permissions: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const created = withTransaction((tx) => {
        const info = tx
          .prepare(`INSERT INTO roles (name, description, is_system) VALUES (?, ?, 0)`)
          .run(parsed.data.name, parsed.data.description);
        const roleId = Number(info.lastInsertRowid);
        const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
        const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
        for (const code of parsed.data.permissions) {
          const p = permStmt.get(code) as { id?: number } | undefined;
          if (p?.id) linkStmt.run(roleId, Number(p.id));
        }
        return roleId;
      });
      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Role', parsed.data.name, `Created custom role with ${parsed.data.permissions.length} permissions`);
      res.status(201).json({ id: created, name: parsed.data.name });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'A role with this name already exists.' }); return; }
      res.status(500).json({ error: 'Failed to create custom role.' });
    }
  });

  router.put('/roles/:id', requirePermission('users.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid role ID' }); return; }
    const schema = z.object({
      description: z.string().trim().max(300).optional(),
      permissions: z.array(z.string()),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const role = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(id) as { id: number; name: string } | undefined;
    if (!role) { res.status(404).json({ error: 'Role not found' }); return; }
    if (role.name === 'Administrator') {
      res.status(400).json({ error: 'Administrator role permissions cannot be restricted.' });
      return;
    }
    withTransaction((tx) => {
      if (typeof parsed.data.description === 'string') {
        tx.prepare(`UPDATE roles SET description = ? WHERE id = ?`).run(parsed.data.description, id);
      }
      tx.prepare(`DELETE FROM role_permissions WHERE role_id = ?`).run(id);
      const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
      const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
      for (const code of parsed.data.permissions) {
        const p = permStmt.get(code) as { id?: number } | undefined;
        if (p?.id) linkStmt.run(id, Number(p.id));
      }
    });
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Role', role.name, `Updated role permissions (${parsed.data.permissions.length} assigned)`);
    res.json({ ok: true });
  });

  // ---------------- DOCUMENT SEQUENCES & LAN DIAGNOSTICS ----------------
  router.get('/sequences', requirePermission('settings.manage'), (_req: Request, res: Response) => {
    const db = getDb();
    syncDocumentSequences(db);
    const sequences = db.prepare(`SELECT * FROM document_sequences ORDER BY seq_key ASC`).all();
    res.json({ sequences });
  });

  router.put('/sequences/:key', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const seqKey = String(req.params.key || '').trim();
    const schema = z.object({
      prefix: z.string().trim().min(1).max(12).regex(/^[A-Za-z0-9]+$/, 'Prefix must be letters or numbers only'),
      padding: z.coerce.number().int().min(3).max(8),
      separator: z.enum(['-', '/', '']),
      include_year: z.coerce.number().int().min(0).max(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT seq_key FROM document_sequences WHERE seq_key = ?`).get(seqKey);
    if (!existing) { res.status(404).json({ error: 'Sequence key not found' }); return; }

    db.prepare(
      `UPDATE document_sequences
       SET prefix = ?, padding = ?, separator = ?, include_year = ?, updated_at = datetime('now')
       WHERE seq_key = ?`
    ).run(parsed.data.prefix.toUpperCase(), parsed.data.padding, parsed.data.separator, parsed.data.include_year, seqKey);

    const settingKeyMap: Record<string, string> = {
      customer: 'prefix_customer',
      job_order: 'prefix_job_order',
      invoice: 'prefix_invoice',
      machine_slip: 'prefix_machine_slip',
      payment: 'prefix_payment',
      expense: 'prefix_expense',
      purchase: 'prefix_purchase',
      adjustment: 'prefix_adjustment',
      supplier_payment: 'prefix_supplier_payment',
      employee: 'prefix_employee',
    };
    if (settingKeyMap[seqKey]) {
      db.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      ).run(settingKeyMap[seqKey], parsed.data.prefix.toUpperCase());
    }
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Sequence', seqKey, `Updated numbering format: ${parsed.data.prefix.toUpperCase()}${parsed.data.separator}${parsed.data.include_year ? 'YYYY' + parsed.data.separator : ''}${'0'.repeat(parsed.data.padding)}`);
    res.json({ sequence: db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) });
  });

  router.get('/system/lan-info', requirePermission('settings.manage'), (_req: Request, res: Response) => {
    const port = Number(process.env.PORT || 3000);
    res.json({
      app_version: APP_VERSION,
      port,
      hostname: os.hostname(),
      platform: os.platform(),
      lan_urls: getLanUrls(port),
      local_url: `http://localhost:${port}`,
      db_path: DB_PATH,
      db_size_bytes: getDbFileSize(),
      integrity: verifyLiveDatabaseIntegrity(),
    });
  });

  // ---------------- ADVANCED ANALYTICS & REPORTS (12 Reports) ----------------
  router.get('/reports/analytics', requirePermission('reports.view'), (req: Request, res: Response) => {
    const db = getDb();
    const preset = String(req.query.preset || 'this_month');
    const now = new Date();
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    let from = '';
    let to = iso(now);
    let periodLabel = 'This Month';

    if (preset === 'today') {
      from = iso(now);
      to = iso(now);
      periodLabel = 'Today';
    } else if (preset === 'yesterday') {
      const y = new Date(now.getTime() - 86400000);
      from = iso(y);
      to = iso(y);
      periodLabel = 'Yesterday';
    } else if (preset === 'this_week') {
      const dow = now.getDay();
      const diff = dow === 0 ? 6 : dow - 1;
      const start = new Date(now.getTime() - diff * 86400000);
      from = iso(start);
      to = iso(now);
      periodLabel = 'This Week';
    } else if (preset === 'this_month') {
      from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      to = iso(now);
      periodLabel = 'This Month';
    } else if (preset === 'last_month') {
      const firstLast = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const endLast = new Date(now.getFullYear(), now.getMonth(), 0);
      from = iso(firstLast);
      to = iso(endLast);
      periodLabel = 'Last Month';
    } else if (preset === 'this_year') {
      from = `${now.getFullYear()}-01-01`;
      to = iso(now);
      periodLabel = 'This Year';
    } else if (preset === 'custom') {
      const qf = String(req.query.from || '');
      const qt = String(req.query.to || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(qf)) from = qf;
      if (/^\d{4}-\d{2}-\d{2}$/.test(qt)) to = qt;
      periodLabel = from && to ? `${from} to ${to}` : 'All Time';
    } else {
      from = '2000-01-01';
      to = '2099-12-31';
      periodLabel = 'All Time';
    }

    const df = from || '2000-01-01';
    const dt = to || '2099-12-31';

    // 1. Total Sales (invoiced, accrual basis — excludes Cancelled)
    const totalSales = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const invoiceCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );

    // 2. Total Payments Received (cash basis — unpaid invoices never counted)
    const totalPayments = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const paymentCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );

    // 3. Outstanding Receivables (authoritative global net receivables)
    const recvTotals = getCustomerBalanceTotals(db);

    // 4. Total Operating Expenses
    const totalExpenses = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses WHERE expense_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );

    // 11. Supplier Purchases (non-cancelled purchases in period)
    const totalPurchases = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM purchases WHERE status != 'Cancelled' AND purchase_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const supplierPaidInPeriod = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM supplier_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );

    // 10. Employee Salaries
    const totalSalaries = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM salary_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );

    // 5. Net Profit (Accrual: Sales - Purchases - Operating Expenses; Cash Flow disclosed separately!)
    const netProfit = totalSales - totalPurchases - totalExpenses;
    const netCashFlow = totalPayments - totalExpenses - supplierPaidInPeriod;

    // 6. Customer-wise Sales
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

    // 7. Product-wise Sales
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

    // 8. Machine-wise Orders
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

    // 9. Job Order Status distribution
    const jobStatusBreakdown = db.prepare(`
      SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS value
      FROM job_orders
      WHERE order_date BETWEEN ? AND ?
      GROUP BY status
      ORDER BY count DESC
    `).all(df, dt);

    // 10. Employee Salary breakdown
    const salaryBreakdown = db.prepare(`
      SELECT e.employee_code, e.full_name, e.designation, sp.month_label,
             sp.base_salary, sp.bonus, sp.advance_amount, sp.deductions,
             sp.amount AS paid_amount, sp.remaining_salary, sp.payment_date, sp.status
      FROM salary_payments sp
      JOIN employees e ON e.id = sp.employee_id
      WHERE sp.payment_date BETWEEN ? AND ?
      ORDER BY sp.payment_date DESC
    `).all(df, dt);

    // 11. Supplier Purchases breakdown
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

    // 12. Payment Methods breakdown
    const paymentMethods = db.prepare(`
      SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
      FROM payments
      WHERE payment_date BETWEEN ? AND ?
      GROUP BY method
      ORDER BY total DESC
    `).all(df, dt);

    // Pending Payments (Authoritative calculation from central payments table; zero double-counting)
    const todayIso = iso(now);
    const todayMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const rawPendingInvoices = db.prepare(`
      WITH inv_payments AS (
        SELECT
          i.id AS invoice_id,
          COUNT(p.id) AS payment_count,
          COALESCE(SUM(p.amount), 0) AS payments_sum
        FROM invoices i
        LEFT JOIN payments p
          ON p.invoice_id = i.id
             OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL)
        WHERE i.status NOT IN ('Cancelled', 'Void')
        GROUP BY i.id
      )
      SELECT
        i.id,
        i.customer_id,
        i.invoice_number,
        i.invoice_date,
        i.due_date,
        i.total_amount,
        ip.payment_count,
        CASE
          WHEN ip.payment_count > 0 THEN ROUND(ip.payments_sum, 2)
          ELSE ROUND(COALESCE(i.paid_amount, 0), 2)
        END AS paid_amount,
        c.customer_code,
        c.name AS customer_name,
        c.company_name AS customer_company,
        c.mobile AS customer_mobile
      FROM invoices i
      JOIN inv_payments ip ON ip.invoice_id = i.id
      JOIN customers c ON c.id = i.customer_id
      WHERE i.status NOT IN ('Cancelled', 'Void')
      ORDER BY CASE WHEN i.due_date IS NULL OR i.due_date = '' THEN 1 ELSE 0 END ASC,
               i.due_date ASC,
               i.invoice_date ASC,
               i.id ASC
    `).all() as Array<{
      id: number;
      customer_id: number;
      invoice_number: string;
      invoice_date: string;
      due_date: string;
      total_amount: number;
      payment_count: number;
      paid_amount: number;
      customer_code: string;
      customer_name: string;
      customer_company: string;
      customer_mobile: string;
    }>;

    const pendingInvoices = rawPendingInvoices
      .map((row) => {
        const totalAmount = Math.round(Number(row.total_amount ?? 0) * 100) / 100;
        const paidAmount = Math.round(Math.max(0, Number(row.paid_amount ?? 0)) * 100) / 100;
        const balance = Math.round((totalAmount - paidAmount) * 100) / 100;
        const dueDate = String(row.due_date || '');
        const isOverdue = Boolean(/^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate < todayIso && balance > 0.009);
        let daysOverdue = 0;
        if (isOverdue) {
          const [y, m, d] = dueDate.split('-').map(Number);
          daysOverdue = Math.max(1, Math.round((todayMs - Date.UTC(y, m - 1, d)) / 86400000));
        }
        return {
          id: Number(row.id),
          customer_id: Number(row.customer_id),
          invoice_number: String(row.invoice_number),
          invoice_date: String(row.invoice_date || ''),
          due_date: dueDate,
          total_amount: totalAmount,
          paid_amount: paidAmount,
          balance,
          status: paidAmount <= 0.009 ? ('Unpaid' as const) : ('Partially Paid' as const),
          payment_count: Number(row.payment_count ?? 0),
          is_overdue: isOverdue,
          days_overdue: daysOverdue,
          customer_code: String(row.customer_code || ''),
          customer_name: String(row.customer_name || ''),
          customer_company: String(row.customer_company || ''),
          customer_mobile: String(row.customer_mobile || ''),
        };
      })
      .filter((row) => row.balance > 0.009);

    // Expenses by category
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

    // Trend series (daily for short periods, monthly otherwise)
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
      accounting_note:
        'Sales are recognized on an accrual basis from issued non-cancelled invoices (unpaid invoices are NOT counted as cash received). Net Profit = Invoiced Sales − Supplier Purchases − Operating Expenses. Salaries paid are shown separately and tracked within operating expenses where booked; Net Cash Flow = Cash Received − Operating Expenses − Supplier Payments.',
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
        net_cash_flow: netCashFlow,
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
      daily_sales: dailySales,
    });
  });

  // ---------------- AUDIT LOGS (admin/users.manage protected) ----------------
  router.get('/audit-logs', requirePermission('users.manage'), (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const db = getDb();
    if (q) {
      const like = `%${q}%`;
      const logs = db
        .prepare(
          `SELECT * FROM audit_logs
           WHERE lower(username) LIKE ? OR lower(action) LIKE ? OR lower(entity_type) LIKE ? OR lower(details) LIKE ?
           ORDER BY id DESC LIMIT 200`
        )
        .all(like, like, like, like);
      res.json({ logs });
      return;
    }
    res.json({ logs: db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200`).all() });
  });

  // ---------------- BACKUPS & RESTORE ----------------
  router.get('/backups', requirePermission('backups.manage'), (_req: Request, res: Response) => {
    const backups = getDb().prepare(`SELECT * FROM backups ORDER BY id DESC`).all();
    const settings = getSettingsMap();
    res.json({
      backups,
      db_size_bytes: getDbFileSize(),
      db_path: DB_PATH,
      backup_dir: BACKUP_DIR,
      integrity: verifyLiveDatabaseIntegrity(),
      auto_backup: {
        enabled: settings.auto_backup_enabled === '1',
        interval_hours: Number(settings.auto_backup_interval_hours || 24),
        last_run: settings.auto_backup_last_run || '',
      },
    });
  });

  router.get('/backups/integrity', requirePermission('backups.manage'), (_req: Request, res: Response) => {
    res.json({ integrity: verifyLiveDatabaseIntegrity() });
  });

  router.put('/backups/auto-config', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const enabled = Boolean(req.body?.enabled);
    const rawInterval = Number(req.body?.interval_hours);
    const intervalHours = Number.isFinite(rawInterval) ? Math.max(1, Math.min(168, Math.round(rawInterval))) : 24;
    const db = getDb();
    const upsert = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    upsert.run('auto_backup_enabled', enabled ? '1' : '0');
    upsert.run('auto_backup_interval_hours', String(intervalHours));
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'BackupConfig', 'auto_backup', `Auto-backup ${enabled ? 'enabled' : 'disabled'} (every ${intervalHours}h)`);
    res.json({ enabled, interval_hours: intervalHours });
  });

  router.post('/backups', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';
    try {
      const backup = createDatabaseBackup(req.authUser?.username || 'system', notes);
      if (req.authUser) writeAuditLog(req.authUser, 'BACKUP', 'Database', backup.filename, `Created SQLite backup (${backup.size_bytes} bytes)`);
      res.status(201).json({ backup });
    } catch {
      res.status(500).json({ error: 'Failed to create database backup snapshot.' });
    }
  });

  router.post('/backups/:filename/verify', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const filename = path.basename(String(req.params.filename || ''));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    try {
      const verification = verifyBackupFile(targetPath);
      res.json({ filename, verification });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Verification failed' });
    }
  });

  router.post('/backups/restore', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const filename = path.basename(String(req.body?.filename || ''));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    try {
      const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || 'admin', filename);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed' });
    }
  });

  router.post('/backups/upload', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const base64 = typeof req.body?.content_base64 === 'string' ? req.body.content_base64 : '';
    const restoreNow = Boolean(req.body?.restore_now);
    if (!base64) { res.status(400).json({ error: 'Backup file content is required.' }); return; }
    const buf = Buffer.from(base64, 'base64');
    if (buf.length < 1024 || buf.length > 18 * 1024 * 1024) {
      res.status(400).json({ error: 'Backup file size must be between 1 KB and 18 MB (JSON upload limit is 25 MB).' });
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `usprintings-backup-uploaded-${stamp}.sqlite`;
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid backup destination path.' });
      return;
    }
    let committed = false;
    try {
      fs.writeFileSync(targetPath, buf);
      const verification = verifyBackupFile(targetPath);
      if (!verification.ok) {
        fs.unlinkSync(targetPath);
        res.status(400).json({ error: `Uploaded file failed SQLite integrity check: ${verification.status}` });
        return;
      }
      const db = getDb();
      db.prepare(`INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`).run(
        filename, buf.length, req.authUser?.username || 'admin', 'Uploaded external backup'
      );
      committed = true;
      if (req.authUser) {
        writeAuditLog(req.authUser, 'UPLOAD', 'Database', filename, `Uploaded backup (${buf.length} bytes)${restoreNow ? ' and restored' : ''}`);
      }
      if (restoreNow) {
        const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || 'admin', filename);
        res.status(201).json({ filename, verification, restored: true, ...result });
        return;
      }
      res.status(201).json({ filename, verification, restored: false });
    } catch (err) {
      if (!committed && fs.existsSync(targetPath)) {
        try { fs.unlinkSync(targetPath); } catch { /* ignore cleanup error */ }
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to process uploaded backup.' });
    }
  });

  router.get('/backups/:filename/download', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const filename = path.basename(String(req.params.filename || ''));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) { res.status(400).json({ error: 'Invalid backup filename' }); return; }
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(targetPath)) { res.status(404).json({ error: 'Backup file not found' }); return; }
    res.download(targetPath, filename);
  });

  router.get('/demo-data/status', requirePermission('backups.manage'), (_req: Request, res: Response) => {
    try {
      res.json(getDemoDataStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to read demo data status' });
    }
  });

  router.post('/demo-data/load', requirePermission('backups.manage'), (req: Request, res: Response) => {
    try {
      const result = seedDemoData(req.authUser?.username || 'system');
      res.status(result.already_loaded ? 200 : 201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load demo data' });
    }
  });

  router.delete('/demo-data', requirePermission('backups.manage'), (req: Request, res: Response) => {
    try {
      const result = removeDemoData(req.authUser?.username || 'system');
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to remove demo data' });
    }
  });

  return router;
}
