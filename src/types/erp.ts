export type NavModuleId =
  | 'dashboard'
  | 'customers'
  | 'customer-profile'
  | 'job-orders'
  | 'invoices'
  | 'payments'
  | 'customer-ledger'
  | 'products'
  | 'machines'
  | 'expenses'
  | 'purchases'
  | 'suppliers'
  | 'employees'
  | 'salaries'
  | 'reports'
  | 'settings'
  | 'backups'
  | 'users';

export type JobOrderStatus =
  | 'Pending'
  | 'Assigned'
  | 'In Production'
  | 'On Hold'
  | 'Completed'
  | 'Ready for Delivery'
  | 'Delivered'
  | 'Cancelled';

export type InvoiceStatus = 'Unpaid' | 'Partially Paid' | 'Paid' | 'Cancelled';

export interface Role {
  id: number;
  name: string;
  description: string;
  is_system: number;
  permissions: string[];
}

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  email: string;
  role_id: number;
  role_name: string;
  permissions: string[];
  is_active: number;
  last_login_at: string | null;
  created_at: string;
}

export interface Customer {
  id: number;
  customer_code: string;
  name: string;
  company_name: string;
  mobile: string;
  whatsapp: string;
  address: string;
  customer_type: 'Corporate' | 'Commercial' | 'Agency' | 'Walk-in' | 'Educational' | 'Government';
  opening_balance: number;
  notes: string;
  registration_date: string;
  is_active: number;
  created_at: string;
  updated_at: string;
  total_invoiced?: number;
  total_paid?: number;
  total_adjustments?: number;
  pending_balance?: number;
  job_order_count?: number;
}

export interface ProductionExtraField {
  label: string;
  value: string;
}

export type CustomProductionFieldType = 'text' | 'number' | 'dropdown' | 'date' | 'textarea';

export interface CustomProductionField {
  id: number;
  label: string;
  field_type: CustomProductionFieldType;
  placeholder: string;
  options: string[];
  created_at?: string;
  updated_at?: string;
}

export interface JobOrderItem {
  id?: number;
  job_order_id?: number;
  product_id: number | null;
  product_category: string;
  product_name: string;
  quantity: number;
  custom_width: string;
  custom_height: string;
  unit: string;
  paper_type: string;
  gsm: string;
  paper_size: string;
  printing_colours: string;
  printing_sides: string;
  machine_id: number | null;
  machine_name?: string;
  finishing: string;
  special_instructions: string;
  extra_fields?: ProductionExtraField[];
  unit_rate: number;
  line_total: number;
}

export interface JobOrder {
  id: number;
  order_number: string;
  customer_id: number;
  customer_name?: string;
  customer_company?: string;
  customer_mobile?: string;
  customer_address?: string;
  product_id: number | null;
  product_category?: string;
  product_name: string;
  paper_type: string;
  gsm: string;
  paper_size: string;
  colour: string;
  printing_sides?: string;
  custom_width?: string;
  custom_height?: string;
  unit?: string;
  finishing: string;
  quantity: number;
  unit_price: number;
  subtotal?: number;
  discount_amount?: number;
  total_amount: number;
  advance_received?: number;
  total_paid?: number;
  remaining_balance?: number;
  machine_id?: number | null;
  machine_name?: string;
  assigned_operator?: string;
  status: JobOrderStatus;
  priority: 'Normal' | 'Urgent' | 'High';
  order_date: string;
  due_date: string;
  notes: string;
  created_at: string;
  updated_at?: string;
  items?: JobOrderItem[];
  payments?: Payment[];
  slip_count?: number;
  invoice_id?: number | null;
  invoice_number?: string | null;
  financials_restricted?: boolean;
}

/**
 * Strictly production-only machine slip payload.
 * Never contains pricing, unit rates, totals, balances, profit, or payments.
 */
