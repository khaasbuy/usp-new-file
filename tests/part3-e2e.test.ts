import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

// Isolate test database in a temporary directory — NEVER touches live database.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usprintings-part3-test-'));
const tmpDbPath = path.join(tmpDir, 'test-usprintings.sqlite');
process.env.DB_PATH = tmpDbPath;
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'TestPassword#2026!';
process.env.NODE_ENV = 'test';

async function run() {
  const {
    allocateDocumentNumber,
    closeDb,
    createDatabaseBackup,
    getDb,
    syncDocumentSequences,
    verifyBackupFile,
    verifyLiveDatabaseIntegrity,
  } = await import('../server/db');
  const { seedInitialData } = await import('../server/seed');
  const { syncEnvAdminAccount } = await import('../server/auth');
  const { createApiRouter } = await import('../server/routes');

  const db = getDb();
  seedInitialData();
  syncDocumentSequences(db);
  syncEnvAdminAccount();

  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use('/api', createApiRouter());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object', 'Test server address should resolve');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function req(
    method: string,
    urlPath: string,
    token?: string,
    body?: unknown
  ): Promise<{ status: number; json: Record<string, any> }> {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }

  let passed = 0;
  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  }

  try {
    // Login admin
    const loginRes = await req('POST', '/api/auth/login', undefined, {
      username: 'admin',
      password: 'TestPassword#2026!',
    });
    assert.equal(loginRes.status, 200, `Admin login failed: ${JSON.stringify(loginRes.json)}`);
    const adminToken = String(loginRes.json.token);
    assert.ok(adminToken, 'Admin token must be returned');

    // TEST 1: Atomic numbering format customization & concurrent stress test
    await test('Test 1: Atomic numbering — custom format & 20 concurrent allocations', async () => {
      const seqUpdate = await req('PUT', '/api/sequences/job_order', adminToken, {
        prefix: 'JOB',
        padding: 5,
        separator: '-',
        include_year: 1,
      });
      assert.equal(seqUpdate.status, 200);
      assert.equal(seqUpdate.json.sequence.prefix, 'JOB');
      assert.equal(seqUpdate.json.sequence.include_year, 1);

      const generated = await Promise.all(
        Array.from({ length: 20 }, () =>
          Promise.resolve(allocateDocumentNumber('job_order', 'job_orders', 'order_number', 'JO'))
        )
      );
      const unique = new Set(generated);
      assert.equal(unique.size, 20, 'Concurrent allocations must produce 20 unique numbers');
      for (const code of generated) {
        assert.match(code, /^JOB-\d{4}-\d{5}$/, `Unexpected format: ${code}`);
      }

      // Restore clean prefix
      await req('PUT', '/api/sequences/job_order', adminToken, {
        prefix: 'JO',
        padding: 4,
        separator: '-',
        include_year: 0,
      });
    });

    let customerId = 0;
    let orderId = 0;
    let slipId = 0;
    let invoiceId = 0;
    let firstOrderNumber = '';

    // TEST 2: Core ERP workflow (Customer -> Multi-item JO -> Machine Slip -> Invoice -> Duplicate guard -> Payment -> Ledger)
    await test('Test 2: Full printing workflow & ledger reconciliation', async () => {
      const cRes = await req('POST', '/api/customers', adminToken, {
        name: 'QA Offset Client',
        company_name: 'QA Packaging Ltd',
        mobile: '0300-5550199',
        customer_type: 'Corporate',
        opening_balance: 5000,
      });
      assert.equal(cRes.status, 201);
      customerId = Number(cRes.json.customer.id);

      const joRes = await req('POST', '/api/job-orders', adminToken, {
        customer_id: customerId,
        order_date: '2026-12-20',
        due_date: '2026-12-28',
        priority: 'Urgent',
        discount_amount: 1000,
        advance_received: 0,
        notes: 'Print crisp CMYK',
        items: [
          {
            product_name: 'Brochures A4',
            quantity: 1000,
            unit: 'pcs',
            paper_type: 'Art Paper',
            gsm: '170 GSM',
            paper_size: 'A4',
            printing_colours: 'CMYK 4+4',
            printing_sides: 'Double Sided',
            finishing: 'Matte Lamination',
            unit_rate: 25,
          },
          {
            product_name: 'Business Cards',
            quantity: 500,
            unit: 'pcs',
            paper_type: 'Art Card',
            gsm: '300 GSM',
            paper_size: '3.5 x 2 in',
            printing_colours: 'CMYK',
            printing_sides: 'Double Sided',
            finishing: 'Spot UV',
            unit_rate: 10,
          },
        ],
      });
      assert.equal(joRes.status, 201, `JO create failed: ${JSON.stringify(joRes.json)}`);
      orderId = Number(joRes.json.job_order.id);
      firstOrderNumber = String(joRes.json.job_order.order_number);
      assert.equal(Number(joRes.json.job_order.total_amount), 29000);

      // Send to machine (create a QA press machine since production DB starts with no demo machines)
      const machinesRes = await req('GET', '/api/master-data/machines', adminToken);
      let machineId = Number(machinesRes.json.items?.[0]?.id || 0);
      if (!machineId) {
        const createMachineRes = await req('POST', '/api/master-data/machines', adminToken, {
          code: 'MCH-QA-1',
          name: 'QA Offset Press',
          model: '4-Colour',
          capacity: '10,000 sheets/hr',
          status: 'Operational',
          assigned_operator: 'Ali Operator',
        });
        assert.equal(createMachineRes.status, 201, `Create machine failed: ${JSON.stringify(createMachineRes.json)}`);
        machineId = Number(createMachineRes.json.id || createMachineRes.json.item?.id || 0);
      }
      const stmRes = await req('POST', `/api/job-orders/${orderId}/assign-machine`, adminToken, {
        machine_id: machineId,
        operator_name: 'Ali Operator',
        production_notes: 'Check cyan density carefully',
      });
      assert.equal(stmRes.status, 201, `Send to machine failed: ${JSON.stringify(stmRes.json)}`);
      slipId = Number(stmRes.json.slip.id);

      // Create invoice from order
      const invRes = await req('POST', `/api/job-orders/${orderId}/create-invoice`, adminToken, {
        invoice_date: '2026-12-21',
        due_date: '2026-12-30',
        tax_amount: 0,
      });
      assert.equal(invRes.status, 201, `Invoice create failed: ${JSON.stringify(invRes.json)}`);
      invoiceId = Number(invRes.json.invoice.id);
      assert.equal(Number(invRes.json.invoice.total_amount), 29000);

      // Duplicate invoice guard
      const dupRes = await req('POST', `/api/job-orders/${orderId}/create-invoice`, adminToken, {
        invoice_date: '2026-12-21',
      });
      assert.equal(dupRes.status, 409, 'Duplicate invoice for same job order must return 409');

      // Record partial payment
      const payRes = await req('POST', '/api/payments', adminToken, {
        customer_id: customerId,
        invoice_id: invoiceId,
        payment_date: '2026-12-22',
        amount: 14000,
        method: 'Bank Transfer',
        reference_no: 'TXN-QA-1',
      });
      assert.equal(payRes.status, 201, `Payment create failed: ${JSON.stringify(payRes.json)}`);

      // Reconcile ledger: Opening 5000 + Invoice 29000 - Payment 14000 = 20000
      const profRes = await req('GET', `/api/customers/${customerId}/profile`, adminToken);
      assert.equal(profRes.status, 200);
      assert.equal(Number(profRes.json.summary.pending_balance), 20000);
    });

    // TEST 3: Machine Production Slip Confidentiality (API payload strictly production-only)
    await test('Test 3: Machine Production Slip contains zero financial fields', async () => {
      const slipRes = await req('GET', `/api/machine-slips/${slipId}`, adminToken);
      assert.equal(slipRes.status, 200);
      const rawJson = JSON.stringify(slipRes.json.slip).toLowerCase();
      const forbiddenKeys = [
        'unit_price',
        'unit_rate',
        'total_amount',
        'line_total',
        'subtotal',
        'discount_amount',
        'advance_received',
        'remaining_balance',
        'paid_amount',
        'profit',
        'payment',
      ];
      for (const k of forbiddenKeys) {
        assert.ok(!rawJson.includes(`"${k}"`), `Machine slip leaked forbidden financial key: ${k}`);
      }
      assert.ok(!rawJson.includes('29000'), 'Machine slip leaked order total amount');
      assert.ok(!rawJson.includes('14000'), 'Machine slip leaked payment amount');
      assert.ok(!rawJson.includes('20000'), 'Machine slip leaked customer balance');
    });

    // TEST 4: RBAC & Machine Operator financial masking
    await test('Test 4: RBAC & Machine Operator financial masking', async () => {
      const rolesRes = await req('GET', '/api/roles', adminToken);
      const opRole = (rolesRes.json.roles as Array<{ id: number; name: string }>).find(
        (r) => r.name === 'Machine Operator'
      );
      assert.ok(opRole, 'Machine Operator role must exist');

      const uRes = await req('POST', '/api/users', adminToken, {
        username: 'press_op_qa',
        full_name: 'Press Operator QA',
        email: 'op@usprintings.local',
        password: 'OpPassword#2026',
        role_id: opRole.id,
        is_active: 1,
      });
      assert.equal(uRes.status, 201);

      const opLogin = await req('POST', '/api/auth/login', undefined, {
        username: 'press_op_qa',
        password: 'OpPassword#2026',
      });
      assert.equal(opLogin.status, 200);
      const opToken = String(opLogin.json.token);

      // List job orders — financials must be masked
      const opOrders = await req('GET', '/api/job-orders', opToken);
      assert.equal(opOrders.status, 200);
      const found = (opOrders.json.job_orders as any[]).find((o) => o.id === orderId);
      assert.ok(found, 'Operator should see job order');
      assert.equal(found.financials_restricted, true);
      assert.equal(found.total_amount, 0);
      assert.equal(found.unit_price, 0);

      // Detail job order — items masked too
      const opDetail = await req('GET', `/api/job-orders/${orderId}`, opToken);
      assert.equal(opDetail.status, 200);
      assert.equal(opDetail.json.job_order.financials_restricted, true);
      for (const it of opDetail.json.items || []) {
        assert.equal(it.unit_rate, 0);
        assert.equal(it.line_total, 0);
      }

      // Restricted endpoints must return 403
      assert.equal((await req('GET', '/api/audit-logs', opToken)).status, 403);
      assert.equal((await req('GET', '/api/reports/analytics', opToken)).status, 403);
      assert.equal((await req('GET', '/api/backups', opToken)).status, 403);
    });

    // TEST 5: Custom Role creation & Administrator protection
    await test('Test 5: Custom role create/update & Administrator guard', async () => {
      const rolesRes = await req('GET', '/api/roles', adminToken);
      const adminRole = (rolesRes.json.roles as Array<{ id: number; name: string }>).find(
        (r) => r.name === 'Administrator'
      )!;
      const denyAdminEdit = await req('PUT', `/api/roles/${adminRole.id}`, adminToken, {
        permissions: ['dashboard.view'],
      });
      assert.equal(denyAdminEdit.status, 400, 'Administrator role must not be restricted');

      const createRole = await req('POST', '/api/roles', adminToken, {
        name: 'Dispatch Coordinator QA',
        description: 'Tracks ready orders and delivery challans',
        permissions: ['dashboard.view', 'orders.manage'],
      });
      assert.equal(createRole.status, 201);
      const roleId = Number(createRole.json.id);

      const updateRole = await req('PUT', `/api/roles/${roleId}`, adminToken, {
        description: 'Updated dispatch role',
        permissions: ['dashboard.view', 'orders.manage', 'customers.view'],
      });
      assert.equal(updateRole.status, 200);
    });

    // TEST 6: Advanced Analytics across all 7 presets & accounting honesty
    await test('Test 6: Analytics API all 7 presets & accrual vs cash verification', async () => {
      for (const preset of ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year']) {
        const r = await req('GET', `/api/reports/analytics?preset=${preset}`, adminToken);
        assert.equal(r.status, 200, `Preset ${preset} failed`);
        assert.ok(r.json.accounting_note, 'Accounting note must be present');
      }
      const custom = await req('GET', '/api/reports/analytics?preset=custom&from=2026-01-01&to=2026-12-31', adminToken);
      assert.equal(custom.status, 200);
      assert.ok(custom.json.summary.total_sales >= 29000, 'Invoiced sales should include QA invoice');
      assert.ok(custom.json.summary.total_payments >= 14000, 'Cash received should include QA payment');
      assert.ok(custom.json.summary.total_payments < custom.json.summary.total_sales || custom.json.summary.outstanding_receivables >= 20000);
      const expectedProfit =
        Number(custom.json.summary.total_sales) -
        Number(custom.json.summary.total_purchases) -
        Number(custom.json.summary.total_expenses);
      assert.equal(Number(custom.json.summary.net_profit), expectedProfit);
    });

    // TEST 7: Backup, Verify, Corrupt Upload Rejection, and Safe Restore Round-Trip
    await test('Test 7: Backup snapshot, verify, corrupt upload guard & restore', async () => {
      const bRes = await req('POST', '/api/backups', adminToken, { notes: 'Pre-mutation QA snapshot' });
      assert.equal(bRes.status, 201);
      const snapName = String(bRes.json.backup.filename);

      const verifyRes = await req('POST', `/api/backups/${snapName}/verify`, adminToken);
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.json.verification.ok, true);

      // Corrupt upload must be rejected
      const badUpload = await req('POST', '/api/backups/upload', adminToken, {
        content_base64: Buffer.from('not-a-real-sqlite-file-'.repeat(100)).toString('base64'),
      });
      assert.equal(badUpload.status, 400);

      // Create a post-snapshot customer, then restore snapshot and confirm rollback
      const extraCust = await req('POST', '/api/customers', adminToken, {
        name: 'Temporary Rollback Customer',
        mobile: '0300-0000000',
        customer_type: 'Walk-in',
      });
      assert.equal(extraCust.status, 201);
      const extraId = Number(extraCust.json.customer.id);

      const restoreRes = await req('POST', '/api/backups/restore', adminToken, { filename: snapName });
      assert.equal(restoreRes.status, 200, `Restore failed: ${JSON.stringify(restoreRes.json)}`);
      assert.ok(restoreRes.json.safetyBackupFilename, 'Safety backup must be created before restore');

      const afterCheck = await req('GET', `/api/customers/${extraId}/profile`, adminToken);
      assert.equal(afterCheck.status, 404, 'Post-snapshot customer should not exist after restoring snapshot');

      // Ensure our original QA customer and live DB integrity are intact
      assert.equal((await req('GET', `/api/customers/${customerId}/profile`, adminToken)).status, 200);
      assert.equal(verifyLiveDatabaseIntegrity().ok, true);
    });

    // TEST 8: Expenses, Suppliers, Purchases, Employees & Salaries persistence
    await test('Test 8: Expenses, Suppliers, Purchases & Payroll persistence', async () => {
      const expRes = await req('POST', '/api/expenses', adminToken, {
        category: 'Electricity & Utilities',
        title: 'Press Generator Diesel',
        vendor: 'Local Pump',
        amount: 4500,
        payment_method: 'Cash',
        expense_date: '2026-12-22',
      });
      assert.equal(expRes.status, 201);

      const supRes = await req('POST', '/api/suppliers', adminToken, {
        name: 'QA Paper House',
        company_name: 'QA Mills Pvt',
        phone: '042-111222',
        category: 'Paper & Board',
        opening_balance: 2000,
      });
      assert.equal(supRes.status, 201);
      const supId = Number(supRes.json.supplier.id);

      const poRes = await req('POST', '/api/purchases', adminToken, {
        supplier_id: supId,
        item_description: '170 GSM Art Paper Reams',
        quantity: 10,
        unit_cost: 800,
        paid_amount: 3000,
        purchase_date: '2026-12-22',
        status: 'Received',
      });
      assert.equal(poRes.status, 201);

      const sLedger = await req('GET', `/api/suppliers/${supId}/ledger`, adminToken);
      assert.equal(sLedger.status, 200);
      assert.equal(Number(sLedger.json.summary.pending_payable), 7000);
    });

    // TEST 9: Multi-client concurrent HTTP LAN read/write
    await test('Test 9: Multi-client concurrent HTTP requests', async () => {
      const results = await Promise.all([
        req('GET', '/api/customers', adminToken),
        req('GET', '/api/job-orders', adminToken),
        req('GET', '/api/invoices', adminToken),
        req('GET', '/api/dashboard', adminToken),
        req('GET', `/api/search?q=${encodeURIComponent(firstOrderNumber)}`, adminToken),
      ]);
      for (const r of results) {
        assert.equal(r.status, 200, 'Concurrent LAN request must succeed');
      }
      assert.equal(verifyLiveDatabaseIntegrity().ok, true);
    });

    // TEST 10: Audit log search, LAN info & health endpoint
    await test('Test 10: Audit log search, LAN diagnostics & health check', async () => {
      const health = await req('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.json.app_version, '3.0.0');

      const lanInfo = await req('GET', '/api/system/lan-info', adminToken);
      assert.equal(lanInfo.status, 200);
      assert.equal(lanInfo.json.integrity.ok, true);

      const audit = await req('GET', '/api/audit-logs?q=RESTORE', adminToken);
      assert.equal(audit.status, 200);
      assert.ok(audit.json.logs.length >= 1, 'Restore action must be recorded in audit logs');
    });

    // Verify backup file helper directly
    const directBackup = createDatabaseBackup('e2e-direct', 'Direct helper test');
    const verified = verifyBackupFile(path.resolve(path.dirname(tmpDbPath), 'backups', directBackup.filename));
    assert.equal(verified.ok, true);

    console.log(`\nALL ${passed}/10 PART 3 E2E TESTS PASSED`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('PART 3 E2E TEST FAILED:', err);
  closeDbSafe();
  process.exit(1);
});

function closeDbSafe() {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
}
