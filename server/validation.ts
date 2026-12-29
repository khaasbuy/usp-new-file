import { z } from 'zod';

export const JOB_ORDER_STATUS_ENUM = z.enum([
  'Pending',
  'Assigned',
  'In Production',
  'On Hold',
  'Completed',
  'Ready for Delivery',
  'Delivered',
  'Cancelled',
]);

export const INVOICE_STATUS_ENUM = z.enum([
  'Unpaid',
  'Partially Paid',
  'Paid',
  'Cancelled',
]);

export const setupAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(40, 'Username is too long')
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, dots, underscores, or hyphens'),
  full_name: z.string().trim().min(2, 'Full name is required').max(80),
  email: z.string().trim().email('Enter a valid email').or(z.literal('')).default(''),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(60),
  password: z.string().min(1, 'Password is required').max(128),
});

export const customerSchema = z.object({
  name: z.string().trim().min(2, 'Customer name is required').max(120),
  company_name: z.string().trim().max(160).default(''),
  mobile: z.string().trim().min(6, 'Mobile number is required').max(30),
  whatsapp: z.string().trim().max(30).default(''),
  address: z.string().trim().max(300).default(''),
  customer_type: z
    .enum(['Corporate', 'Commercial', 'Agency', 'Walk-in', 'Educational', 'Government'])
    .default('Commercial'),
  opening_balance: z.coerce.number().finite().min(-100_000_000).max(100_000_000).default(0),
  notes: z.string().trim().max(1000).default(''),
  registration_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Registration date must be YYYY-MM-DD')
    .optional(),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const PREDEFINED_PRODUCTION_FIELD_NAMES = [
  'Lamination Type',
  'Binding Type',
  'Cover GSM',
  'Inside Paper GSM',
  'Cover Paper Type',
  'Paper Colour',
  'Folding Type',
  'Cutting Size',
  'Final Size',
  'Design Type',
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'UV Coating',
  'Spot UV',
  'Foiling',
  'Embossing',
  'Debossing',
  'Die Cutting',
  'Perforation',
  'Creasing',
  'Packaging Type',
  'Bundle Quantity',
  'Delivery Instructions',
] as const;

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'dropdown', 'date', 'textarea'] as const;

export const customProductionFieldSchema = z.object({
  label: z.string().trim().min(1, 'Field name is required').max(80),
  field_type: z.enum(CUSTOM_FIELD_TYPES).default('text'),
  placeholder: z.string().trim().max(160).default(''),
  options: z.array(z.string().trim().min(1).max(120)).max(100).optional().default([]),
});

export const PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES = [
  'Custom Width',
  'Custom Height',
  'Lamination Type',
  'Binding Type',
  'Cover GSM',
  'Inside Paper GSM',
  'Paper Colour',
  'Folding Type',
  'Cutting Size',
  'Final Size',
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'UV Coating',
  'Spot UV',
  'Foiling',
  'Embossing',
  'Debossing',
  'Die Cutting',
  'Perforation',
  'Creasing',
  'Packaging Type',
  'Bundle Quantity',
  'Special Instructions',
] as const;

export const jobOrderItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_category: z.string().trim().max(100).default(''),
  product_name: z.string().trim().min(2, 'Product name is required').max(160),
  quantity: z.coerce.number().int().positive('Quantity must be at least 1').max(10_000_000),
  custom_width: z.string().trim().max(30).default(''),
  custom_height: z.string().trim().max(30).default(''),
  unit: z.string().trim().max(30).default('pcs'),
  paper_type: z.string().trim().max(80).default(''),
  gsm: z.string().trim().max(40).default(''),
  paper_size: z.string().trim().max(60).default(''),
  printing_colours: z.string().trim().max(100).default(''),
  printing_sides: z.string().trim().max(60).default('Double Side'),
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  finishing: z.string().trim().max(160).default(''),
  special_instructions: z.string().trim().max(600).default(''),
  extra_fields: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        value: z.string().trim().max(1000).default(''),
      })
    )
    .max(60)
    .optional()
    .default([]),
  unit_rate: z.coerce.number().finite().min(0, 'Unit rate cannot be negative').max(10_000_000),
});

export const jobOrderSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: JOB_ORDER_STATUS_ENUM.default('Pending'),
  priority: z.enum(['Normal', 'Urgent', 'High']).default('Normal'),
  discount_amount: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  advance_received: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  advance_method: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(1000).default(''),
  items: z.array(jobOrderItemSchema).min(1, 'Add at least one product item').max(50).optional(),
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
  quantity: z.coerce.number().int().positive().max(10_000_000).optional(),
  unit_price: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  machine_id: z.coerce.number().int().positive().nullable().optional(),
});

export const assignMachineSchema = z.object({
  machine_id: z.coerce.number().int().positive('Please select a machine'),
  operator_name: z.string().trim().max(120).default(''),
  production_notes: z.string().trim().max(1000).default(''),
  new_status: JOB_ORDER_STATUS_ENUM.default('Assigned'),
  slip_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const jobOrderStatusSchema = z.object({
  status: JOB_ORDER_STATUS_ENUM,
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(600).default(''),
});

export const invoiceItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_name: z.string().trim().min(1, 'Product name is required').max(160),
  description: z.string().trim().max(300).default(''),
  quantity: z.coerce.number().finite().positive('Quantity must be greater than zero').max(10_000_000),
  unit: z.string().trim().max(30).default('pcs'),
  unit_rate: z.coerce.number().finite().min(0).max(10_000_000),
});