export interface MachineSlip {
  id: number;
  slip_number: string;
  job_order_id: number;
  order_number: string;
  customer_name: string;
  customer_company?: string;
  machine_id: number | null;
  machine_name: string;
  operator_name: string;
  slip_date: string;
  delivery_date: string;
  production_notes: string;
  reprint_count: number;
  created_by: string;
  created_at: string;
  items: Array<{
    product_name: string;
    quantity: number;
    unit: string;
    product_size: string;
    paper_type: string;
    gsm: string;
    paper_size: string;
    printing_colours: string;
    printing_sides: string;
    finishing: string;
    special_instructions: string;
  }>;
}

export interface ProductionHistoryEntry {
  id: number;
  job_order_id: number;
  previous_status: string;
  new_status: string;
  machine_id: number | null;
  machine_name: string;
  changed_by: string;
  notes: string;
  created_at: string;
}

export interface InvoiceItem {
  id?: number;
  invoice_id?: number;
  product_id: number | null;
  product_name: string;
  description: string;
  quantity: number;
  unit: string;
  unit_rate: number;
  line_total: number;
}

export interface Invoice {
  id: number;
  invoice_number: string;
  customer_id: number;
  customer_name?: string;
  customer_company?: string;
  customer_mobile?: string;
  customer_address?: string;
  job_order_id: number | null;
  order_number?: string;
  invoice_date: string;
  due_date: string;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  total_amount: number;
  advance_amount?: number;
  payment_count?: number;
  paid_amount: number;
  status: InvoiceStatus;
  notes: string;
  created_at: string;
  items?: InvoiceItem[];
  payments?: Payment[];
  product_summary?: string;
}

export interface Payment {
  id: number;
  receipt_number: string;
  customer_id: number;
  customer_name?: string;
  customer_company?: string;
  customer_mobile?: string;
  invoice_id: number | null;
  invoice_number?: string;
  job_order_id?: number | null;
  order_number?: string;
  payment_type?: 'Advance' | 'Payment' | string;
  payment_date: string;
  amount: number;
  method: string;
  reference_no: string;
  notes: string;
  created_at: string;
}

export interface LedgerAdjustment {
  id: number;
  adjustment_number: string;
  customer_id: number;
  adjustment_date: string;
  type: 'Debit' | 'Credit';
  amount: number;
  reason: string;
  created_by: string;
  created_at: string;
}

export interface Expense {
  id: number;
  expense_number: string;
  category: string;
  title: string;
  vendor: string;
  amount: number;
  payment_method: string;
  expense_date: string;
  notes: string;
  created_at: string;
}

export interface ExpenseCategory {
  id: number;
  name: string;
  description: string;
  is_active: number;
}

export interface PaymentMethodConfig {
  id: number;
  name: string;
  is_active: number;
}

export interface Supplier {
  id: number;
  supplier_code: string;
  name: string;
  company_name: string;
  phone: string;
  category: string;
  address: string;
  opening_balance: number;
  notes?: string;
  is_active: number;
  created_at: string;
  total_purchased?: number;
  total_paid?: number;
  pending_payable?: number;
  purchases_count?: number;
  payments_count?: number;
}

export interface Purchase {
  id: number;
  purchase_number: string;
  supplier_id: number;
  supplier_name?: string;
  item_description: string;
  quantity: number;
  unit_cost: number;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  purchase_date: string;
  status: 'Received' | 'Ordered' | 'Pending' | 'Cancelled';
  notes: string;
  linked_payments_count?: number;
}

export interface SupplierPayment {
  id: number;
  payment_number: string;
  supplier_id: number;
  purchase_id: number | null;
  purchase_number?: string;
  payment_date: string;
  amount: number;
  method: string;
  reference_no: string;
  notes: string;
}

