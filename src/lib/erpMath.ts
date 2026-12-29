import type { LedgerEntry, SupplierLedgerEntry } from '../types/erp';

/**
 * Formats a numeric value in the configured ERP currency (default PKR).
 */
export function formatCurrency(amount: number, currency = 'PKR', compact = false): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (compact) {
    const abs = Math.abs(safe);
    const sign = safe < 0 ? '-' : '';
    if (abs >= 1_000_000) {
      return `${sign}${currency} ${(abs / 1_000_000).toFixed(2)}M`;
    }
    if (abs >= 1_000) {
      return `${sign}${currency} ${(abs / 1_000).toFixed(1)}K`;
    }
  }
  const formatted = new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(safe);
  return `${currency} ${formatted}`;
}

/**
 * Formats an ISO date string (YYYY-MM-DD or full timestamp) using settings format.
 */
export function formatDisplayDate(input: string | null | undefined, format = 'DD-MM-YYYY'): string {
  if (!input) return '—';
  const datePart = input.slice(0, 10);
  const parts = datePart.split('-');
  if (parts.length !== 3) return input;
  const [yyyy, mm, dd] = parts;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdx = Math.max(0, Math.min(11, parseInt(mm, 10) - 1));
  switch (format) {
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${yyyy}`;
    case 'YYYY-MM-DD':
      return `${yyyy}-${mm}-${dd}`;
    case 'DD MMM YYYY':
      return `${dd} ${months[monthIdx]} ${yyyy}`;
    case 'DD-MM-YYYY':
    default:
      return `${dd}-${mm}-${yyyy}`;
  }
}

/**
 * Generates the next sequential document code given a prefix and current max numeric suffix.
 */
export function generateDocumentCode(prefix: string, lastSequence: number, pad = 4): string {
  const cleanPrefix = (prefix || 'DOC').trim().replace(/-+$/, '');
  const next = Math.max(1, Math.floor(lastSequence) + 1);
  return `${cleanPrefix}-${String(next).padStart(pad, '0')}`;
}

/**
 * Single authoritative customer pending balance calculation.
 * Includes opening balance, non-cancelled invoices, debit/credit adjustments, and payments.
 */
export function calculatePendingBalance(
  openingBalance: number,
  totalInvoiced: number,
  totalPaid: number,
  debitAdjustments = 0,
  creditAdjustments = 0
): number {
  const result =
    (Number(openingBalance) || 0) +
    (Number(totalInvoiced) || 0) +
    (Number(debitAdjustments) || 0) -
    (Number(creditAdjustments) || 0) -
    (Number(totalPaid) || 0);
  return Math.round(result * 100) / 100;
}

/**
 * Calculates net monthly profit from sales and expenses.
 */
export function calculateProfit(sales: number, expenses: number): number {
  return Math.round(((Number(sales) || 0) - (Number(expenses) || 0)) * 100) / 100;
}

/**
 * Calculates invoice status based on total amount, amount paid, and cancelled flag.
 */
export function deriveInvoiceStatus(
  totalAmount: number,
  paidAmount: number,
  cancelled = false
): 'Unpaid' | 'Partially Paid' | 'Paid' | 'Cancelled' {
  if (cancelled) return 'Cancelled';
  const total = Number(totalAmount) || 0;
  const paid = Number(paidAmount) || 0;
  if (total <= 0) return 'Paid';
  if (paid >= total - 0.005) return 'Paid';
  if (paid > 0) return 'Partially Paid';
  return 'Unpaid';
}

/**
 * Calculates net payable & remaining salary for payroll disbursements.
 */
export function calculateSalaryTotals(input: {
  baseSalary: number;
  bonus: number;
  advanceAmount: number;
  deductions: number;
  paidAmount: number;
}): { netPayable: number; remainingSalary: number; status: 'Paid' | 'Partially Paid' | 'Pending' } {
  const base = Math.max(0, Number(input.baseSalary) || 0);
  const bonus = Math.max(0, Number(input.bonus) || 0);
  const advance = Math.max(0, Number(input.advanceAmount) || 0);
  const deductions = Math.max(0, Number(input.deductions) || 0);
  const paid = Math.max(0, Number(input.paidAmount) || 0);

  const netPayable = Math.max(0, Math.round((base + bonus - advance - deductions) * 100) / 100);
  const remainingSalary = Math.max(0, Math.round((netPayable - paid) * 100) / 100);

  let status: 'Paid' | 'Partially Paid' | 'Pending' = 'Pending';
  if (netPayable <= 0 || paid >= netPayable - 0.005) {
    status = 'Paid';
  } else if (paid > 0) {
    status = 'Partially Paid';
  }
  return { netPayable, remainingSalary, status };
}

/**
 * Builds a chronological running-balance customer ledger from opening balance,
 * invoices, payments, credit/debit adjustments, and informational job order events.
 * Job orders appear as memo rows (do not double-count against invoice debits).
 */
export function buildCustomerLedger(
  openingBalance: number,
  registrationDate: string,
  invoices: Array<{ id: number; invoice_number: string; invoice_date: string; total_amount: number; status: string; notes?: string }>,
  payments: Array<{ id: number; receipt_number: string; payment_date: string; amount: number; method: string; reference_no?: string }>,
  adjustments: Array<{ id: number; adjustment_number: string; adjustment_date: string; type: 'Debit' | 'Credit'; amount: number; reason?: string }> = [],
  jobOrders: Array<{ id: number; order_number: string; order_date: string; product_name: string; total_amount: number; status: string }> = []
): LedgerEntry[] {
  const rawEvents: Array<{
    id: string;
    date: string;
    sortOrder: number;
    ref_number: string;
    entry_type: LedgerEntry['entry_type'];
    description: string;
    debit: number;
    credit: number;
    is_memo?: boolean;
  }> = [];

  rawEvents.push({
    id: 'opening',
    date: registrationDate || '2026-01-01',
    sortOrder: 0,
    ref_number: 'OPEN-BAL',
    entry_type: 'Opening Balance',
    description: 'Brought forward opening account balance',
    debit: openingBalance > 0 ? openingBalance : 0,
    credit: openingBalance < 0 ? Math.abs(openingBalance) : 0,
  });

  for (const jo of jobOrders) {
    if (jo.status === 'Cancelled') continue;
    rawEvents.push({
      id: `jo-${jo.id}`,
      date: jo.order_date,
      sortOrder: 1,
      ref_number: jo.order_number,
      entry_type: 'Job Order',
      description: `Order booked (memo): ${jo.product_name} · ${jo.status} (Est. ${jo.total_amount.toLocaleString()})`,
      debit: 0,
      credit: 0,
      is_memo: true,
    });
  }

  for (const inv of invoices) {
    if (inv.status === 'Cancelled' || inv.status === 'Void') continue;
    rawEvents.push({
      id: `inv-${inv.id}`,
      date: inv.invoice_date,
      sortOrder: 2,
      ref_number: inv.invoice_number,
      entry_type: 'Invoice',
      description: inv.notes?.trim() ? `Sales invoice — ${inv.notes.trim()}` : 'Sales invoice issued',
      debit: Number(inv.total_amount) || 0,
      credit: 0,
    });
  }

  for (const adj of adjustments) {
    const amt = Math.max(0, Number(adj.amount) || 0);
    rawEvents.push({
      id: `adj-${adj.id}`,
      date: adj.adjustment_date,
      sortOrder: 3,
      ref_number: adj.adjustment_number,
      entry_type: adj.type === 'Debit' ? 'Debit Adjustment' : 'Credit Adjustment',
      description: adj.reason?.trim() || `${adj.type} adjustment posted`,
      debit: adj.type === 'Debit' ? amt : 0,
      credit: adj.type === 'Credit' ? amt : 0,
    });
  }

  for (const pay of payments) {
    rawEvents.push({
      id: `pay-${pay.id}`,
      date: pay.payment_date,
      sortOrder: 4,
      ref_number: pay.receipt_number,
      entry_type: 'Payment',
      description: `Payment via ${pay.method}${pay.reference_no ? ` (${pay.reference_no})` : ''}`,
      debit: 0,
      credit: Number(pay.amount) || 0,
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
      is_memo: ev.is_memo,
    };
  });
}

/**
 * Builds a chronological supplier payable ledger.
 */
export function buildSupplierLedger(
  openingBalance: number,
  createdDate: string,
  purchases: Array<{ id: number; purchase_number: string; purchase_date: string; item_description: string; total_amount: number; status: string }>,
  payments: Array<{ id: number; payment_number: string; payment_date: string; amount: number; method: string; reference_no?: string }>
): SupplierLedgerEntry[] {
  const events: Array<{
    id: string;
    date: string;
    sortOrder: number;
    ref_number: string;
    entry_type: SupplierLedgerEntry['entry_type'];
    description: string;
    debit: number;
    credit: number;
  }> = [];

  events.push({
    id: 'sup-open',
    date: createdDate.slice(0, 10) || '2026-01-01',
    sortOrder: 0,
    ref_number: 'OPEN-BAL',
    entry_type: 'Opening Balance',
    description: 'Brought forward payable balance',
    debit: openingBalance > 0 ? openingBalance : 0,
    credit: openingBalance < 0 ? Math.abs(openingBalance) : 0,
  });

  for (const pu of purchases) {
    if (pu.status === 'Cancelled') continue;
    events.push({
      id: `pu-${pu.id}`,
      date: pu.purchase_date,
      sortOrder: 1,
      ref_number: pu.purchase_number,
      entry_type: 'Purchase',
      description: pu.item_description,
      debit: Number(pu.total_amount) || 0,
      credit: 0,
    });
  }

  for (const pay of payments) {
    events.push({
      id: `spay-${pay.id}`,
      date: pay.payment_date,
      sortOrder: 2,
      ref_number: pay.payment_number,
      entry_type: 'Payment',
      description: `Paid via ${pay.method}${pay.reference_no ? ` (${pay.reference_no})` : ''}`,
      debit: 0,
      credit: Number(pay.amount) || 0,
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
      balance: running,
    };
  });
}

/**
 * Computes job order line total safely with non-negative bounds.
 */
export function calculateJobOrderTotal(quantity: number, unitPrice: number): number {
  const q = Math.max(0, Number(quantity) || 0);
  const p = Math.max(0, Number(unitPrice) || 0);
  return Math.round(q * p * 100) / 100;
}

/**
 * Computes multi-line order financial summary with discount and advance received.
 */
export function calculateOrderFinancials(
  items: Array<{ quantity: number; unit_rate: number }>,
  discountAmount: number,
  advanceReceived: number
): { subtotal: number; discount: number; total: number; advance: number; remaining: number } {
  const subtotal = Math.round(
    items.reduce((sum, it) => sum + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100
  ) / 100;
  const discount = Math.max(0, Math.min(subtotal, Number(discountAmount) || 0));
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
  const advance = Math.max(0, Number(advanceReceived) || 0);
  const remaining = Math.round((total - advance) * 100) / 100;
  return { subtotal, discount, total, advance, remaining };
}

/**
 * Validates whether a customer record can be safely deleted (no linked orders, invoices, or payments).
 */
export function canSafelyDeleteCustomer(linkedCounts: {
  jobOrders: number;
  invoices: number;
  payments: number;
}): { allowed: boolean; reason: string } {
  const total = linkedCounts.jobOrders + linkedCounts.invoices + linkedCounts.payments;
  if (total === 0) {
    return { allowed: true, reason: '' };
  }
  const parts: string[] = [];
  if (linkedCounts.jobOrders > 0) parts.push(`${linkedCounts.jobOrders} job order(s)`);
  if (linkedCounts.invoices > 0) parts.push(`${linkedCounts.invoices} invoice(s)`);
  if (linkedCounts.payments > 0) parts.push(`${linkedCounts.payments} payment(s)`);
  return {
    allowed: false,
    reason: `Cannot delete customer with linked ${parts.join(', ')}. Mark the customer as Inactive instead to preserve accounting history.`,
  };
}