export const invoiceSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  subtotal: z.coerce.number().finite().min(0).max(1_000_000_000).optional(),
  tax_amount: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  discount_amount: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  notes: z.string().trim().max(1000).default(''),
  items: z.array(invoiceItemSchema).min(1).max(50).optional(),
});

export const invoiceStatusSchema = z.object({
  status: INVOICE_STATUS_ENUM,
  notes: z.string().trim().max(600).default(''),
});

export const paymentSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  invoice_id: z.coerce.number().int().positive().nullable().optional(),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  payment_type: z.enum(['Advance', 'Payment']).optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive('Payment amount must be greater than zero').max(1_000_000_000),
  method: z.string().trim().min(2, 'Payment method is required').max(60),
  reference_no: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(600).default(''),
});

export const ledgerAdjustmentSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  adjustment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(['Debit', 'Credit']),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero').max(1_000_000_000),
  reason: z.string().trim().min(2, 'Please provide a reason for adjustment').max(400),
});

export const expenseSchema = z.object({
  category: z.string().trim().min(2).max(80),
  title: z.string().trim().min(2).max(160),
  vendor: z.string().trim().max(120).default(''),
  amount: z.coerce.number().finite().positive('Expense amount must be positive').max(1_000_000_000),
  payment_method: z.string().trim().max(40).default('Cash'),
  expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(600).default(''),
});

export const expenseCategorySchema = z.object({
  name: z.string().trim().min(2, 'Category name is required').max(80),
  description: z.string().trim().max(300).default(''),
});

export const paymentMethodSchema = z.object({
  name: z.string().trim().min(2, 'Method name is required').max(60),
});

export const employeeSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  designation: z.string().trim().min(2).max(80),
  department: z.string().trim().min(2).max(80).default('Production'),
  phone: z.string().trim().max(30).default(''),
  address: z.string().trim().max(300).default(''),
  monthly_salary: z.coerce.number().finite().min(0).max(50_000_000),
  salary_type: z.enum(['Monthly', 'Daily', 'Contract']).default('Monthly'),
  emergency_contact: z.string().trim().max(60).default(''),
  notes: z.string().trim().max(600).default(''),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company_name: z.string().trim().max(160).default(''),
  phone: z.string().trim().max(30).default(''),
  category: z.string().trim().max(80).default('Paper & Board'),
  address: z.string().trim().max(300).default(''),
  opening_balance: z.coerce.number().finite().default(0),
  notes: z.string().trim().max(600).default(''),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const purchaseSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  item_description: z.string().trim().min(2).max(200),
  quantity: z.coerce.number().finite().positive(),
  unit_cost: z.coerce.number().finite().min(0),
  paid_amount: z.coerce.number().finite().min(0).default(0),
  payment_method: z.string().trim().max(60).default('Bank Transfer'),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['Received', 'Ordered', 'Pending', 'Cancelled']).default('Received'),
  notes: z.string().trim().max(600).default(''),
});

export const purchaseUpdateSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  item_description: z.string().trim().min(2).max(200),
  quantity: z.coerce.number().finite().positive(),
  unit_cost: z.coerce.number().finite().min(0),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['Received', 'Ordered', 'Pending', 'Cancelled']).default('Received'),
  notes: z.string().trim().max(600).default(''),
});

export const supplierPaymentSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  purchase_id: z.coerce.number().int().positive().nullable().optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero'),
  method: z.string().trim().min(2).max(60).default('Bank Transfer'),
  reference_no: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(400).default(''),
});

export const salaryPaymentSchema = z.object({
  employee_id: z.coerce.number().int().positive(),
  month_label: z.string().trim().min(3).max(40),
  base_salary: z.coerce.number().finite().min(0),
  advance_amount: z.coerce.number().finite().min(0).default(0),
  deductions: z.coerce.number().finite().min(0).default(0),
  bonus: z.coerce.number().finite().min(0).default(0),
  amount: z.coerce.number().finite().min(0),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_method: z.string().trim().max(60).default('Bank Transfer'),
  notes: z.string().trim().max(400).default(''),
});

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/),
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal('')).default(''),
  password: z.string().min(6).max(128),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const updateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal('')).default(''),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1),
  new_password: z.string().min(6).max(128).optional().or(z.literal('')),
});

export const settingsSchema = z.record(z.string(), z.string().max(1000));

export const masterDataItemSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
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
  extra_fields: z
    .array(
      z.object({
        label: z.enum(PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES),
        value: z.string().trim().max(600).default(''),
      })
    )
    .max(PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES.length)
    .optional(),
  gsm_value: z.coerce.number().int().positive().max(2000).optional(),
  dimensions: z.string().trim().max(60).optional(),
  is_active: z.coerce.number().int().min(0).max(1).optional(),
});

export const productPropagateUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Product name is required').max(120),
  code: z.string().trim().min(1, 'Product SKU / Code is required').max(40),
  description: z.string().trim().max(400).optional().default(''),
  base_rate: z.coerce.number().finite().min(0, 'Rate cannot be negative'),
  unit: z.string().trim().min(1, 'Unit is required').max(30).optional().default('pcs'),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  default_paper_type: z.string().trim().max(80).optional().default(''),
  default_gsm: z.string().trim().max(40).optional().default(''),
  default_paper_size: z.string().trim().max(60).optional().default(''),
  default_colour: z.string().trim().max(80).optional().default(''),
  default_finishing: z.string().trim().max(120).optional().default(''),
  default_printing_sides: z.string().trim().max(60).optional().default(''),
});
