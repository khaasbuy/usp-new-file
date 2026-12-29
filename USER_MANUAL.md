# US PRINTINGS ERP — User Manual (v3.0)

## Core Workflow
`Customer → Multi-Item Job Order → Send to Machine (Production-Only Slip) → Invoice → Payment → Customer Ledger`

## Key Modules
- **Dashboard**: Real-time SQL KPIs, revenue/expense charts, job status breakdown, quick actions, and live alerts.
- **Global Search**: Top header bar jumps straight to Customers, Job Orders, Invoices, Machine Slips, Payments, or Products.
- **Customers & Profile**: Full directory, Excel/PDF exports, and 6-tab customer profile (Overview, Orders, Invoices, Payments, Slips, Ledger + Profile/Statement/Ledger PDFs).
- **Job Orders**: Multi-item commercial orders with paper, GSM, size, colours, sides, finishing, and custom dimensions.
  - **Send to Machine** generates a **production-only Machine Slip** (strictly excludes prices, rates, totals, balances, profit, and payment data).
  - **Create Invoice** enforces a duplicate guard (one active invoice per job order).
  - **Job Order PDF** and **Delivery Document PDF** are available inside the order details modal.
- **Invoices, Payments & Customer Ledger**: Commercial invoices, payment receipts, manual debit/credit ledger adjustments, and reconciled running balances.
- **Expenses, Purchases & Suppliers**: Voucher logs, raw material purchase orders, Purchase Report PDF, and supplier payable ledgers.
- **Employees & Salaries**: Staff directory, payroll disbursement slips, Employee Profile PDF, and Salary History PDF.
- **Reports & Analytics**: 7 date presets (`Today`, `Yesterday`, `This Week`, `This Month`, `Last Month`, `This Year`, `Custom Range`) covering Sales, Payments, Receivables, Expenses, Profit & Loss, Customer/Product Sales, Machines, Job Status, Salaries, Supplier Purchases, Payment Methods, and Pending Payments. Includes interactive charts, **in-app PDF Preview**, and **multi-sheet Excel export**.
- **Settings**: Company branding, currency/date formats, **Atomic Document Numbering Formats**, configurable payment methods, master data tables, and **LAN Host Connection Details**.
- **Users & Permissions**: Edit users, deactivate accounts, reset passwords, create/edit **Custom Roles**, and search the **Audit Log**. Machine Operator accounts automatically mask all financial figures on Job Orders.
