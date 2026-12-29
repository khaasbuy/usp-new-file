'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');

const APP_TITLE = 'US PRINTINGS ERP';
const APP_DATA_DIR_NAME = 'US_PRINTINGS_ERP';
const HEALTH_TIMEOUT_MS = 25000;
const HEALTH_POLL_INTERVAL_MS = 200;
const MAX_LOG_BYTES = 5 * 1024 * 1024;

// Guarantee persistent user data always resolves to %APPDATA%\US_PRINTINGS_ERP\data\database.db
app.setName(APP_DATA_DIR_NAME);
try {
  app.setPath('userData', path.join(app.getPath('appData'), APP_DATA_DIR_NAME));
} catch {
  // Fallback to Electron default if appData lookup is unavailable
}

let mainWindow = null;
let splashWindow = null;
let backendProcess = null;
let backendPort = null;
let isQuitting = false;
let activeDataDir = '';
let activeDbPath = '';
let activeBackupDir = '';
let activeLogPath = '';

// Single-instance lock prevents two processes from competing over SQLite WAL files
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } else if (splashWindow) {
    splashWindow.focus();
  }
});

function isValidSqliteFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < 4096) return false;
    const buf = Buffer.alloc(16);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString('utf8', 0, 15) === 'SQLite format 3';
  } catch {
    return false;
  }
}

function getPortableExeDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  return path.dirname(app.getPath('exe'));
}

function resolveRuntimePaths() {
  const isPackaged = app.isPackaged;
  if (isPackaged) {
    const resDir = process.resourcesPath;
    return {
      nodeExe: path.join(resDir, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'),
      serverDir: path.join(resDir, 'app-server'),
      serverEntry: path.join(resDir, 'app-server', 'server.js'),
      staticDir: path.join(resDir, 'app-server', 'dist'),
      seedDbPath: path.join(resDir, 'seed-db', 'database.db'),
    };
  }
  const repoRoot = path.resolve(__dirname, '..');
  return {
    nodeExe: process.env.NODE_BIN || 'node',
    serverDir: repoRoot,
    serverEntry: path.join(repoRoot, 'server.js'),
    staticDir: path.join(repoRoot, 'dist'),
    seedDbPath: path.join(repoRoot, 'database.db'),
  };
}

/**
 * Resolves a persistent writable user data directory that survives updates and uninstalls.
 * - Priority 1: Explicit US_PRINTINGS_DATA_DIR override
 * - Priority 2: Existing database.db in <exe-dir>/data/ (portable side-by-side mode)
 * - Priority 3: OS persistent userData directory (%APPDATA%\US_PRINTINGS_ERP\data on Windows)
 */
function ensurePersistentDatabase(seedDbPath) {
  let dataDir;
  if (process.env.US_PRINTINGS_DATA_DIR) {
    dataDir = path.resolve(process.env.US_PRINTINGS_DATA_DIR);
  } else {
    const portableCandidate = path.join(getPortableExeDir(), 'data');
    if (isValidSqliteFile(path.join(portableCandidate, 'database.db'))) {
      dataDir = portableCandidate;
    } else {
      dataDir = path.join(app.getPath('userData'), 'data');
    }
  }

  const backupDir = path.join(dataDir, 'backups');
  const logDir = path.join(dataDir, 'logs');
  const dbPath = path.join(dataDir, 'database.db');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });

  // Verify directory is genuinely writable
  const probe = path.join(dataDir, '.write-check');
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);

  // Never overwrite an existing database.db!
  if (!fs.existsSync(dbPath)) {
    if (isValidSqliteFile(seedDbPath)) {
      const tmpCopy = `${dbPath}.initializing`;
      fs.copyFileSync(seedDbPath, tmpCopy);
      fs.renameSync(tmpCopy, dbPath);
    }
  } else if (!isValidSqliteFile(dbPath)) {
    throw new Error(
      `Existing database file appears invalid or corrupted:\n${dbPath}\n\n` +
      `To protect your business records, US PRINTINGS ERP stopped before overwriting it.\n` +
      `Restore from a backup inside:\n${backupDir}`
    );
  }

  return {
    dataDir,
    dbPath,
    backupDir,
    logPath: path.join(logDir, 'server.log'),
  };
}

