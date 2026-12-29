# US PRINTINGS ERP — Final Portable Windows Build Report

## Status Summary

**Status: Desktop Packaging Suite Ready — Actual Windows `.exe` / `.zip` Build Pending on Windows 10/11 x64**

This environment is **Linux x86_64** (`Linux localhost 6.18.62 x86_64`, Node.js `v22.24.0`, npm `10.9.9`) with no Windows OS, Wine, `electron`, `electron-builder`, `zip`, or `7z` installed. Per the requirement to build on Windows and never claim the portable EXE is ready before the actual Windows build and clean-PC tests are completed:

- **NOT generated in this Linux container**: `US_PRINTINGS_ERP_PORTABLE/US_PRINTINGS_ERP.exe`, `US_PRINTINGS_ERP_PORTABLE.zip`, and clean-PC Windows 10/11 verification.
- **Completed & verified here**: Full file inspection, safe `DB_PATH` & WAL graceful-shutdown hardening in `server/db.ts` and `server.ts`, complete Electron + bundled Node.js 22+ sidecar packaging suite under `desktop/`, syntax checks, production build (`dist/` + `server.js`), unit/E2E tests, and a full sidecar lifecycle simulation test.

---

## 1. File & Environment Inspection Findings

| Item | Finding |
| :--- | :--- |
| `package.json` | React 19 + Vite 8 + Express 4 + Zod 4 + TypeScript; `npm run build` compiles `dist/` and `server.js`; `npm start` runs `node server.js`. |
| Lockfile | Uses `bun.lock` (`package-lock.json` is not present in the repo root). |
| `server.js` | Bundled ESM output (`212.6 KB`). External npm imports are **only 3 pure-JS packages**: `dotenv`, `express`, `zod`. All other imports (`node:sqlite`, `node:fs`, `node:path`, `node:crypto`, `node:os`) are Node.js 22+ built-ins. Zero native C++ addons. |
| `dist/` | Production SPA bundle (`index.html` + hashed `assets/` including both official logos and hero image). |
| `database.db` | **Live production database** (`412 KB`, 35 tables including `document_sequences`, `users: 1`, `PRAGMA integrity_check = ok`). |
| `data/usprintings.sqlite` | Older/stale empty copy (34 tables, `users: 0`). Left untouched; must not be shipped over `database.db`. |
| `server/db.ts` | Previously defaulted to `data/usprintings.sqlite` when `DB_PATH` was unset, which could open the empty DB instead of `database.db`. **Fixed.** |
| `scripts/start-host-windows.bat` | Explicitly sets `DB_PATH=database.db`, `PORT=3000`, `NODE_ENV=production`, and starts `node server.js`. |
| `.env.example` | Optional `DB_PATH`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`. |
| `src/lib/api.ts` | Uses relative `/api/...` URLs everywhere, so Electron loading `http://127.0.0.1:<dynamic-port>` automatically routes all API calls and file downloads to the active local server. |

---

## 2. Source Code Changes Made

### Existing App (Minimal, Backwards-Compatible)
- **`server/db.ts`**: Added `resolveDefaultDbPath()` so when `DB_PATH` is explicitly passed it is always respected; when `DB_PATH` is omitted, an existing root `database.db` is used automatically before falling back to `data/usprintings.sqlite`.
- **`server.ts`**:
  - Added optional `HOST` env var (defaults to `0.0.0.0` for LAN host mode; Electron sets `127.0.0.1` to avoid Windows Firewall prompts).
  - Added optional `STATIC_DIR` env var (defaults to `<cwd>/dist`).
  - Added `Number.isFinite` guard on `auto_backup_interval_hours` in scheduled auto-backup check.
  - Added clean graceful shutdown on `SIGTERM`, `SIGINT`, IPC `shutdown`, and **`stdin` `SHUTDOWN` / EOF** (required on Windows where `SIGTERM` hard-kills child processes). Runs `PRAGMA wal_checkpoint(TRUNCATE);` and `closeDb()` cleanly before exiting `0`.

