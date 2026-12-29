import test from 'node:test';
import assert from 'node:assert/strict';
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
  formatCurrency,
  formatDisplayDate,
  generateDocumentCode,
} from './erpMath';

test('formatCurrency formats PKR amounts cleanly and supports compact notation', () => {
  assert.equal(formatCurrency(125000, 'PKR'), 'PKR 125,000');
  assert.equal(formatCurrency(0, 'PKR'), 'PKR 0');
  assert.equal(formatCurrency(1500000, 'PKR', true), 'PKR 1.50M');
  assert.equal(formatCurrency(45200, 'PKR', true), 'PKR 45.2K');
});

test('formatDisplayDate respects configured date format presets', () => {
  assert.equal(formatDisplayDate('2026-12-25', 'DD-MM-YYYY'), '25-12-2026');
  assert.equal(formatDisplayDate('2026-12-25', 'YYYY-MM-DD'), '2026-12-25');
  assert.equal(formatDisplayDate('2026-12-25', 'MM/DD/YYYY'), '12/25/2026');
  assert.equal(formatDisplayDate('2026-12-25', 'DD MMM YYYY'), '25 Dec 2026');
  assert.equal(formatDisplayDate(null), '—');
});

test('generateDocumentCode strips trailing dashes and pads sequentially', () => {
  assert.equal(generateDocumentCode('CUST', 0, 4), 'CUST-0001');
  assert.equal(generateDocumentCode('INV-', 12, 4), 'INV-0013');
  assert.equal(generateDocumentCode('MS', 4, 4), 'MS-0005');
});

test('calculatePendingBalance includes opening balance, invoices, adjustments, and payments', () => {
  assert.equal(calculatePendingBalance(45000, 350000, 200000), 195000);
  assert.equal(calculatePendingBalance(10000, 100000, 50000, 5000, 15000), 50000);
  assert.equal(calculatePendingBalance(0, 100000, 100000), 0);
  assert.equal(calculateProfit(472000, 124500), 347500);
  assert.equal(calculateProfit(80000, 120000), -40000);
});

test('deriveInvoiceStatus resolves Unpaid, Partially Paid, Paid, and Cancelled correctly', () => {
  assert.equal(deriveInvoiceStatus(100000, 0), 'Unpaid');
  assert.equal(deriveInvoiceStatus(100000, 40000), 'Partially Paid');
  assert.equal(deriveInvoiceStatus(100000, 100000), 'Paid');
  assert.equal(deriveInvoiceStatus(100000, 100000, true), 'Cancelled');
});

test('buildCustomerLedger orders events, skips cancelled invoices, and avoids double-counting memo orders', () => {
  const ledger = buildCustomerLedger(
    10000,
    '2026-07-01',
    [
      { id: 1, invoice_number: 'INV-1001', invoice_date: '2026-07-10', total_amount: 50000, status: 'Partially Paid', notes: 'Brochures' },
      { id: 2, invoice_number: 'INV-1002', invoice_date: '2026-07-15', total_amount: 20000, status: 'Cancelled', notes: 'Cancelled' },
    ],
    [
      { id: 1, receipt_number: 'REC-2001', payment_date: '2026-07-12', amount: 25000, method: 'Bank Transfer', reference_no: 'TXN-9' },
    ],
    [
      { id: 1, adjustment_number: 'ADJ-0001', adjustment_date: '2026-07-11', type: 'Credit', amount: 2000, reason: 'Paper shade discount' },
    ],
    [
      { id: 1, order_number: 'JO-1001', order_date: '2026-07-08', product_name: 'Brochures', total_amount: 50000, status: 'Completed' },
    ]
  );

  assert.equal(ledger.length, 5);
  assert.equal(ledger[0].entry_type, 'Opening Balance');
  assert.equal(ledger[0].balance, 10000);
  // Job order is memo only, balance unchanged
  assert.equal(ledger[1].entry_type, 'Job Order');
  assert.equal(ledger[1].balance, 10000);
  assert.equal(ledger[1].is_memo, true);
  assert.equal(ledger[2].ref_number, 'INV-1001');
  assert.equal(ledger[2].balance, 60000);
  assert.equal(ledger[3].ref_number, 'ADJ-0001');
  assert.equal(ledger[3].balance, 58000);
  assert.equal(ledger[4].ref_number, 'REC-2001');
  assert.equal(ledger[4].balance, 33000);
});

test('buildSupplierLedger tracks opening balance, purchases, and supplier payments', () => {
  const ledger = buildSupplierLedger(
    15000,
    '2026-10-01',
    [
      { id: 1, purchase_number: 'PO-5001', purchase_date: '2026-10-05', item_description: 'Art Paper', total_amount: 100000, status: 'Received' },
    ],
    [
      { id: 1, payment_number: 'SPY-0001', payment_date: '2026-10-12', amount: 40000, method: 'Bank Transfer', reference_no: 'HBL-1' },
    ]
  );
  assert.equal(ledger.length, 3);
  assert.equal(ledger[0].balance, 15000);
  assert.equal(ledger[1].balance, 115000);
  assert.equal(ledger[2].balance, 75000);
});

test('calculateOrderFinancials handles multi-line totals, discount clamping, and advance', () => {
  const res = calculateOrderFinancials(
    [
      { quantity: 1000, unit_rate: 15 },
      { quantity: 500, unit_rate: 20 },
    ],
    2000,
    10000
  );
  assert.equal(res.subtotal, 25000);
  assert.equal(res.discount, 2000);
  assert.equal(res.total, 23000);
  assert.equal(res.advance, 10000);
  assert.equal(res.remaining, 13000);
});

test('calculateSalaryTotals computes net payable, remaining, and payroll status', () => {
  const partial = calculateSalaryTotals({
    baseSalary: 60000,
    bonus: 5000,
    advanceAmount: 10000,
    deductions: 2000,
    paidAmount: 30000,
  });
  assert.equal(partial.netPayable, 53000);
  assert.equal(partial.remainingSalary, 23000);
  assert.equal(partial.status, 'Partially Paid');

  const paid = calculateSalaryTotals({
    baseSalary: 50000,
    bonus: 0,
    advanceAmount: 0,
    deductions: 0,
    paidAmount: 50000,
  });
  assert.equal(paid.remainingSalary, 0);
  assert.equal(paid.status, 'Paid');
});

test('calculateJobOrderTotal clamps negative inputs safely', () => {
  assert.equal(calculateJobOrderTotal(2500, 14.5), 36250);
  assert.equal(calculateJobOrderTotal(-10, 50), 0);
});

test('canSafelyDeleteCustomer blocks deletion when linked accounting records exist', () => {
  const blocked = canSafelyDeleteCustomer({ jobOrders: 2, invoices: 1, payments: 0 });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /2 job order/);
  assert.match(blocked.reason, /1 invoice/);

  const allowed = canSafelyDeleteCustomer({ jobOrders: 0, invoices: 0, payments: 0 });
  assert.equal(allowed.allowed, true);
});
