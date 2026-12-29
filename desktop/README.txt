US PRINTINGS ERP - Portable Windows Edition (v3.0.0)
=====================================================

REQUIREMENTS
- Windows 10 (64-bit) or Windows 11 (64-bit)
- No Node.js installation required (Node.js 22 x64 runtime is bundled)
- No internet connection required for local ERP operations

HOW TO RUN
1. Extract US_PRINTINGS_ERP_PORTABLE.zip to a folder (for example: C:\US_PRINTINGS_ERP\).
2. Double-click US_PRINTINGS_ERP.exe.
3. Wait a few seconds while the local database server starts.
4. Sign in with your ERP username and password.

WHERE YOUR DATA IS SAVED (PROTECTED)
Your live SQLite database and backups are stored in a persistent writable folder:
  %APPDATA%\US_PRINTINGS_ERP\data\database.db
  %APPDATA%\US_PRINTINGS_ERP\data\backups\
  %APPDATA%\US_PRINTINGS_ERP\data\logs\server.log

- Updating or moving the application folder will NOT delete or overwrite your records.
- Only one running instance is allowed at a time to protect your database.
- Closing the window safely checkpoints and closes SQLite WAL files.
- To open these folders quickly, use the top menu: File > Open Data Folder / Open Backups Folder.

BACKUP & RESTORE
1. Inside the app, open Backup & Restore to create, verify, download, or restore snapshots.
2. You can also copy the entire %APPDATA%\US_PRINTINGS_ERP\data\ folder while the app is closed.
3. Always keep a copy of recent backups on a USB drive or secondary storage.

TROUBLESHOOTING
- If startup fails, open the diagnostic log shown in the error dialog:
  %APPDATA%\US_PRINTINGS_ERP\data\logs\server.log
- Do NOT run US_PRINTINGS_ERP.exe directly from inside the ZIP file; extract it first.
- Windows SmartScreen may show a warning on unsigned builds; click "More info" -> "Run anyway" if you built/trusted this package.
