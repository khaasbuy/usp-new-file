import type {
  AnalyticsReportData,
  CompanySettings,
  CustomerProfileData,
  DashboardData,
  Expense,
  Invoice,
  JobOrder,
  JobOrderItem,
  MachineSlip,
  Payment,
  Purchase,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
} from '../types/erp';

export type AnalyticsPrintTab =
  | 'overview'
  | 'customers'
  | 'products'
  | 'production'
  | 'pending'
  | 'expenses'
  | 'salaries'
  | 'suppliers'
  | 'methods';

export type PrintableDocument =
  | {
      kind: 'job-order';
      order: JobOrder;
      items: JobOrderItem[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'delivery-doc';
      order: JobOrder;
      items: JobOrderItem[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'machine-slip';
      slip: MachineSlip;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'invoice';
      invoice: Invoice;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'payment-receipt';
      payment: Payment;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'customer-ledger';
      profile: CustomerProfileData;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'expenses';
      expenses: Expense[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'purchases';
      purchases: Purchase[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'supplier-ledger';
      supplier: Supplier;
      ledger: SupplierLedgerEntry[];
      pendingPayable: number;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'salary-slip';
      salary: SalaryPayment;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'analytics-report';
      data: AnalyticsReportData;
      tab: AnalyticsPrintTab;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'business-summary';
      dashboard: DashboardData;
      settings: Partial<CompanySettings>;
    };

type PrintListener = (doc: PrintableDocument | null) => void;

let activeDoc: PrintableDocument | null = null;
const listeners = new Set<PrintListener>();

function emit() {
  for (const listener of listeners) {
    listener(activeDoc);
  }
}

export function getActivePrintDocument(): PrintableDocument | null {
  return activeDoc;
}

export function subscribePrintDocument(listener: PrintListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Queues a clean, formatted business document into the dedicated `#erp-print-root`
 * container and opens the native browser/OS print dialog via `window.print()`.
 * Never downloads a PDF file and never hardcodes a printer name or paper size.
 */
export function printDocument(doc: PrintableDocument): void {
  activeDoc = doc;
  emit();
}

export function clearPrintDocument(): void {
  activeDoc = null;
  if (typeof document !== 'undefined') {
    document.documentElement.removeAttribute('data-printing');
    document.documentElement.removeAttribute('data-print-kind');
  }
  emit();
}
