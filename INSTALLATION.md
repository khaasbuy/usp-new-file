# US PRINTINGS ERP — Installation Guide

## Technology Stack
US Printings ERP is a **LAN-ready Node.js 22 + Express + SQLite (`node:sqlite` WAL) + React 19 / TypeScript** web-desktop ERP. It is designed for Windows 10/11 commercial printing presses running a single central host server with any number of office workstations connected via browser or Chromium app mode.

> **Important Packaging Note:** Because this project runs on Node.js/SQLite rather than Python/PyInstaller, there is **no `dist/US_PRINTINGS/US_PRINTINGS.exe`**. In Linux cloud containers, Windows executables also cannot be compiled natively. Run the host server directly via Node.js 22+ and `scripts/start-host-windows.bat`.

## Prerequisites (Host PC)
- Windows 10 or Windows 11 (64-bit) — or Linux/macOS
- **Node.js 22 LTS or newer** (includes native `node:sqlite`)
- Chrome or Microsoft Edge for client workstations

## Quick Installation Steps
1. Extract or clone the US Printings project folder (e.g., `C:\US_PRINTINGS\`).
2. Copy `.env.example` to `.env` and configure:
   - `PORT=3000`
   - `DB_PATH=database.db`
   - `ADMIN_USERNAME=admin`
   - `ADMIN_PASSWORD=<strong-password>`
3. Install dependencies and build:
   ```powershell
   npm install
   npm run build
   ```
4. Initialize and verify the SQLite database:
   ```powershell
   npx tsx scripts/init-db.ts
   ```
5. Start the host server:
   - **Windows:** Double-click `scripts\start-host-windows.bat`
   - **Manual:** `npx tsx server.ts`
6. Open `http://localhost:3000` and sign in with your configured administrator account.