export interface SupplierLedgerEntry {
  id: string;
  date: string;
  ref_number: string;
  entry_type: 'Opening Balance' | 'Purchase' | 'Payment';
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface Employee {
  id: number;
  employee_code: string;
  full_name: string;
  designation: string;
  department: string;
  phone: string;
  address?: string;
  monthly_salary: number;
  salary_type?: 'Monthly' | 'Daily' | 'Contract';
  emergency_contact?: string;
  notes?: string;
  joining_date: string;
  is_active: number;
}

export interface SalaryPayment {
  id: number;
  employee_id: number;
  employee_code?: string;
  employee_name?: string;
  designation?: string;
  department?: string;
  month_label: string;
  base_salary: number;
  advance_amount: number;
  deductions: number;
  bonus: number;
  amount: number;
  remaining_salary: number;
  payment_date: string;
  payment_method: string;
  status: 'Paid' | 'Partially Paid' | 'Pending';
  notes: string;
}

export interface LedgerEntry {
  id: string;
  date: string;
  ref_number: string;
  entry_type:
    | 'Opening Balance'
    | 'Job Order'
    | 'Invoice'
    | 'Payment'
    | 'Debit Adjustment'
    | 'Credit Adjustment';
  description: string;
  debit: number;
  credit: number;
  balance: number;
  is_memo?: boolean;
}

export interface CustomerProfileData {
  customer: Customer;
  summary: {
    opening_balance: number;
    total_sales: number;
    total_invoiced: number;
    total_payments: number;
    total_debit_adjustments: number;
    total_credit_adjustments: number;
    pending_balance: number;
    active_orders: number;
    completed_orders: number;
  };
  job_orders: JobOrder[];
  invoices: Invoice[];
  payments: Payment[];
  machine_slips: MachineSlip[];
  adjustments: LedgerAdjustment[];
  ledger: LedgerEntry[];
  monthly_sales: Array<{ month: string; sales: number; payments: number }>;
}

export interface CompanySettings {
  company_name: string;
  tagline: string;
  logo_url: string;
  address: string;
  phone: string;
  whatsapp: string;
  email: string;
  ntn_number: string;
  invoice_footer: string;
  currency: string;
  date_format: string;
  prefix_customer: string;
  prefix_job_order: string;
  prefix_invoice: string;
  prefix_payment: string;
  prefix_expense: string;
  prefix_purchase: string;
  prefix_machine_slip?: string;
  prefix_adjustment?: string;
  prefix_supplier_payment?: string;
  theme: 'light' | 'slate';
  default_printer: string;
  db_mode: string;
  lan_server_port: string;
}

export type MasterDataKey =
  | 'machine_categories'
  | 'machines'
  | 'product_categories'
  | 'products'
  | 'paper_types'
  | 'gsm_options'
  | 'paper_sizes'
  | 'printing_colours'
  | 'finishing_options';

export interface MasterDataRecord {
  id: number;
  name: string;
  code?: string;
  description?: string;
  category_id?: number | null;
  category_name?: string;
  model?: string;
  capacity?: string;
  status?: string;
  assigned_operator?: string;
  notes?: string;
  active_orders_count?: number;
  total_orders_count?: number;
  base_rate?: number;
  unit?: string;
  default_paper_type?: string;
  default_gsm?: string;
  default_paper_size?: string;
  default_colour?: string;
  default_finishing?: string;
  default_printing_sides?: string;
  extra_fields?: Array<{ label: string; value: string }>;
  gsm_value?: number;
  dimensions?: string;
  is_active: number;
  created_at: string;
}

export interface GlobalSearchResult {
  type: 'customer' | 'product' | 'job_order' | 'invoice' | 'machine_slip' | 'payment';
  id: number;
  ref: string;
  title: string;
  subtitle: string;
  meta: string;
  customer_id?: number;
  job_order_id?: number;
}

export interface DashboardData {
  financials_restricted?: boolean;
  kpis: {
    total_sales: number;
    payments_received: number;
    pending_receivables: number;
    total_expenses: number;
    active_job_orders: number;
    total_customers: number;
    monthly_profit: number;
    current_month_sales: number;
    current_month_expenses: number;
  };
  monthly_overview: Array<{
    month: string;
    sales: number;
    expenses: number;
    payments: number;
    profit: number;
  }>;
  job_status_breakdown: Array<{
    status: string;
    count: number;
    amount: number;
  }>;
  recent_orders: JobOrder[];
  notifications: Array<{
    id: string;
    title: string;
    detail: string;
    severity: 'info' | 'warning' | 'urgent';
    date: string;
  }>;
}

export interface AuditLog {
  id: number;
  user_id: number | null;
  username: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details: string;
  created_at: string;
}

export interface BackupRecord {
  id: number;
  filename: string;
  size_bytes: number;
  created_by: string;
  notes: string;
  created_at: string;
}

export interface SystemHealth {
  ok: boolean;
  db_engine: string;
  db_path: string;
  db_connected: boolean;
  db_size_bytes: number;
  app_version: string;
  table_counts: Record<string, number>;
  timestamp: string;
}

export interface PermissionDef {
  id: number;
  code: string;
  module: string;
  label: string;
}

export interface DocumentSequence {
  seq_key: string;
  label?: string;
  prefix: string;
  last_value: number;
  padding: number;
  separator: '-' | '/' | '';
  include_year: number;
  updated_at?: string;
}

export interface IntegrityCheckResult {
  ok: boolean;
  status: string;
  checked_at: string;
  size_bytes: number;
}

export interface BackupVerificationResult {
  ok: boolean;
  status: string;
  size_bytes: number;
  tables: string[];
  counts: Record<string, number>;
}

export interface AutoBackupConfig {
  enabled: boolean;
  interval_hours: number;
  last_run: string;
}

export interface LanInfo {
  app_version: string;
  port: number;
  hostname: string;
  platform: string;
  lan_urls: string[];
  local_url: string;
  db_path: string;
  db_size_bytes: number;
  integrity: IntegrityCheckResult;
}

export interface AnalyticsReportData {
  period: { preset: string; label: string; from: string; to: string };
  accounting_note: string;
  summary: {
    total_sales: number;
    invoice_count: number;
    total_payments: number;
    payment_count: number;
    outstanding_receivables: number;
    total_expenses: number;
    total_purchases: number;
    supplier_paid_in_period: number;
    total_salaries: number;
    net_profit: number;
    net_cash_flow: number;
  };
  customer_sales: Array<{
    id: number;
    customer_code: string;
    name: string;
    company_name: string;
    invoice_count: number;
    sales: number;
    paid: number;
    unpaid: number;
  }>;
  product_sales: Array<{
    product_name: string;
    total_qty: number;
    invoice_count: number;
    revenue: number;
  }>;
  machine_orders: Array<{
    machine_name: string;
    order_count: number;
    total_qty: number;
    active_count: number;
  }>;
  job_status_breakdown: Array<{
    status: string;
    count: number;
    value: number;
  }>;
  salary_breakdown: Array<{
    employee_code: string;
    full_name: string;
    designation: string;
    month_label: string;
    base_salary: number;
    bonus: number;
    advance_amount: number;
    deductions: number;
    paid_amount: number;
    remaining_salary: number;
    payment_date: string;
    status: string;
  }>;
  supplier_purchases: Array<{
    supplier_code: string;
    company_name: string;
    name: string;
    purchase_count: number;
    total_purchased: number;
    total_paid: number;
    pending: number;
  }>;
  payment_methods: Array<{
    method: string;
    count: number;
    total: number;
  }>;
  pending_invoices: Array<{
    id: number;
    customer_id: number;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    total_amount: number;
    paid_amount: number;
    balance: number;
    status: 'Unpaid' | 'Partially Paid';
    payment_count?: number;
    is_overdue?: boolean;
    days_overdue?: number;
    customer_code: string;
    customer_name: string;
    customer_company?: string;
    customer_mobile: string;
  }>;
  expense_by_category: Array<{
    category: string;
    count: number;
    total: number;
  }>;
  expenses_list: Array<{
    expense_number: string;
    expense_date: string;
    category: string;
    title: string;
    vendor: string;
    payment_method: string;
    amount: number;
  }>;
  purchases_list: Array<{
    purchase_number: string;
    purchase_date: string;
    company_name: string;
    supplier_name: string;
    item_description: string;
    quantity: number;
    unit_cost: number;
    total_amount: number;
    paid_amount: number;
    remaining_amount: number;
    status: string;
  }>;
  daily_sales: Array<{
    label: string;
    sales: number;
  }>;
}

