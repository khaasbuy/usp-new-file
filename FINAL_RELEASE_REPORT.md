# US Printings ERP — Final Release Report (v3.0.0)

**Release Date:** 2026-12-29  
**Build Environment:** Linux x86_64 · Node.js `v22.24.0` · SQLite 3 (WAL mode via built-in `node:sqlite`)

---

## 1. Deliverables

| Deliverable | Path | Size / Details |
| :--- | :--- | :--- |
| **Portable Production ZIP** | `US_PRINTINGS_ERP_PORTABLE.zip` | `6.20 MB` (`6,504,912` bytes, `1,531` files) · Offline-ready runtime deps bundled (`72` pure-JS packages: `dotenv`, `express`, `zod` + transitive deps) · SHA-256: `baf600c7057c70b17cba9e09d2571efe5599cadaaa476141188cb756d105bbea` |
| **Production Frontend Bundle** | `dist/` | Vite production build (`dist/index.html` + chunked JS/CSS + official logos) |
| **Production Server Bundle** | `server.js` | `320.9 KB` ESM bundle (only 3 external pure-JS deps, zero C++ native addons) |
| **Clean Live Database** | `database.db` | Demo-free, WAL-checkpointed, `PRAGMA integrity_check = ok`, `foreign_key_check = []` |
| **Pre-Cleanup Backup (with demo data)** | `backups/usprintings-backup-2026-12-29T09-56-06-891Z.sqlite` | `516,096` bytes |
| **Clean Production Backup (demo-free)** | `backups/usprintings-backup-2026-12-29T09-56-16-858Z.sqlite` | `446,464` bytes (also bundled inside the ZIP as `backups/usprintings-backup-clean-production.sqlite`) |
| **Launchers & Documentation** | `start-windows.bat`, `start-unix.sh`, `README.txt` (inside ZIP) | Direct `node server.js` launch (no `npx tsx` or internet required once Node.js 22+ is installed) |
| **Windows `.exe` Packaging Suite** | `desktop/` (included in ZIP) | Electron builder config & scripts to compile a standalone Windows `.exe` on Windows 10/11 |

---

## 2. Database Cleanup Summary

All **282 tracked demo records** were cleanly removed via `removeDemoData('admin')` (`skipped: 0`) with zero `%DEMO%` remnants across all 16 tables:

- Removed: `payments (26)`, `machine_slips (8)`, `production_history (25)`, `invoice_items (40)`, `invoices (25)`, `job_order_items (38)`, `job_orders (25)`, `supplier_payments (8)`, `purchases (10)`, `expenses (15)`, `salary_payments (14)`, `employees (10)`, `suppliers (8)`, `customers (15)`, `products (10)`, `machines (5)`.
- Preserved intact:
  - Customer: `CUST-0001` (`Khaas Buy`)
  - Machine: `MCH-6535` (`cbx`)
  - Product: `PRD-3104` (`xvzxvz`)
  - Admin user: `admin` (`id: 1`)
  - Roles, permissions, document sequences, categories, and company settings.

*Note:* The optional **Demo / Test Data** loader/remover card remains available under **Settings → Backups** (unloaded / `0` records) so no existing feature was removed.

---

## 3. Files Modified During Finalization

- **`src/lib/exports.ts`**:
  - Added `getPdfMarginX(doc)` (`28pt` compact / A5, `38pt` A4) and `getTableMargin(doc)` (`top: 44, bottom: 48`) so page 2+ continuation tables never overlap header/logo bars.
  - Added `maxWidth` bounds in info cards across customer ledger/statement, job order, invoice, payment receipt, and supplier ledger PDFs to prevent text overlap with long names/companies/machines.
  - Added `ensurePdfSpace(...)` guards before totals boxes, notes, payment history sections, and signature lines.
  - Expanded Invoice Bill-To box height (`72 → 78`, table `startY: 174 → 186`) and applied shared table styling defaults across both invoice tables and payment receipt tables.
  - Fixed A5 alignment and right-aligned value column on Payment Receipts.
  - Added bordered summary card to Supplier Ledger PDFs and fixed dangling separator on Salary Slip subtitles when designation is blank.
  - Added empty-state `drawNoDataBox` handling and reconciled footer totals rows across Customers, Customer Ledger/Statement, Expenses, Purchases, Supplier Ledger, and Salary History PDFs.
- **`src/components/JobOrdersView.tsx`** *(completed earlier in session)*:
  - Upgraded New Job Order Customer Selection with searchable `CustomerSearchDropdown` and separate **Add New Customer** modal with duplicate detection and auto-select on save.
- **`FINAL_RELEASE_REPORT.md`**:
  - Added this release verification report.

---

## 4. Verification Results Matrix (Executed & Passed)

| Check | Result |
| :--- | :--- |
| TypeScript check (`tsc --noEmit` / `lint_applet`) | **PASS** (0 errors) |
| Production compile (`compile_applet` / `npm run build`) | **PASS** (`dist/` built in `1.70s`, `server.js` `320.9 KB`) |
| ERP math unit tests (`npx tsx src/lib/erpMath.test.ts`) | **PASS** (`11/11`) |
| Full E2E backend tests (`npx tsx tests/part3-e2e.test.ts`) | **PASS** (`10/10`) |
| PDF generation smoke test (every export, populated + multi-page + empty-state + all 9 analytics reports) | **PASS** (`42/42`, 0 failures, valid `%PDF-1.3` headers, 1–2 pages) |
| Live dev server (`GET /`, `/api/health`, auth gates) | **PASS** (`/`: `200`, `/api/health`: `200`, `/api/dashboard`: `401`, `/api/demo-data/status`: `401`) |
| Database integrity & FK check (`database.db`) | **PASS** (`integrity_check: ok`, `foreign_key_check: []`, `demo_records: 0`) |
| Extracted portable ZIP test (fresh temp dir, `node server.js`, Boot 1 → write → Boot 2 restart persistence → clean `SIGTERM`) | **PASS** (all checks passed, `integrity_check: ok`) |
| Codebase hygiene audit | **PASS** (0 `window.alert`, 0 `window.open`, 0 `console.log`/`warn`, 0 `TODO`/`FIXME`) |

---

## 5. Known Limitations & Windows-Only Verification Still Pending

This container runs **Linux x86_64** without Windows OS, Wine, or physical printers. The following items **must be verified on a real Windows 10/11 PC**:

1. **Native Windows `.exe` compilation**: Run `desktop\build-portable-win.bat` on Windows 10/11 with Node.js 22+ and internet access to compile the standalone Electron `.exe` (not code-signed, so SmartScreen may prompt "More info → Run anyway").
2. **Physical printer dialog & thermal 80mm hardware test**: Verify connected printers, paper sizes (A4 / A5 / Letter / 80mm thermal), copies, orientation, and color/B&W directly through Edge/Chrome print preview.
3. **Windows Defender Firewall LAN test**: Verify multi-PC access over private LAN on TCP port `3000` using `scripts\start-client-windows.bat`.
4. **Visual PDF print review**: Spot-check generated PDFs with your actual company logo and real business entries on paper (automated smoke tests confirmed valid PDF generation, margins, headers, pagination, and zero crashes).
5. **Minor bundle note**: Vite prints a standard advisory that `dist/assets/index-*.js` exceeds `500 kB` (common for apps bundling `recharts`, `jspdf`, and `xlsx`). Does not affect functionality or local LAN loading speed.
