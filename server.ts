import dotenv from 'dotenv';
dotenv.config();

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { closeDb, createDatabaseBackup, getDb } from './server/db';
import { seedInitialData } from './server/seed';
import { syncEnvAdminAccount } from './server/auth';
import { createApiRouter } from './server/routes';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const isProduction = process.env.NODE_ENV === 'production';

// Initialize SQLite database schema, baseline business seed data, and optional env admin account
getDb();
seedInitialData();
syncEnvAdminAccount();

function checkScheduledAutoBackup(): void {
  try {
    const db = getDb();
    const rows = db
      .prepare(
        "SELECT setting_key, setting_value FROM company_settings WHERE setting_key IN ('auto_backup_enabled', 'auto_backup_interval_hours', 'auto_backup_last_run')"
      )
      .all() as Array<{ setting_key: string; setting_value: string }>;
    const cfg: Record<string, string> = {};
    for (const r of rows) cfg[r.setting_key] = r.setting_value;
    if (cfg.auto_backup_enabled !== '1') return;

    const parsedInterval = Number(cfg.auto_backup_interval_hours || '24');
    const intervalHours = Number.isFinite(parsedInterval) ? Math.max(1, Math.min(168, Math.round(parsedInterval))) : 24;
    const lastRunMs = cfg.auto_backup_last_run ? Date.parse(cfg.auto_backup_last_run) : 0;
    const elapsedMs = Date.now() - (Number.isFinite(lastRunMs) ? lastRunMs : 0);
    if (elapsedMs < intervalHours * 3600 * 1000) return;

    const backup = createDatabaseBackup('auto-scheduler', 'Scheduled automatic backup');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES ('auto_backup_last_run', ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`
    ).run(now, now);
    console.log(`[auto-backup] Created scheduled snapshot: ${backup.filename}`);
  } catch (err) {
    console.error('[auto-backup] Scheduled backup check failed:', err);
  }
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '25mb' }));

// Security headers suitable for ERP preview iframe
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use('/api', createApiRouter());

// Ensure unknown /api/* routes always return JSON 404 instead of SPA index.html
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Clean JSON responses for malformed bodies or oversized payloads
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.path.startsWith('/api')) {
    next(err);
    return;
  }
  const e = err as { status?: number; type?: string };
  if (e?.type === 'entity.too.large' || e?.status === 413) {
    res.status(413).json({ error: 'Request payload is too large (maximum 25 MB JSON body).' });
    return;
  }
  if (e?.type === 'entity.parse.failed' || (err instanceof SyntaxError && e?.status === 400)) {
    res.status(400).json({ error: 'Invalid JSON in request body.' });
    return;
  }
  next(err);
});

async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.STATIC_DIR
      ? path.resolve(process.env.STATIC_DIR)
      : path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  let shuttingDown = false;
  let backupTimer: ReturnType<typeof setInterval> | null = null;
  let initialBackupTimer: ReturnType<typeof setTimeout> | null = null;

  const server = app.listen(PORT, HOST, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
    console.log(`US Printings ERP server running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${actualPort}`);
    // Check auto-backup schedule every 15 minutes without keeping process alive during shutdown
    backupTimer = setInterval(checkScheduledAutoBackup, 15 * 60 * 1000);
    backupTimer.unref();
    initialBackupTimer = setTimeout(checkScheduledAutoBackup, 20_000);
    initialBackupTimer.unref();
  });

  const gracefulShutdown = (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Shutting down cleanly (${reason})...`);
    if (backupTimer) clearInterval(backupTimer);
    if (initialBackupTimer) clearTimeout(initialBackupTimer);

    const finalizeDb = () => {
      try {
        const db = getDb();
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch (err) {
        console.error('[server] WAL checkpoint warning during shutdown:', err);
      }
      closeDb();
      console.log('[server] SQLite closed cleanly.');
      process.exit(0);
    };

    const forceTimer = setTimeout(finalizeDb, 4000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      finalizeDb();
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('message', (msg) => {
    if (msg === 'shutdown') gracefulShutdown('IPC shutdown');
  });

  // Support Windows desktop sidecar clean shutdown over stdin (SIGTERM is hard-kill on Windows)
  if (process.env.ELECTRON_DESKTOP === '1' && process.stdin) {
    process.stdin.setEncoding('utf8');
    let buf = '';
    process.stdin.on('data', (chunk) => {
      buf += String(chunk);
      if (buf.includes('SHUTDOWN')) {
        gracefulShutdown('desktop stdin SHUTDOWN');
      }
    });
    process.stdin.on('end', () => gracefulShutdown('desktop stdin EOF'));
    process.stdin.resume();
  }
}

startServer().catch((err) => {
  console.error('Failed to start US Printings ERP server:', err);
  process.exit(1);
});
