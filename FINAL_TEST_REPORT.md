# US PRINTINGS ERP — Final Test & QA Report (v3.0.0)

**Date:** 2026-12-26  
**Application:** US PRINTINGS — Printing Press Management System (`v3.0.0`)  
**Runtime Stack:** Node.js 22 + Express + SQLite 3 (`node:sqlite` WAL mode) + React 19 / TypeScript / Vite  
**Active Database:** `database.db` (existing Part 1 & Part 2 data preserved intact)

---

## 1. Automated Test Results (Executed)

### Unit Tests — `src/lib/erpMath.test.ts` (`node:test`)
- **Result:** **11 / 11 PASSED** (`fail 0`)
- Covered: currency formatting, date formatting, document code padding, pending balance math, invoice status derivation, customer ledger ordering (no double-counting memo orders), supplier ledger math, multi-item job order totals & discount clamping, payroll net/remaining calculations, negative input clamping, and safe customer deletion checks.

### End-to-End Integration Suite — `tests/part3-e2e.test.ts` (isolated temp SQLite DB)
- **Result:** **10 / 10 PASSED**
  1. `Test 1`: Atomic numbering — custom format & 20 concurrent parallel allocations (zero duplicates, format verified).
  2. `Test 2`: Full workflow — Customer → Multi-item Job Order → Send to Machine (`/assign-machine`) → Invoice → Duplicate invoice guard (`409`) → Payment → Ledger reconciliation (`5000 + 29000 - 14000 = 20000`).
  3. `Test 3`: Machine Production Slip confidentiality — API response verified to contain zero financial keys or values.
  4. `Test 4`: RBAC & Machine Operator financial masking — Job Order list & detail mask monetary fields (`financials_restricted: true`); `/api/audit-logs`, `/api/reports/analytics`, and `/api/backups` return `403`.
  5. `Test 5`: Custom role creation/editing & Administrator role protection guard (`400`).
  6. `Test 6`: Analytics API across all 7 presets (`today`, `yesterday`, `this_week`, `this_month`, `last_month`, `this_year`, `custom`) verifying accrual vs. cash accounting separation.
  7. `Test 7`: Backup snapshot, `PRAGMA integrity_check` verification, corrupt upload rejection (`400`), and safe restore round-trip with automatic pre-restore safety backup & rollback verification.
  8. `Test 8`: Expenses, Suppliers, Purchases & Supplier Ledger persistence.
  9. `Test 9`: Multi-client concurrent HTTP LAN read requests with live integrity check.
  10. `Test 10`: Audit log search (`?q=RESTORE`), LAN diagnostics (`/api/system/lan-info`), and health check (`/api/health` returning `v3.0.0`).

### Static Verification & Source Checks
- `compile_applet` (`vite build`): **Passed**
- `lint_applet` (`tsc --noEmit`): **Passed (0 errors)**
- Static scan of `exportMachineSlipPDF` (`src/lib/exports.ts`): **0 financial terms in implementation** (only referenced in JSDoc prohibition notice).

---

## 2. Live Browser Verification (Playwright CLI at `1440×900`)
- Verified live screens against running server (`http://localhost:3000`):
  - **Login & Dashboard**: Live SQL KPIs (`PKR 2,290,000` sales, `7` customers, `6` active jobs) and bottom LAN status bar (`Server: Connected (SQLite LAN Host) · v3.0.0 · System Ready`).
  - **Reports & Analytics**: All 7 presets, 8 KPI strip cards, accounting basis notice, Recharts charts, export toolbar, and PDF Preview modal.
  - **Backup & Restore**: Live DB integrity button (`Integrity: OK`), manual snapshot creation, automatic backup schedule controls, upload input, and per-row Verify/Restore/Download actions.
  - **Users & Permissions**: Users table with Edit, Roles Matrix (7 roles + New Custom Role), and Audit Log (21 entries + live search).
  - **Settings**: `Currency & Prefixes` (Atomic Document Numbering Formats table) and `Database & Printer` (LAN Host details, detected IPv4 URLs, integrity status).
- **Console Check:** `0 errors, 0 warnings` on fresh authenticated session.
- **Defects Caught & Fixed During Visual Polish:**
  1. Settings → Numbering Formats preview read `next_number` instead of SQLite column `last_value` (displayed `ADJ-undefined`) — fixed to compute `last_value + 1` and added `Employee ID` label.
  2. Reports sub-tab bar clipped `"Payment Methods"` slightly at `1440px` and PieChart `"Bank Transfer"` label touched top edge — tightened tab padding/label and reduced `outerRadius` to `70`.
  3. Live DB size in Backup & Restore / Settings showed `4.0 KB` before WAL checkpoint — updated `getDbFileSize()` to include active `-wal` size.
  4. `PdfPreviewModal` switched to `<object type="application/pdf">` with a clean Download / Open in New Tab fallback card when browsers/headless modes decline inline PDF embedding.

---

## 3. Honest Environment & Packaging Limitations
- **Windows Executable (`.exe`):** This project is built on **Node.js 22 + Express + SQLite + React/TypeScript** inside a **Linux container**, NOT Python/PyInstaller on Windows. Therefore **no `dist/US_PRINTINGS/US_PRINTINGS.exe` was generated**, and Windows executables cannot be natively compiled here.
- **Recommended Windows Deployment:** Use `scripts/start-host-windows.bat` on the host PC (requires Node.js 22+) and `scripts/start-client-windows.bat` on office client workstations over LAN. See `INSTALLATION.md` and `LAN_SETUP.md`.
- **Backup Browser Upload Size:** Browser base64 uploads are capped at 18 MB client-side (`25mb` Express JSON limit). For larger databases, copy `.sqlite` backups directly into the `backups/` directory on the host machine.

---

## 4. Cleanup Status
- Temporary UI verification account (`__ui_verify__`), its sessions, and audit logs removed from `database.db` and `data/usprintings.sqlite`.
- Only the real `admin` account remains in `database.db`.
- Playwright browser session closed and temporary `.playwright-cli/` artifacts removed.
