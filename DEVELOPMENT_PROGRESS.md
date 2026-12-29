# US PRINTINGS — Development Progress (Part 1 + Part 2)

## Runtime Note

This application is built as a **full-stack LAN-ready web ERP** (Node.js 22 + React 19 + Vite + Express) backed by an offline-first **SQLite 3** database (`node:sqlite` with WAL mode, foreign keys, transactional writes, and indexes). All client workstations communicate exclusively through the central HTTP/REST API service rather than opening the SQLite file directly over a network share.

---

## Completed in Part 1 (Foundation & Core CRM)
- First-run administrator setup & login screen with salted `scrypt` hashing (`timingSafeEqual`), DB-backed Bearer sessions, RBAC (`Administrator`, `Accountant`, `Sales & Front Desk`, `Production Operator`), and audit logs.
- Deep Navy (`#0B1F3A`) / Royal Blue (`#1D4ED8`) / Crisp Workspace (`#F4F7FB`) ERP layout with live status bar, notifications, settings, help guide, and responsive mobile drawer.
- Live Dashboard with 7 SQLite-driven KPI cards, 4 interactive Recharts visualizations, recent orders, and quick actions.
- Customer Management CRUD, search, filters, safe delete check, PDF/Excel exports, and SQLite backup snapshots (`VACUUM INTO`).
- Settings (branding, currency, date format, prefixes, database info) and 9 Master Data managers.

---

## Completed in Part 2 (Full Business Operations — `v2.0.0`)

1. **Job Order Management (Core Module)**
   - Multi-product / multi-item Job Orders (`job_order_items`) with customer search & details, auto JO#, order/delivery dates, priority, custom width/height, unit, paper type, GSM, paper size, printing colours, printing sides, machine, finishing, special instructions, unit rate, discount, total, advance received, and remaining balance.
   - Product presets automatically load default printing specifications and base rates into new job items.
   - Full edit support and inline production status updates across all 8 statuses.

2. **Job Order Actions & Strictly Production-Only Machine Slips**
   - **Send to Machine**: assigns machine (from Settings), operator, slip date, production notes, updates status, writes `production_history`, and generates a unique `MS-XXXX` slip.
   - **Confidential Machine Production Slip**: API (`GET /api/machine-slips/:id`, `POST /api/machine-slips/:id/reprint`), preview modal, and PDF (`exportMachineSlipPDF`) strictly exclude all prices, unit rates, invoice totals, balances, profit, and payment information. Includes operator writing lines, QC checklist, signature blocks, and reprint counter history.
   - **Create Invoice from Job Order**: pre-populates customer and line items with authorized adjustment controls and strict duplicate invoicing guard (`409`).
   - **Print / Download Slip**: view, download PDF, and reprint with tracked reprint counts.

3. **Production Tracking & Exact 8 Statuses**
   - Standardized across API, DB migration, Dashboard chart, Job Orders, and Customer Profiles: `Pending`, `Assigned`, `In Production`, `On Hold`, `Completed`, `Ready for Delivery`, `Delivered`, `Cancelled`.
   - Every transition logs timestamp, user, machine, and production notes in `production_history`.

4. **Machine Management & Products Catalog**
   - Dedicated `MachinesView` (categories, add/edit/deactivate/safe-delete, default operators, live active/total order workload, **View Machine Orders** dialog).
   - Dedicated `ProductsView` (categories, SKU CRUD, default printing specs, active status, app-wide search).

