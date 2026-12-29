# US PRINTINGS ERP — Multi-PC LAN Setup Guide

## Architecture Rule
**Never share `database.db` directly over Windows SMB / shared folders.** Multiple PCs writing directly to a shared SQLite file causes corruption and locking errors.

US Printings ERP uses a **Central Host Service**:
- One host PC runs `server.ts` and owns `database.db` (WAL mode + foreign keys enabled).
- All client PCs connect over HTTP/LAN to `http://<HOST-IP>:3000`.
- Concurrent invoice/order/slip numbering is handled atomically inside SQLite (`document_sequences`).

## 1. Host PC Setup
1. Assign the host PC a **static local IP** on your router (e.g., `192.168.1.50`).
2. Allow inbound TCP traffic on port **3000** in Windows Defender Firewall (Private network).
3. Launch `scripts\start-host-windows.bat` and keep the console window open.
4. Log in as Administrator and open **Settings → Database & Printer** to view the detected **LAN URLs** (click any URL to copy).

## 2. Client Workstation Setup
1. Ensure the client PC is on the same office Wi-Fi or Ethernet subnet.
2. Either:
   - Open Chrome/Edge and navigate to `http://<HOST-IP>:3000`, **OR**
   - Double-click `scripts\start-client-windows.bat` and enter the host LAN URL to launch in borderless app mode.
3. Each staff member signs in with their own account and role (e.g., Accountant, Manager, Machine Operator).
4. Watch the bottom status bar: `Server: Connected (SQLite LAN Host) · v3.0.0 · System Ready`. If the host restarts, the indicator switches to `Reconnecting...` and automatically recovers once the server returns.
