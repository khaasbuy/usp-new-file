# US PRINTINGS ERP — Backup & Restore Guide

## How Backups Work
- Live snapshots are created using SQLite **`VACUUM INTO`**, producing a clean, consistent `.sqlite` backup without taking the press server offline.
- Backups are stored inside the `backups/` directory alongside `database.db`.

## Creating a Manual Backup
1. Open **Backup & Restore** from the sidebar (Administrator / `backups.manage` permission required).
2. Add an optional note (e.g., *End-of-month close*).
3. Click **Create Backup Snapshot**.
4. Click **Download** to store an off-site copy on a USB drive or external storage.

## Automatic Scheduled Backups
- Toggle **Automatic Scheduled Backup** to **Enabled** and select an interval (`6h`, `12h`, `24h`, `72h`, or `168h`).
- The server checks every 15 minutes while running and records the timestamp in `company_settings`.

## Verifying Integrity
- Click **Verify Live DB** to run `PRAGMA integrity_check;` on the active database.
- Click **Verify** beside any snapshot to inspect its SQLite header, integrity result, and table row counts before restoring.

## Safe Restore Procedure
1. Optionally click **Upload Backup** to import an external `.sqlite`/`.db` snapshot (corrupt or non-SQLite files are rejected automatically).
2. Click **Restore** on the target snapshot and confirm in the dialog.
3. The server automatically:
   1. Verifies the target snapshot passes `PRAGMA integrity_check`.
   2. Creates a **pre-restore safety backup** of the current live database.
   3. Checkpoints WAL, safely replaces `database.db`, reopens, and verifies the live database.
   4. Records a `RESTORE` entry in the Audit Log.
