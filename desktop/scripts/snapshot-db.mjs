import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function fail(msg) {
  console.error(`[snapshot-db] ERROR: ${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const sourceArg = args[0];
const targetArg = args[1];

if (!sourceArg || !targetArg) {
  fail('Usage: node snapshot-db.mjs <source-database.db> <target-snapshot.db>');
}

const sourceDbPath = path.resolve(sourceArg);
const targetDbPath = path.resolve(targetArg);

if (!fs.existsSync(sourceDbPath)) {
  fail(`Source database file not found: ${sourceDbPath}`);
}
if (sourceDbPath.toLowerCase() === targetDbPath.toLowerCase()) {
  fail('Target snapshot path must be different from the source database path.');
}

const requiredTables = [
  'users',
  'roles',
  'permissions',
  'customers',
  'job_orders',
  'invoices',
  'payments',
  'company_settings',
];

function inspectHeader(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size < 4096) {
    fail(`Database file is unexpectedly small (${stat.size} bytes): ${filePath}`);
  }
  const buf = Buffer.alloc(16);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (buf.toString('utf8', 0, 15) !== 'SQLite format 3') {
    fail(`File does not have a valid SQLite 3 header: ${filePath}`);
  }
}

function verifyDatabase(filePath, label) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const ic = db.prepare('PRAGMA integrity_check;').get();
    const status = ic && typeof ic.integrity_check === 'string' ? ic.integrity_check : 'unknown';
    if (status !== 'ok') {
      fail(`${label} failed PRAGMA integrity_check: ${status}`);
    }
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all();
    const tables = tableRows.map((r) => String(r.name));
    const missing = requiredTables.filter((t) => !tables.includes(t));
    if (missing.length > 0) {
      fail(`${label} is missing required ERP tables: ${missing.join(', ')}`);
    }
    const counts = {};
    for (const t of ['users', 'customers', 'job_orders', 'invoices', 'payments', 'expenses', 'suppliers', 'employees']) {
      if (tables.includes(t)) {
        const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).get();
        counts[t] = Number(row?.cnt ?? 0);
      }
    }
    return { tableCount: tables.length, counts };
  } finally {
    db.close();
  }
}

try {
  inspectHeader(sourceDbPath);
  const sourceStats = verifyDatabase(sourceDbPath, 'Source database');

  fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
  if (fs.existsSync(targetDbPath)) {
    fs.unlinkSync(targetDbPath);
  }

  // Open source strictly read-only so original database.db is never modified
  const srcDb = new DatabaseSync(sourceDbPath, { readOnly: true });
  try {
    const escapedTarget = targetDbPath.replace(/'/g, "''");
    srcDb.exec(`VACUUM INTO '${escapedTarget}';`);
  } finally {
    srcDb.close();
  }

  inspectHeader(targetDbPath);
  const snapStats = verifyDatabase(targetDbPath, 'Seed snapshot');

  if (snapStats.tableCount !== sourceStats.tableCount) {
    fail(`Table count mismatch (source=${sourceStats.tableCount}, snapshot=${snapStats.tableCount})`);
  }
  for (const [table, count] of Object.entries(sourceStats.counts)) {
    if (snapStats.counts[table] !== count) {
      fail(`Row count mismatch in ${table} (source=${count}, snapshot=${snapStats.counts[table]})`);
    }
  }

  console.log(`[snapshot-db] OK: ${snapStats.tableCount} tables verified and copied via VACUUM INTO`);
  console.log(`[snapshot-db] Source (untouched): ${sourceDbPath}`);
  console.log(`[snapshot-db] Snapshot (ready)  : ${targetDbPath}`);
  console.log(`[snapshot-db] Row counts        : ${JSON.stringify(snapStats.counts)}`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