function appendLog(logPath, line) {
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_LOG_BYTES) {
      const prev = `${logPath}.prev`;
      if (fs.existsSync(prev)) fs.unlinkSync(prev);
      fs.renameSync(logPath, prev);
    }
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // ignore logging failure
  }
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr !== 'object') {
        srv.close(() => reject(new Error('Could not allocate a local port.')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        timeout: 1500,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve(false);
            return;
          }
          try {
            const parsed = JSON.parse(body);
            resolve(Boolean(parsed && parsed.ok === true && parsed.db_connected === true));
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

async function waitForBackend(port, child, getStderr) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const detail = getStderr().trim();
      throw new Error(
        `The local ERP backend stopped unexpectedly (exit code ${child.exitCode}).` +
        (detail ? `\n\nDetails:\n${detail.slice(-800)}` : '')
      );
    }
    const ok = await checkHealth(port);
    if (ok) return;
    await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
  }
  throw new Error(
    `The local ERP backend did not respond within ${Math.round(HEALTH_TIMEOUT_MS / 1000)} seconds on 127.0.0.1:${port}.`
  );
}

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 440,
    height: 250,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    center: true,
    backgroundColor: '#0B1F3A',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      body {
        margin: 0; height: 100vh; display: flex; flex-direction: column;
        align-items: center; justify-content: center;
        background: #0B1F3A; color: #FFFFFF;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        user-select: none; border: 1px solid #1E3A8A; box-sizing: border-box;
      }
      h1 { font-size: 20px; font-weight: 700; letter-spacing: 0.04em; margin: 0 0 8px; }
      p { font-size: 13px; color: #CBD5E1; margin: 0 0 22px; }
      .bar { width: 220px; height: 4px; background: rgba(255,255,255,0.16); border-radius: 4px; overflow: hidden; }
      .bar::after {
        content: ''; display: block; width: 42%; height: 100%; background: #3B82F6;
        border-radius: 4px; animation: slide 1.1s ease-in-out infinite;
      }
      @keyframes slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(250%); } }
    </style>
  </head>
  <body>
    <h1>US PRINTINGS ERP</h1>
    <p>Starting local database and desktop workspace...</p>
    <div class="bar"></div>
  </body>