### New Portable Desktop Packaging Suite (`desktop/`)
Kept isolated in `desktop/` so the existing web/AI Studio `package.json` stays clean and unaffected.

- **`desktop/package.json`**: Electron `^35.2.1` + `electron-builder` `^26.0.12` manifest for `US_PRINTINGS_ERP` (pure 7-bit ASCII).
- **`desktop/electron-builder.yml`**: Configures `US_PRINTINGS_ERP.exe` (`win` `dir` `x64`, `asar: true`) bundling `runtime/` (Node.js 22 win-x64 `node.exe`), `app-server/` (`server.js`, `dist/`, minimal `dotenv`/`express`/`zod` deps), `seed-db/database.db`, and `README.txt` (pure ASCII, removed unused `buildResources: assets`).
- **`desktop/main.cjs`**:
  - Explicitly sets `app.setName('US_PRINTINGS_ERP')` and `userData` to `%APPDATA%\US_PRINTINGS_ERP` so live data is always stored at `%APPDATA%\US_PRINTINGS_ERP\data\database.db` (matching docs, without spaces).
  - Single-instance lock (`app.requestSingleInstanceLock()`) so two launches never compete over SQLite WAL files.
  - Persistent writable data protection: defaults to `%APPDATA%\US_PRINTINGS_ERP\data\database.db` (survives updates/moves/uninstalls), auto-detects existing `<exe-dir>\data\database.db` for side-by-side portable data, and supports `US_PRINTINGS_DATA_DIR` override.
  - Verifies SQLite file header before initializing; **never overwrites an existing `database.db`**.
  - Allocates a free local port on `127.0.0.1`, spawns bundled `node.exe` running `server.js`, writes logs to `<dataDir>\logs\server.log` (5 MB rotation), shows a dark-navy splash window, polls `/api/health` (25s timeout), opens the hardened `BrowserWindow` (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), and shows clear error dialogs with log paths if startup fails.
  - Application menu: Open Data Folder, Open Backups Folder, Open Server Log, Reload, Full Screen, Check Server Status, About, Exit.
  - Sends `SHUTDOWN\n` over `stdin` on exit (with 5s fallback) so SQLite WAL is checkpointed and closed cleanly.
- **`desktop/preload.cjs`**: Safe minimal `contextBridge` API (`isDesktop`, `getInfo`, `openDataFolder`, `openBackupsFolder`).
- **`desktop/scripts/snapshot-db.mjs`**: Standalone Node.js 22+ read-only SQLite verifier and `VACUUM INTO` snapshot helper (eliminates embedded `node -e` JS quoting/operator bugs in PowerShell 5.1; refuses same-path overwrite; verifies header, `PRAGMA integrity_check`, required tables, and exact table/row count parity).
- **`desktop/build-portable-win.ps1`** & **`desktop/build-portable-win.bat`**: Rewritten in **pure 7-bit ASCII** compatible with **Windows PowerShell 5.1 and PowerShell 7+**. Eliminates Windows-1252 smart-quote decoding of em-dashes, eliminates embedded JS (`||`, `!==`), writes UTF-8 **without BOM** for generated `package.json`, enables TLS 1.2 for downloads, checks `$LASTEXITCODE` on every native command via `Invoke-Checked`, reads exact dependency versions from root `package.json`, verifies/snapshots `database.db` using the bundled `node.exe` + `snapshot-db.mjs`, packages `US_PRINTINGS_ERP_PORTABLE\US_PRINTINGS_ERP.exe` and `US_PRINTINGS_ERP_PORTABLE.zip`, and cleans temp folders in `finally`.
- **`desktop/README.txt`**: Plain-language end-user run, data protection, backup/restore, and troubleshooting guide (pure 7-bit ASCII).

---

## 3. Windows 10 / 11 Build Instructions

On a **Windows 10 or Windows 11 (64-bit)** machine with **Node.js 22+** and internet access (needed only at build time):

