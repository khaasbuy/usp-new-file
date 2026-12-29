import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  DatabaseBackup,
  Download,
  FlaskConical,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch, downloadAuthenticatedFile } from '../lib/api';
import { formatDisplayDate } from '../lib/erpMath';
import type {
  AuditLog,
  AuthUser,
  AutoBackupConfig,
  BackupRecord,
  BackupVerificationResult,
  IntegrityCheckResult,
  PermissionDef,
  Role,
} from '../types/erp';

type DemoDataStatus = {
  loaded: boolean;
  total_records: number;
  counts: Record<string, number>;
};

const DEMO_SUMMARY_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'customers', label: 'Customers' },
  { key: 'job_orders', label: 'Job Orders' },
  { key: 'invoices', label: 'Invoices' },
  { key: 'payments', label: 'Payments' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'purchases', label: 'Purchases' },
  { key: 'suppliers', label: 'Suppliers' },
  { key: 'employees', label: 'Employees' },
  { key: 'salary_payments', label: 'Salaries' },
  { key: 'machines', label: 'Machines' },
  { key: 'products', label: 'Products' },
];

export function BackupsView({
  onToast,
  onDataChanged,
}: {
  onToast: (message: string, tone?: 'success' | 'error') => void;
  onDataChanged?: () => void;
}) {
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [dbSize, setDbSize] = useState(0);
  const [backupDir, setBackupDir] = useState('');
  const [integrity, setIntegrity] = useState<IntegrityCheckResult | null>(null);
  const [autoConfig, setAutoConfig] = useState<AutoBackupConfig>({ enabled: false, interval_hours: 24, last_run: '' });
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [savingAuto, setSavingAuto] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [verifyModal, setVerifyModal] = useState<{ filename: string; result: BackupVerificationResult } | null>(null);
  const [demoStatus, setDemoStatus] = useState<DemoDataStatus | null>(null);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [removingDemo, setRemovingDemo] = useState(false);
  const [confirmRemoveDemo, setConfirmRemoveDemo] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadBackups = useCallback(async () => {
    try {
      const [res, demoRes] = await Promise.all([
        apiFetch<{
          backups: BackupRecord[];
          db_size_bytes: number;
          backup_dir?: string;
          integrity?: IntegrityCheckResult;
          auto_backup?: AutoBackupConfig;
        }>('/api/backups'),
        apiFetch<DemoDataStatus>('/api/demo-data/status').catch(() => null),
      ]);
      setBackups(res.backups);
      setDbSize(res.db_size_bytes);
      if (res.backup_dir) setBackupDir(res.backup_dir);
      if (res.integrity) setIntegrity(res.integrity);
      if (res.auto_backup) setAutoConfig(res.auto_backup);
      if (demoRes) setDemoStatus(demoRes);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load backups', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  async function handleLoadDemoData() {
    setLoadingDemo(true);
    try {
      const res = await apiFetch<{ already_loaded: boolean; status: DemoDataStatus }>('/api/demo-data/load', {
        method: 'POST',
      });
      setDemoStatus(res.status);
      onToast(
        res.already_loaded
          ? 'Demo data is already loaded in the database.'
          : `Loaded ${res.status.total_records} [DEMO] records. Real records were not modified.`,
        'success'
      );
      await loadBackups();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load demo data', 'error');
    } finally {
      setLoadingDemo(false);
    }
  }

  async function handleConfirmRemoveDemoData() {
    setRemovingDemo(true);
    try {
      const res = await apiFetch<{
        removed_total: number;
        skipped_count: number;
        status: DemoDataStatus;
      }>('/api/demo-data', { method: 'DELETE' });
      setDemoStatus(res.status);
      setConfirmRemoveDemo(false);
      onToast(
        res.skipped_count > 0
          ? `Removed ${res.removed_total} demo records. Kept ${res.skipped_count} record(s) linked to real business data.`
          : `Removed ${res.removed_total} demo records. All real business records remain intact.`,
        'success'
      );
      await loadBackups();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to remove demo data', 'error');
    } finally {
      setRemovingDemo(false);
    }
  }

  async function handleCreateBackup() {
    setCreating(true);
    try {
      await apiFetch('/api/backups', {
        method: 'POST',
        body: JSON.stringify({ notes }),
      });
      setNotes('');
      onToast('Database backup snapshot created and logged.', 'success');
      await loadBackups();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Backup failed', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleCheckIntegrity() {
    setChecking(true);
    try {
      const res = await apiFetch<{ integrity: IntegrityCheckResult }>('/api/backups/integrity');
      setIntegrity(res.integrity);
      onToast(
        res.integrity.ok
          ? `Live database integrity OK (${(res.integrity.size_bytes / 1024).toFixed(1)} KB).`
          : `Integrity check warning: ${res.integrity.status}`,
        res.integrity.ok ? 'success' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Integrity check failed', 'error');
    } finally {
      setChecking(false);
    }
  }

  async function handleSaveAutoConfig(enabled: boolean, intervalHours: number) {
    setSavingAuto(true);
    try {
      const res = await apiFetch<{ enabled: boolean; interval_hours: number }>('/api/backups/auto-config', {
        method: 'PUT',
        body: JSON.stringify({ enabled, interval_hours: intervalHours }),
      });
      setAutoConfig((prev) => ({ ...prev, enabled: res.enabled, interval_hours: res.interval_hours }));
      onToast(
        res.enabled
          ? `Automatic backup enabled (every ${res.interval_hours}h).`
          : 'Automatic backup disabled.',
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save auto-backup settings', 'error');
    } finally {
      setSavingAuto(false);
    }
  }

  async function handleVerifyBackup(filename: string) {
    try {
      const res = await apiFetch<{ filename: string; verification: BackupVerificationResult }>(
        `/api/backups/${encodeURIComponent(filename)}/verify`,
        { method: 'POST' }
      );
      setVerifyModal({ filename: res.filename, result: res.verification });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Verification failed', 'error');
    }
  }

  async function handleConfirmRestore() {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      await apiFetch('/api/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: restoreTarget }),
      });
      setRestoreTarget(null);
      onToast('Database restored safely. An automatic pre-restore safety backup was saved first.', 'success');
      await loadBackups();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Restore failed', 'error');
    } finally {
      setRestoring(false);
    }
  }

  async function handleUploadFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.endsWith('.sqlite') && !file.name.endsWith('.db')) {
      onToast('Please select a valid .sqlite or .db backup file.', 'error');
      return;
    }
    if (file.size > 18 * 1024 * 1024) {
      onToast('Browser upload supports backup files up to 18 MB.', 'error');
      return;
    }
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const base64 = btoa(binary);
      const res = await apiFetch<{ filename: string; verification: BackupVerificationResult }>('/api/backups/upload', {
        method: 'POST',
        body: JSON.stringify({ content_base64: base64, restore_now: false }),
      });
      onToast(`Uploaded and verified ${res.filename}. Click Restore when ready.`, 'success');
      await loadBackups();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Backup upload failed', 'error');
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Backup &amp; Restore</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            Online SQLite snapshots, integrity verification, scheduled auto-backup, and safe rollback with pre-restore safety copy.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={checking}
            onClick={handleCheckIntegrity}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
          >
            {integrity?.ok === false ? (
              <ShieldAlert className="w-4 h-4 text-rose-700" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            )}
            {checking ? 'Checking...' : integrity ? `Integrity: ${integrity.ok ? 'OK' : 'Check'}` : 'Verify Live DB'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".sqlite,.db"
            className="hidden"
            onChange={handleUploadFile}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            title="Upload a .sqlite or .db backup file (up to 18 MB)"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
          >
            <Upload className="w-4 h-4 text-[#1D4ED8]" />
            {uploading ? 'Uploading...' : 'Upload Backup'}
          </button>
        </div>
      </div>

      {/* Create Backup & Auto Schedule */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14.5px] font-semibold text-slate-900">Create Manual Snapshot</h3>
            <span className="text-[12.5px] text-slate-600 font-mono">
              Live DB: {(dbSize / 1024).toFixed(1)} KB
            </span>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional note (e.g. Before monthly close)"
              className="flex-1 px-3.5 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
            <button
              type="button"
              disabled={creating}
              onClick={handleCreateBackup}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white text-[13.5px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <DatabaseBackup className="w-4 h-4" />
              {creating ? 'Creating...' : 'Create Backup Snapshot'}
            </button>
          </div>
          {backupDir && (
            <div className="text-[11.5px] text-slate-500 font-mono truncate">
              Backup Directory: {backupDir}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[14.5px] font-semibold text-slate-900">Automatic Scheduled Backup</h3>
              <p className="text-[12px] text-slate-500">Runs quietly while server stays online</p>
            </div>
            <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={autoConfig.enabled}
                disabled={savingAuto}
                onChange={(e) => void handleSaveAutoConfig(e.target.checked, autoConfig.interval_hours)}
                className="w-4 h-4 accent-[#1D4ED8]"
              />
              {autoConfig.enabled ? 'Enabled' : 'Off'}
            </label>
          </div>
          <div className="flex items-center gap-3">
            <label className="text-[12.5px] text-slate-600 whitespace-nowrap">Every</label>
            <SearchableSelect
              value={String(autoConfig.interval_hours)}
              disabled={savingAuto}
              onChange={(val) => void handleSaveAutoConfig(autoConfig.enabled, Number(val))}
              compact
              className="w-44 shrink-0"
              searchPlaceholder="Search interval..."
              options={[
                { value: '6', label: '6 hours' },
                { value: '12', label: '12 hours' },
                { value: '24', label: '24 hours (Daily)' },
                { value: '72', label: '72 hours' },
                { value: '168', label: '168 hours (Weekly)' },
              ]}
            />
            <span className="text-[11.5px] text-slate-500 truncate">
              {autoConfig.last_run
                ? `Last run: ${autoConfig.last_run.slice(0, 16).replace('T', ' ')}`
                : 'No auto-run yet'}
            </span>
          </div>
        </div>
      </div>

      {/* Demo / Test Data Management */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-slate-100 border border-slate-200 text-slate-700">
              <FlaskConical className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold text-slate-900">Demo / Test Data</h3>
              <p className="text-[12.5px] text-slate-500 mt-0.5">
                All test records are labeled <span className="font-mono text-slate-700">[DEMO]</span> / <span className="font-mono text-slate-700">DEMO-</span> and tracked separately so you can remove only demo data without affecting real records.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loadingDemo || removingDemo || Boolean(demoStatus?.loaded)}
              onClick={() => void handleLoadDemoData()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-slate-200 disabled:text-slate-500 text-white rounded-lg cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {loadingDemo ? 'Loading...' : demoStatus?.loaded ? 'Demo Data Loaded' : 'Load Demo Data'}
            </button>
            <button
              type="button"
              disabled={loadingDemo || removingDemo || !demoStatus?.loaded}
              onClick={() => setConfirmRemoveDemo(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold bg-white hover:bg-rose-50 border border-rose-200 disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-white text-rose-700 rounded-lg cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4" />
              {removingDemo ? 'Removing...' : 'Remove Only Demo Data'}
            </button>
          </div>
        </div>

        {demoStatus?.loaded ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 pt-1">
            {DEMO_SUMMARY_FIELDS.map(({ key, label }) => (
              <div
                key={key}
                className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
              >
                <span className="text-[12px] text-slate-600 truncate">{label}</span>
                <span className="font-mono text-[12.5px] font-semibold text-slate-900 tabular-nums">
                  {demoStatus.counts[key] ?? 0}
                </span>
              </div>
            ))}
            <div className="px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-blue-900 truncate">Total Tracked</span>
              <span className="font-mono text-[12.5px] font-bold text-blue-900 tabular-nums">
                {demoStatus.total_records}
              </span>
            </div>
          </div>
        ) : (
          <div className="text-[12.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
            No demo dataset is currently loaded. Click <span className="font-medium text-slate-700">Load Demo Data</span> to populate realistic [DEMO] customers, jobs, invoices, payments, expenses, purchases, suppliers, employees, salaries, machines, and products.
          </div>
        )}
      </div>

      {/* Backup History Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Snapshot File</th>
                <th className="py-2.5 px-4">Created By</th>
                <th className="py-2.5 px-4">Notes</th>
                <th className="py-2.5 px-4 text-right">Size</th>
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {backups.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    No backup snapshots created yet. Click &ldquo;Create Backup Snapshot&rdquo; above.
                  </td>
                </tr>
              ) : (
                backups.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="py-3 px-5 font-mono text-[12px] text-[#1D4ED8] whitespace-nowrap">{b.filename}</td>
                    <td className="py-3 px-4 whitespace-nowrap">{b.created_by}</td>
                    <td className="py-3 px-4 text-slate-600">{b.notes || 'Manual snapshot'}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">{(b.size_bytes / 1024).toFixed(1)} KB</td>
                    <td className="py-3 px-4 font-mono text-[12px] text-slate-600 whitespace-nowrap">
                      {b.created_at.slice(0, 19).replace('T', ' ')}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleVerifyBackup(b.filename)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verify
                        </button>
                        <button
                          type="button"
                          onClick={() => setRestoreTarget(b.filename)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Restore
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthenticatedFile(`/api/backups/${b.filename}/download`, b.filename)
                              .catch((err) => onToast(err instanceof Error ? err.message : 'Download failed', 'error'))
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        onClose={() => setRestoreTarget(null)}
        onConfirm={() => void handleConfirmRestore()}
        title="Restore Database Snapshot?"
        description={restoreTarget || ''}
        message="This will replace the active US Printings database with the selected snapshot. An automatic safety backup of your current live database will be created and verified BEFORE restoring."
        confirmLabel="Restore Snapshot"
        tone="warning"
        loading={restoring}
      />

      <ConfirmDialog
        open={confirmRemoveDemo}
        onClose={() => setConfirmRemoveDemo(false)}
        onConfirm={() => void handleConfirmRemoveDemoData()}
        title="Remove Only Demo Data?"
        description={`${demoStatus?.total_records ?? 0} tracked [DEMO] records`}
        message="This will delete only records created by the Demo Data loader. All real business records, users, and settings will remain untouched. If any real record links to a demo customer, supplier, machine, or product, that parent record will be safely skipped and kept."
        confirmLabel="Remove Only Demo Data"
        tone="danger"
        loading={removingDemo}
      />

      <Dialog
        open={Boolean(verifyModal)}
        onClose={() => setVerifyModal(null)}
        title="Backup Integrity Report"
        description={verifyModal?.filename}
        maxWidthClass="max-w-lg"
      >
        {verifyModal && (
          <div className="space-y-4 text-[13px]">
            <div className={`px-3.5 py-2.5 rounded-lg border font-medium ${verifyModal.result.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
              PRAGMA integrity_check: {verifyModal.result.status} ({(verifyModal.result.size_bytes / 1024).toFixed(1)} KB)
            </div>
            <div>
              <div className="text-[12px] font-semibold text-slate-600 mb-2">Verified Table Row Counts</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {Object.entries(verifyModal.result.counts).map(([tbl, count]) => (
                  <div key={tbl} className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between">
                    <span className="font-mono text-[11.5px] text-slate-600">{tbl}</span>
                    <span className="font-mono font-semibold text-slate-900">{count}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setVerifyModal(null)}
                className="px-4 py-2 text-[13px] font-semibold bg-[#0B1F3A] text-white rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

export function UsersPermissionsView({
  currentUser,
  onToast,
}: {
  currentUser?: AuthUser | null;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}) {
  const [tab, setTab] = useState<'users' | 'roles' | 'audit'>('users');
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [allPerms, setAllPerms] = useState<PermissionDef[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [auditQuery, setAuditQuery] = useState('');

  // Create / Edit User
  const [addOpen, setAddOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<AuthUser | null>(null);
  const [form, setForm] = useState({
    username: '',
    full_name: '',
    email: '',
    password: '',
    role_id: '',
    is_active: '1',
  });
  const [formError, setFormError] = useState('');

  // Delete User Confirmation
  const [deleteTarget, setDeleteTarget] = useState<AuthUser | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  // Create / Edit Role
  const [roleDialogOpen, setRoleDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<Role | null>(null);
  const [roleForm, setRoleForm] = useState<{ name: string; description: string; permissions: string[] }>({
    name: '',
    description: '',
    permissions: [],
  });
  const [roleError, setRoleError] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [uRes, rRes, lRes] = await Promise.all([
        apiFetch<{ users: AuthUser[] }>('/api/users'),
        apiFetch<{ roles: Role[]; permissions: PermissionDef[] }>('/api/roles'),
        apiFetch<{ logs: AuditLog[] }>('/api/audit-logs'),
      ]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setAllPerms(rRes.permissions || []);
      setLogs(lRes.logs);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load user directory', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (tab !== 'audit') return;
    const t = setTimeout(() => {
      const url = auditQuery.trim()
        ? `/api/audit-logs?q=${encodeURIComponent(auditQuery.trim())}`
        : '/api/audit-logs';
      apiFetch<{ logs: AuditLog[] }>(url)
        .then((res) => setLogs(res.logs))
        .catch(() => {});
    }, 220);
    return () => clearTimeout(t);
  }, [auditQuery, tab]);

  function openCreateUser() {
    setEditingUser(null);
    setFormError('');
    setForm({
      username: '',
      full_name: '',
      email: '',
      password: '',
      role_id: String(roles[0]?.id || 1),
      is_active: '1',
    });
    setAddOpen(true);
  }

  function openEditUser(u: AuthUser) {
    setEditingUser(u);
    setFormError('');
    setForm({
      username: u.username,
      full_name: u.full_name,
      email: u.email || '',
      password: '',
      role_id: String(u.role_id),
      is_active: String(u.is_active),
    });
    setAddOpen(true);
  }

  async function handleSaveUser(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    try {
      if (editingUser) {
        const payload: Record<string, unknown> = {
          full_name: form.full_name,
          email: form.email,
          role_id: Number(form.role_id),
          is_active: Number(form.is_active),
        };
        if (form.password.trim()) payload.new_password = form.password.trim();
        await apiFetch(`/api/users/${editingUser.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast('User account updated.', 'success');
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            username: form.username,
            full_name: form.full_name,
            email: form.email,
            password: form.password,
            role_id: Number(form.role_id),
            is_active: Number(form.is_active),
          }),
        });
        onToast('User account created.', 'success');
      }
      setAddOpen(false);
      await loadAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save user');
    }
  }

  const totalAdminCount = users.filter((u) => u.role_name === 'Administrator').length;
  const activeAdminCount = users.filter((u) => u.role_name === 'Administrator' && u.is_active === 1).length;

  function getDeleteDisabledReason(u: AuthUser): string | null {
    if (currentUser && u.id === currentUser.id) {
      return 'You cannot delete your own logged-in account.';
    }
    if (u.role_name === 'Administrator' && totalAdminCount <= 1) {
      return 'Cannot delete the last remaining Administrator account.';
    }
    if (u.role_name === 'Administrator' && u.is_active === 1 && activeAdminCount <= 1) {
      return 'Cannot delete the last active Administrator account.';
    }
    return null;
  }

  async function handleConfirmDeleteUser() {
    if (!deleteTarget) return;
    setDeletingUser(true);
    try {
      await apiFetch(`/api/users/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      onToast(`User "${deleteTarget.username}" deleted.`, 'success');
      setDeleteTarget(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete user', 'error');
      setDeleteTarget(null);
    } finally {
      setDeletingUser(false);
    }
  }

  function openCreateRole() {
    setEditingRole(null);
    setRoleError('');
    setRoleForm({ name: '', description: '', permissions: ['dashboard.view'] });
    setRoleDialogOpen(true);
  }

  function openEditRole(r: Role) {
    setEditingRole(r);
    setRoleError('');
    setRoleForm({ name: r.name, description: r.description, permissions: [...r.permissions] });
    setRoleDialogOpen(true);
  }

  function togglePerm(code: string) {
    setRoleForm((prev) => ({
      ...prev,
      permissions: prev.permissions.includes(code)
        ? prev.permissions.filter((p) => p !== code)
        : [...prev.permissions, code],
    }));
  }

  async function handleSaveRole(e: FormEvent) {
    e.preventDefault();
    setRoleError('');
    try {
      if (editingRole) {
        await apiFetch(`/api/roles/${editingRole.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            description: roleForm.description,
            permissions: roleForm.permissions,
          }),
        });
        onToast(`Role "${editingRole.name}" permissions updated.`, 'success');
      } else {
        await apiFetch('/api/roles', {
          method: 'POST',
          body: JSON.stringify(roleForm),
        });
        onToast(`Custom role "${roleForm.name}" created.`, 'success');
      }
      setRoleDialogOpen(false);
      await loadAll();
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : 'Unable to save role');
    }
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Users &amp; Permissions</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            Role-based access control, custom roles, financial masking for press operators, and searchable security audit trail.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openCreateRole}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
            New Custom Role
          </button>
          <button
            type="button"
            onClick={openCreateUser}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Add User
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 border-b border-slate-200">
        {([
          { id: 'users', label: `Users (${users.length})` },
          { id: 'roles', label: `Roles Matrix (${roles.length})` },
          { id: 'audit', label: `Audit Log (${logs.length})` },
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2.5 text-[13.5px] font-medium border-b-2 cursor-pointer whitespace-nowrap ${
              tab === t.id ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white' : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'users' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Username</th>
                <th className="py-2.5 px-4">Full Name</th>
                <th className="py-2.5 px-4">Role</th>
                <th className="py-2.5 px-4">Email</th>
                <th className="py-2.5 px-4">Last Login</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {users.map((u) => {
                const disabledReason = getDeleteDisabledReason(u);
                return (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="py-3 px-5 font-mono font-medium text-[#1D4ED8] whitespace-nowrap">{u.username}</td>
                    <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">{u.full_name}</td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{u.role_name}</td>
                    <td className="py-3 px-4 text-slate-500">{u.email || '—'}</td>
                    <td className="py-3 px-4 font-mono text-[12.5px] text-slate-600 whitespace-nowrap">
                      {u.last_login_at ? formatDisplayDate(u.last_login_at) : 'Never'}
                    </td>
                    <td className="py-3 px-4"><StatusText status={u.is_active === 1 ? 'Active' : 'Inactive'} /></td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditUser(u)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(disabledReason)}
                          title={disabledReason || `Delete ${u.username}`}
                          aria-label={`Delete user ${u.username}`}
                          onClick={() => setDeleteTarget(u)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-rose-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'roles' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {roles.map((r) => (
            <div key={r.id} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
                    <h3 className="text-[15px] font-semibold text-slate-900">{r.name}</h3>
                    {r.is_system === 0 && (
                      <span className="text-[11px] font-medium text-[#1D4ED8]">Custom</span>
                    )}
                  </div>
                  {r.name !== 'Administrator' && (
                    <button
                      type="button"
                      onClick={() => openEditRole(r)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      Edit
                    </button>
                  )}
                </div>
                <p className="text-[13px] text-slate-500 mb-3">{r.description}</p>
              </div>
              <div className="text-[11.5px] text-slate-700 font-mono leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                {r.permissions.length > 0 ? r.permissions.join(' · ') : 'No permissions assigned'}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'audit' && (
        <div className="space-y-3">
          <div className="relative max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              placeholder="Search user, action, module, or details..."
              className="w-full pl-9 pr-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Time</th>
                  <th className="py-2.5 px-4">User</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Module</th>
                  <th className="py-2.5 px-5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">No matching audit log entries found.</td>
                  </tr>
                ) : (
                  logs.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-5 font-mono text-[12px] text-slate-500 whitespace-nowrap">
                        {l.created_at.slice(0, 19).replace('T', ' ')}
                      </td>
                      <td className="py-2.5 px-4 font-mono font-medium text-slate-800 whitespace-nowrap">{l.username}</td>
                      <td className="py-2.5 px-4 font-medium text-[#1D4ED8] whitespace-nowrap">{l.action}</td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{l.entity_type}</td>
                      <td className="py-2.5 px-5 text-slate-700">{l.details}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create / Edit User Dialog */}
      <Dialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={editingUser ? `Edit User — ${editingUser.username}` : 'Create ERP User'}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSaveUser} className="space-y-4">
          {formError && (
            <div role="alert" className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[13px]">
              {formError}
            </div>
          )}
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Full Name *</label>
            <input
              type="text"
              required
              value={form.full_name}
              onChange={(e) => setForm({ ...form, full_name: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>
          {!editingUser && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Username *</label>
              <input
                type="text"
                required
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
              />
            </div>
          )}
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Email</label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Role *</label>
              <SearchableSelect
                value={form.role_id}
                onChange={(val) => setForm({ ...form, role_id: val })}
                searchPlaceholder="Search role..."
                options={roles.map((r) => ({ value: String(r.id), label: r.name }))}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Status</label>
              <SearchableSelect
                value={form.is_active}
                onChange={(val) => setForm({ ...form, is_active: val })}
                searchPlaceholder="Search status..."
                options={[
                  { value: '1', label: 'Active' },
                  { value: '0', label: 'Inactive' },
                ]}
              />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">
              {editingUser ? 'Reset Password (leave blank to keep)' : 'Password *'}
            </label>
            <input
              type="password"
              required={!editingUser}
              minLength={6}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setAddOpen(false)} className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer">
              {editingUser ? 'Save Changes' : 'Create User'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Delete User Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingUser) setDeleteTarget(null);
        }}
        onConfirm={() => void handleConfirmDeleteUser()}
        title="Delete User"
        description={deleteTarget ? `${deleteTarget.full_name} (${deleteTarget.username})` : undefined}
        message="Are you sure you want to delete this user?"
        confirmLabel="Confirm Delete"
        cancelLabel="Cancel"
        tone="danger"
        loading={deletingUser}
      />

      {/* Create / Edit Role Dialog */}
      <Dialog
        open={roleDialogOpen}
        onClose={() => setRoleDialogOpen(false)}
        title={editingRole ? `Edit Role — ${editingRole.name}` : 'Create Custom Role'}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveRole} className="space-y-4">
          {roleError && (
            <div role="alert" className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[13px]">
              {roleError}
            </div>
          )}
          {!editingRole && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Role Name *</label>
              <input
                type="text"
                required
                value={roleForm.name}
                onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })}
                placeholder="e.g. Dispatch Coordinator"
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
              />
            </div>
          )}
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Description</label>
            <input
              type="text"
              value={roleForm.description}
              onChange={(e) => setRoleForm({ ...roleForm, description: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-2">
              Assigned Permissions ({roleForm.permissions.length})
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[260px] overflow-y-auto p-3 rounded-lg bg-slate-50 border border-slate-200">
              {allPerms.map((p) => (
                <label key={p.code} className="flex items-start gap-2 text-[12.5px] text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={roleForm.permissions.includes(p.code)}
                    onChange={() => togglePerm(p.code)}
                    className="mt-0.5 accent-[#1D4ED8]"
                  />
                  <span>
                    <span className="font-medium block">{p.label}</span>
                    <span className="font-mono text-[11px] text-slate-500">{p.code}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRoleDialogOpen(false)} className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer">
              {editingRole ? 'Save Permissions' : 'Create Role'}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