</html>`;
  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  splashWindow.on('closed', () => { splashWindow = null; });
}

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Data Folder',
          click: () => { if (activeDataDir) shell.openPath(activeDataDir); },
        },
        {
          label: 'Open Backups Folder',
          click: () => { if (activeBackupDir) shell.openPath(activeBackupDir); },
        },
        {
          label: 'Open Server Log',
          click: () => { if (activeLogPath) shell.openPath(activeLogPath); },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit US PRINTINGS ERP' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check Server Status',
          click: async () => {
            const healthy = backendPort ? await checkHealth(backendPort) : false;
            dialog.showMessageBox(mainWindow || undefined, {
              type: healthy ? 'info' : 'warning',
              title: APP_TITLE,
              message: healthy ? 'Local ERP Server is Healthy' : 'Local ERP Server Not Responding',
              detail: `Address: http://127.0.0.1:${backendPort || 'N/A'}\nDatabase: ${activeDbPath}\nBackups: ${activeBackupDir}\nLog: ${activeLogPath}`,
            });
          },
        },
        {
          label: 'About US PRINTINGS ERP',
          click: () => {
            dialog.showMessageBox(mainWindow || undefined, {
              type: 'info',
              title: `About ${APP_TITLE}`,
              message: `${APP_TITLE} v${app.getVersion()}`,
              detail: 'Offline-first Commercial Printing Press ERP.\nBackend: Bundled Node.js 22+ sidecar + SQLite (WAL mode).',
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1024,
    minHeight: 640,
    title: APP_TITLE,
    backgroundColor: '#F8FAFC',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('blob:') || url.startsWith('about:')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    if (splashWindow) splashWindow.close();
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(`http://127.0.0.1:${port}`);
}

function stopBackendGracefully() {
  return new Promise((resolve) => {
    if (!backendProcess || backendProcess.exitCode !== null) {
      backendProcess = null;
      resolve();
      return;
    }

    const child = backendProcess;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      backendProcess = null;
      resolve();
    };

    const forceTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish();
    }, 5000);
    forceTimer.unref();

    child.once('exit', () => {
      clearTimeout(forceTimer);
      finish();
    });

    appendLog(activeLogPath, 'Requesting graceful backend shutdown (WAL checkpoint)...');
    try {
      if (child.stdin && child.stdin.writable) {
        child.stdin.write('SHUTDOWN\n');
        child.stdin.end();
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
  });
}

ipcMain.handle('erp:get-desktop-info', () => ({
  isDesktop: true,
  version: app.getVersion(),
  dataDir: activeDataDir,
  backupDir: activeBackupDir,
  port: backendPort,
}));

ipcMain.handle('erp:open-data-folder', async () => {
  if (activeDataDir) await shell.openPath(activeDataDir);
});

ipcMain.handle('erp:open-backups-folder', async () => {
  if (activeBackupDir) await shell.openPath(activeBackupDir);
});

async function bootstrap() {
  createSplashWindow();
  buildAppMenu();

  const paths = resolveRuntimePaths();
  if (app.isPackaged && !fs.existsSync(paths.nodeExe)) {
    throw new Error(`Bundled Node.js runtime not found:\n${paths.nodeExe}`);
  }
  if (!fs.existsSync(paths.serverEntry)) {
    throw new Error(`Compiled backend server.js not found:\n${paths.serverEntry}`);
  }
  if (!fs.existsSync(path.join(paths.staticDir, 'index.html'))) {
    throw new Error(`Production frontend build (dist/index.html) not found:\n${paths.staticDir}`);
  }

  const storage = ensurePersistentDatabase(paths.seedDbPath);
  activeDataDir = storage.dataDir;
  activeDbPath = storage.dbPath;
  activeBackupDir = storage.backupDir;
  activeLogPath = storage.logPath;

  appendLog(activeLogPath, `Starting ${APP_TITLE} v${app.getVersion()}`);
  appendLog(activeLogPath, `Node sidecar: ${paths.nodeExe}`);
  appendLog(activeLogPath, `Server entry: ${paths.serverEntry}`);
  appendLog(activeLogPath, `Database path: ${activeDbPath}`);

  const port = await findAvailablePort();
  backendPort = port;

  let stderrBuffer = '';
  const child = spawn(paths.nodeExe, [paths.serverEntry], {
    cwd: paths.serverDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DB_PATH: activeDbPath,
      STATIC_DIR: paths.staticDir,
      ELECTRON_DESKTOP: '1',
    },
  });
  backendProcess = child;

  child.stdout.on('data', (chunk) => {
    appendLog(activeLogPath, `[stdout] ${String(chunk).trimEnd()}`);
  });
  child.stderr.on('data', (chunk) => {
    const text = String(chunk).trimEnd();
    stderrBuffer = (stderrBuffer + '\n' + text).slice(-2000);
    appendLog(activeLogPath, `[stderr] ${text}`);
  });

  child.on('error', (err) => {
    appendLog(activeLogPath, `Backend spawn error: ${err.message}`);
  });

  child.on('exit', (code, signal) => {
    appendLog(activeLogPath, `Backend exited (code=${code}, signal=${signal || 'none'})`);
    if (!isQuitting && mainWindow) {
      dialog.showErrorBox(
        APP_TITLE,
        `The local ERP server stopped unexpectedly (code ${code ?? 'unknown'}).\n\nPlease restart the application. Log file:\n${activeLogPath}`
      );
      app.quit();
    }
  });

  await waitForBackend(port, child, () => stderrBuffer);
  appendLog(activeLogPath, `Health check passed on http://127.0.0.1:${port}/api/health`);
  createMainWindow(port);
}

app.whenReady().then(() => {
  bootstrap().catch(async (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (activeLogPath) appendLog(activeLogPath, `STARTUP ERROR: ${msg}`);
    if (splashWindow) splashWindow.close();
    dialog.showErrorBox(
      `${APP_TITLE} - Startup Failed`,
      `${msg}${activeLogPath ? `\n\nDiagnostic log:\n${activeLogPath}` : ''}`
    );
    await stopBackendGracefully();
    app.quit();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  isQuitting = true;
  if (backendProcess && backendProcess.exitCode === null) {
    event.preventDefault();
    await stopBackendGracefully();
    app.exit(0);
  }
});