1. Copy the entire project folder to the Windows machine.
2. Double-click **`desktop\build-portable-win.bat`**, or run in PowerShell:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\build-portable-win.ps1
   ```
3. Outputs created in the project root:
   - `US_PRINTINGS_ERP_PORTABLE\US_PRINTINGS_ERP.exe` (plus bundled runtime, backend, frontend, seed DB, and `README.txt`)
   - `US_PRINTINGS_ERP_PORTABLE.zip`

---

## 4. End-User Installation Instructions

1. Copy `US_PRINTINGS_ERP_PORTABLE.zip` to the target Windows 10/11 64-bit PC (no Node.js required).
2. Extract the ZIP to a permanent folder such as `C:\US_PRINTINGS_ERP\`. (Do not run from inside the ZIP.)
3. Double-click **`US_PRINTINGS_ERP.exe`**.
4. Wait a few seconds for the local server splash screen to finish, then sign in with your ERP username and password.

---

## 5. Data Protection & Backup Instructions

- **Live Database**: `%APPDATA%\US_PRINTINGS_ERP\data\database.db` (plus temporary `-wal` / `-shm` while running).
- **Backups**: `%APPDATA%\US_PRINTINGS_ERP\data\backups\`
- **Logs**: `%APPDATA%\US_PRINTINGS_ERP\data\logs\server.log`
- **Quick access**: Top menu → **File → Open Data Folder / Open Backups Folder / Open Server Log**.
- **In-app backup & restore**: Open **Backup & Restore** inside the ERP to create verified SQLite snapshots (`VACUUM INTO`), download backups to a USB drive, verify integrity, or restore (automatic safety backup created before any restore).
- **Updates / moving app folder**: Replacing `US_PRINTINGS_ERP_PORTABLE\` never touches `%APPDATA%\US_PRINTINGS_ERP\data\`.

---

## 6. Verification & Testing Matrix

### Executed & Passed on This Linux Container
- `node --check desktop/main.cjs` & `node --check desktop/preload.cjs` — **PASS**
- `src/lib/erpMath.test.ts` — **11/11 PASS**
- `tests/part3-e2e.test.ts` (isolated temp DB) — **10/10 PASS**
- `npm run build` (`dist/` + `server.js` 212.6 KB) — **PASS**
- Sidecar lifecycle simulation (isolated `VACUUM INTO` snapshot of `database.db`, dynamic `127.0.0.1` port, `STATIC_DIR`, `ELECTRON_DESKTOP=1`, `/api/health`, SPA HTML, `/api/auth/status` confirming preserved `users: 1`, `stdin` `SHUTDOWN` triggering clean WAL checkpoint + exit code `0`, `PRAGMA integrity_check = ok`, live `database.db` untouched) — **PASS**
- `tsc --noEmit` (`lint_applet`) — **PASS**

### Must Be Executed on Windows 10/11 64-bit After Building
- [ ] Run `desktop\build-portable-win.bat` to produce `US_PRINTINGS_ERP_PORTABLE\US_PRINTINGS_ERP.exe` and `US_PRINTINGS_ERP_PORTABLE.zip`
- [ ] Clean Windows 10/11 PC **without Node.js installed** (first launch + offline mode)
- [ ] Single-instance focus check (double-click EXE while already running)
- [ ] Login, Dashboard, all 16 modules, sales/purchases/inventory workflows
- [ ] PDF export, Excel export, and print dialog behavior inside Electron
- [ ] Restart persistence, backup creation, verification, and restore
- [ ] Verify clean exit leaves no orphaned `node.exe` process in Task Manager
- [ ] Confirm SmartScreen/code-signing policy (add an EV/OV certificate before wide distribution if desired)

*(Optional note: `desktop/electron-builder.yml` sets `signAndEditExecutable: false` so builds succeed without Windows code-signing certificates or `.ico` conversion tools. To embed a custom `.ico`, convert `assets/us_printings_logo.png` to `desktop/assets/icon.ico`, add `icon: icon.ico` under `win:`, and set `signAndEditExecutable: true`.)*