5. **Invoice Management**
   - Multi-line invoices (`invoice_items`) with auto `INV-XXXX`, customer search, optional JO reference, subtotal/discount/tax/grand total/received/remaining, statuses (`Unpaid`, `Partially Paid`, `Paid`, `Cancelled`), search (invoice#/customer/product), date filters, duplicate prevention, safe cancel (blocks cancelling paid invoices), and branded A4 Print/PDF export.

6. **Payment Management & Configurable Methods**
   - Dynamic payment methods (`Cash`, `Bank Transfer`, `JazzCash`, `Easypaisa`, `Cheque`, `Online`, plus custom additions in Settings).
   - Auto `REC-XXXX`, advance/partial/multiple invoice payments, transactional invoice balance & status synchronization, and downloadable Payment Receipt PDFs.

7. **Authoritative Customer Ledger**
   - Single server helper (`getCustomerBalanceTotals`) and pure builder (`buildCustomerLedger`) shared across Dashboard, Customers, Profile, and Ledger.
   - Displays Opening Balance, memo Job Orders, Invoices, Payments, and Debit/Credit Adjustments (`ADJ-XXXX`) with running balance, period quick filters (`Today`, `This Week`, `This Month`, custom range), Statement PDF, Print, and Excel (`.xlsx`) export.

8. **Expenses, Suppliers, Purchases, Employees & Salary Management**
   - Configurable `expense_categories`, add/edit, search, category/date filters, Monthly Expense Summary strip, and Expense Report PDF.
   - Supplier CRUD with live Purchased/Paid/Pending Payable totals, Purchases CRUD (with initial payment sync), `supplier_payments`, Supplier Ledger & Record Payment dialog, and Supplier Ledger PDF.
   - Employee CRUD (address, salary type, emergency contact, notes, active status, search) and Employee Profile/Salary History dialog.
   - Salary Management strictly gated by `salaries.view` permission (Admin & Accountant), base/bonus/advance/deductions/net/paid/remaining calculation, duplicate `(employee_id, month_label)` guard (`409` + unique DB index), and Salary Slip PDF export.

9. **Customer Profile Integration (6 Tabs) & Global Search**
   - Exact 6 tabs: `Overview`, `Job Orders`, `Invoices`, `Payments`, `Ledger`, `Documents` (Machine Slips, Invoices, Receipts) with search and date filtering plus direct links to source records.
   - Header **Global Search** (`GET /api/search?q=...`) searching Customers, Products, Job Orders, Invoices, Machine Slips, and Payment Receipts — clicking navigates straight to the target record.

---

## Database Schema Tables (Part 2 Additions)
- Added: `job_order_items`, `machine_slips`, `production_history`, `invoice_items`, `ledger_adjustments`, `expense_categories`, `payment_methods`, `supplier_payments`.
- Automatic idempotent `migrateSchema()` and `backfillPart2Records()` run safely on server startup without wiping Part 1 records.

---

## Verification & Completed Part 3 (`v3.0.0` — Production & QA Release)
1. **Atomic Numbering System (`document_sequences`)**: Configurable prefix, digit padding, separator (`-`, `/`, none), and optional year prefix via `Settings → Currency & Prefixes`. Increments atomically in SQLite; never duplicates under concurrency or reuses cancelled numbers.
2. **Unified US PRINTINGS PDF Design System (`src/lib/exports.ts` + `PdfPreviewModal`)**: Vector `US` emblem logo, company header/contact block, unique doc #, date, styled tables, totals where applicable, footer, and `Page X of Y` across every document — Customer Profile, Customer Ledger, Account Statement, Job Order, **strictly production-only Machine Production Slip**, Delivery Challan, Commercial Invoice, Payment Receipt, Expense Report, Purchase Report, Supplier Ledger, Employee Profile, Salary Slip, Salary History, Sales Reports, Profit & Loss, Pending Payments, and Production Report.
3. **Advanced Reporting & Analytics (`ReportsView.tsx`)**: All 7 presets (`Today`, `Yesterday`, `This Week`, `This Month`, `Last Month`, `This Year`, `Custom Range`), 12 reports, Recharts visualizations, transparent accrual vs. cash basis notice, in-app PDF Preview modal, and multi-sheet `.xlsx` export.
4. **Backup & Restore (`BackupUsersViews.tsx` + `server.ts`)**: Online `VACUUM INTO` snapshots, live DB & backup integrity verification (`PRAGMA integrity_check`), `.sqlite`/`.db` upload with magic-header validation, safe restore with automatic pre-restore safety copy & confirmation dialog, and scheduled automatic backup runner.
5. **Users, Custom Roles & Audit Trail**: Full Edit/Activate/Deactivate/Reset Password UI, **Custom Role** creator & permission editor (Administrator protected), **Machine Operator** financial masking on Job Orders, and protected searchable Audit Log (`users.manage`).
6. **Multi-PC LAN Readiness**: Central HTTP/REST SQLite host diagnostics (`Settings → Database & Printer`), live periodic server connection indicator in the footer, standalone DB init script (`scripts/init-db.ts`), Windows launch scripts (`scripts/start-host-windows.bat`, `scripts/start-client-windows.bat`), and documentation (`INSTALLATION.md`, `LAN_SETUP.md`, `BACKUP_RESTORE.md`, `USER_MANUAL.md`, `FINAL_TEST_REPORT.md`).

