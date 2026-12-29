import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Edit3, Network, Plus, Save, Trash2 } from 'lucide-react';
import { OfficialLogo } from './BrandMark';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { formatCurrency } from '../lib/erpMath';
import type { CompanySettings, DocumentSequence, LanInfo, MasterDataKey, MasterDataRecord, PaymentMethodConfig, SystemHealth } from '../types/erp';

const MASTER_TABS: Array<{ key: MasterDataKey; label: string; singular: string; hint: string }> = [
  { key: 'machine_categories', label: 'Machine Categories', singular: 'Machine Category', hint: 'Press & finishing machine classifications' },
  { key: 'machines', label: 'Machines', singular: 'Machine', hint: 'Offset presses, digital printers, cutters, and laminators' },
  { key: 'product_categories', label: 'Product Categories', singular: 'Product Category', hint: 'Commercial print product groupings' },
  { key: 'products', label: 'Products', singular: 'Product', hint: 'Standard print SKUs with default base rates' },
  { key: 'paper_types', label: 'Paper Types', singular: 'Paper Type', hint: 'Art paper, bleach board, kraft, offset, and sticker stocks' },
  { key: 'gsm_options', label: 'GSM Options', singular: 'GSM Option', hint: 'Configurable paper weight options' },
  { key: 'paper_sizes', label: 'Paper Sizes', singular: 'Paper Size', hint: 'Sheet sizes and standard print dimensions' },
  { key: 'printing_colours', label: 'Printing Colours', singular: 'Printing Colour', hint: 'CMYK, Pantone spot, and ink configurations' },
  { key: 'finishing_options', label: 'Finishing Options', singular: 'Finishing Option', hint: 'Lamination, UV, die-cutting, foil, and binding' },
];

interface SettingsViewProps {
  settings: CompanySettings;
  initialTab?: 'company' | 'documents' | 'database' | 'master-data';
  initialMasterKey?: MasterDataKey;
  onSettingsSaved: (updated: CompanySettings) => void;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

export function SettingsView({
  settings,
  initialTab = 'company',
  initialMasterKey = 'machine_categories',
  onSettingsSaved,
  onToast,
}: SettingsViewProps) {
  const [section, setSection] = useState<'company' | 'documents' | 'database' | 'master-data'>(initialTab);
  const [form, setForm] = useState<CompanySettings>(settings);
  const [saving, setSaving] = useState(false);
  const [sysInfo, setSysInfo] = useState<SystemHealth | null>(null);

  const [masterKey, setMasterKey] = useState<MasterDataKey>(initialMasterKey);
  const [masterItems, setMasterItems] = useState<MasterDataRecord[]>([]);
  const [machineCats, setMachineCats] = useState<MasterDataRecord[]>([]);
  const [productCats, setProductCats] = useState<MasterDataRecord[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MasterDataRecord | null>(null);
  const [itemForm, setItemForm] = useState({
    name: '',
    code: '',
    description: '',
    category_id: '',
    model: '',
    capacity: '',
    status: 'Operational',
    assigned_operator: '',
    notes: '',
    unit: 'pcs',
    base_rate: '0',
    default_paper_type: '',
    default_gsm: '',
    default_paper_size: '',
    default_colour: '',
    default_finishing: '',
    default_printing_sides: 'Double Side',
    gsm_value: '128',
    dimensions: '',
    is_active: '1',
  });
  const [itemError, setItemError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<MasterDataRecord | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [deleteWarning, setDeleteWarning] = useState<{ title: string; message: string } | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    setSection(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setMasterKey(initialMasterKey);
  }, [initialMasterKey]);

  useEffect(() => {
    if (section === 'database') {
      apiFetch<SystemHealth>('/api/system/info').then(setSysInfo).catch(() => {});
    }
  }, [section]);

  async function loadMaster(key: MasterDataKey) {
    setLoadingMaster(true);
    try {
      const res = await apiFetch<{ items: MasterDataRecord[] }>(`/api/master-data/${key}`);
      setMasterItems(res.items);
      if (key === 'machines') {
        const cats = await apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/machine_categories');
        setMachineCats(cats.items);
      }
      if (key === 'products') {
        const cats = await apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/product_categories');
        setProductCats(cats.items);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load master data', 'error');
    } finally {
      setLoadingMaster(false);
    }
  }

  useEffect(() => {
    if (section === 'master-data') {
      void loadMaster(masterKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, masterKey]);

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ settings: CompanySettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      onSettingsSaved(res.settings);
      onToast('Settings saved successfully.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  }

  function resetItemForm() {
    setItemForm({
      name: '',
      code: '',
      description: '',
      category_id: '',
      model: '',
      capacity: '',
      status: 'Operational',
      assigned_operator: '',
      notes: '',
      unit: 'pcs',
      base_rate: '0',
      default_paper_type: '',
      default_gsm: '',
      default_paper_size: '',
      default_colour: '',
      default_finishing: '',
      default_printing_sides: 'Double Side',
      gsm_value: '128',
      dimensions: '',
      is_active: '1',
    });
  }

  function openAddMasterItem() {
    setEditingItem(null);
    setItemError('');
    resetItemForm();
    setAddOpen(true);
  }

  function openEditMasterItem(it: MasterDataRecord) {
    setEditingItem(it);
    setItemError('');
    setItemForm({
      name: it.name || '',
      code: it.code || '',
      description: it.description || '',
      category_id: it.category_id ? String(it.category_id) : '',
      model: it.model || '',
      capacity: it.capacity || '',
      status: it.status || 'Operational',
      assigned_operator: it.assigned_operator || '',
      notes: it.notes || '',
      unit: it.unit || 'pcs',
      base_rate: String(it.base_rate ?? 0),
      default_paper_type: it.default_paper_type || '',
      default_gsm: it.default_gsm || '',
      default_paper_size: it.default_paper_size || '',
      default_colour: it.default_colour || '',
      default_finishing: it.default_finishing || '',
      default_printing_sides: it.default_printing_sides || 'Double Side',
      gsm_value: String(it.gsm_value ?? 128),
      dimensions: it.dimensions || '',
      is_active: String(it.is_active ?? 1),
    });
    setAddOpen(true);
  }

  async function handleSaveMasterItem(e: FormEvent) {
    e.preventDefault();
    setItemError('');
    try {
      const payload: Record<string, unknown> = {
        name: itemForm.name.trim(),
        description: itemForm.description.trim(),
        is_active: Number(itemForm.is_active),
      };
      if (masterKey === 'machines') {
        payload.code = itemForm.code.trim();
        payload.category_id = itemForm.category_id ? Number(itemForm.category_id) : null;
        payload.model = itemForm.model.trim();
        payload.capacity = itemForm.capacity.trim();
        payload.status = itemForm.status;
        payload.assigned_operator = itemForm.assigned_operator.trim();
        payload.notes = itemForm.notes.trim();
      } else if (masterKey === 'products') {
        payload.code = itemForm.code.trim();
        payload.category_id = itemForm.category_id ? Number(itemForm.category_id) : null;
        payload.unit = itemForm.unit.trim() || 'pcs';
        payload.base_rate = Number(itemForm.base_rate) || 0;
        payload.default_paper_type = itemForm.default_paper_type.trim();
        payload.default_gsm = itemForm.default_gsm.trim();
        payload.default_paper_size = itemForm.default_paper_size.trim();
        payload.default_colour = itemForm.default_colour.trim();
        payload.default_finishing = itemForm.default_finishing.trim();
        payload.default_printing_sides = itemForm.default_printing_sides.trim();
      } else if (masterKey === 'gsm_options') {
        payload.gsm_value = Number(itemForm.gsm_value) || 100;
      } else if (masterKey === 'paper_sizes') {
        payload.dimensions = itemForm.dimensions.trim();
      } else if (masterKey === 'finishing_options') {
        payload.base_rate = Number(itemForm.base_rate) || 0;
      }

      if (editingItem) {
        await apiFetch(`/api/master-data/${masterKey}/${editingItem.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast(`${activeMeta.singular} updated.`, 'success');
      } else {
        await apiFetch(`/api/master-data/${masterKey}`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Master data entry added.', 'success');
      }
      setAddOpen(false);
      setEditingItem(null);
      resetItemForm();
      await loadMaster(masterKey);
    } catch (err) {
      setItemError(err instanceof Error ? err.message : 'Unable to save entry.');
    }
  }

  async function handleConfirmDeleteMasterItem() {
    if (!deleteTarget) return;
    setDeletingItem(true);
    try {
      await apiFetch(`/api/master-data/${masterKey}/${deleteTarget.id}`, { method: 'DELETE' });
      onToast(`${activeMeta.singular} "${deleteTarget.name}" removed.`, 'success');
      setDeleteTarget(null);
      await loadMaster(masterKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cannot delete entry because it is referenced by existing records.';
      setDeleteTarget(null);
      setDeleteWarning({
        title: `Cannot Delete ${activeMeta.singular}`,
        message: msg,
      });
    } finally {
      setDeletingItem(false);
    }
  }

  const activeMeta = MASTER_TABS.find((t) => t.key === masterKey)!;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div>
        <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Settings &amp; Master Data</h2>
        <p className="text-[13.5px] text-slate-500 mt-0.5">
          Configure company branding, document prefixes, currency, printing press parameters, and database preferences.
        </p>
      </div>

      {/* Primary Section Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
        {([
          { id: 'company', label: 'Company & Branding' },
          { id: 'documents', label: 'Currency & Prefixes' },
          { id: 'master-data', label: 'Master Data Tables' },
          { id: 'database', label: 'Database & Printer' },
        ] as const).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSection(tab.id)}
            className={`px-4 py-2.5 text-[13.5px] font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              section === tab.id
                ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Company & Documents & Database Settings Forms */}
      {(section === 'company' || section === 'documents' || section === 'database') && (
        <form onSubmit={handleSaveSettings} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {section === 'company' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Company Name</label>
                <input
                  type="text"
                  value={form.company_name || ''}
                  onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Tagline</label>
                <input
                  type="text"
                  value={form.tagline || ''}
                  onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Phone Number</label>
                <input
                  type="text"
                  value={form.phone || ''}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">WhatsApp Number</label>
                <input
                  type="text"
                  value={form.whatsapp || ''}
                  onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Business Email</label>
                <input
                  type="email"
                  value={form.email || ''}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">NTN / Tax Registration</label>
                <input
                  type="text"
                  value={form.ntn_number || ''}
                  onChange={(e) => setForm({ ...form, ntn_number: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Press Address</label>
                <input
                  type="text"
                  value={form.address || ''}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:col-span-2 p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-[13px] font-semibold text-slate-900">Official Company Logo (Active)</div>
                  <p className="text-[12px] text-slate-500 leading-relaxed max-w-xl">
                    Embedded locally as a transparent high-resolution PNG inside the application and every generated PDF (Invoices, Job Orders, Machine Slips, Ledgers, and Reports). Works offline without internet access.
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 shrink-0 self-start sm:self-center">
                  <OfficialLogo className="h-10 w-auto" />
                </div>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Logo URL Override (optional)</label>
                <input
                  type="text"
                  value={form.logo_url || ''}
                  onChange={(e) => setForm({ ...form, logo_url: e.target.value })}
                  placeholder="Leave blank to keep the official US PRINTINGS logo active everywhere"
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Invoice Footer Terms</label>
                <textarea
                  rows={2}
                  value={form.invoice_footer || ''}
                  onChange={(e) => setForm({ ...form, invoice_footer: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            </div>
          )}

          {section === 'documents' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Currency Code</label>
                <SearchableSelect
                  value={form.currency || 'PKR'}
                  onChange={(val) => setForm({ ...form, currency: val })}
                  ariaLabel="Currency code"
                  placeholder="Select currency"
                  searchPlaceholder="Search currency..."
                  options={[
                    { value: 'PKR', label: 'PKR (Pakistani Rupee)' },
                    { value: 'USD', label: 'USD (US Dollar)' },
                    { value: 'AED', label: 'AED (UAE Dirham)' },
                    { value: 'GBP', label: 'GBP (British Pound)' },
                    { value: 'SAR', label: 'SAR (Saudi Riyal)' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Date Format</label>
                <SearchableSelect
                  value={form.date_format || 'DD MMM YYYY'}
                  onChange={(val) => setForm({ ...form, date_format: val })}
                  ariaLabel="Date format"
                  placeholder="Select date format"
                  searchPlaceholder="Search date format..."
                  options={[
                    { value: 'DD MMM YYYY', label: 'DD MMM YYYY (e.g. 25 Dec 2026)' },
                    { value: 'DD-MM-YYYY', label: 'DD-MM-YYYY (e.g. 25-12-2026)' },
                    { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (e.g. 2026-12-25)' },
                    { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY (e.g. 12/25/2026)' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Application Theme</label>
                <SearchableSelect
                  value={form.theme || 'light'}
                  onChange={(val) => setForm({ ...form, theme: val as 'light' | 'slate' })}
                  ariaLabel="Application theme"
                  placeholder="Select theme"
                  searchPlaceholder="Search theme..."
                  options={[
                    { value: 'light', label: 'US Printings Navy & Crisp White' },
                    { value: 'slate', label: 'Executive Light Slate' },
                  ]}
                />
              </div>

              {([
                ['prefix_customer', 'Customer ID Prefix'],
                ['prefix_job_order', 'Job Order Prefix'],
                ['prefix_invoice', 'Invoice Prefix'],
                ['prefix_payment', 'Payment Receipt Prefix'],
                ['prefix_expense', 'Expense Prefix'],
                ['prefix_purchase', 'Purchase Order Prefix'],
                ['prefix_machine_slip', 'Machine Slip Prefix'],
                ['prefix_adjustment', 'Ledger Adjustment Prefix'],
                ['prefix_supplier_payment', 'Supplier Payment Prefix'],
              ] as const).map(([key, label]) => (
                <div key={key}>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">{label}</label>
                  <input
                    type="text"
                    value={form[key] || ''}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              ))}

              <div className="md:col-span-3 pt-4 border-t border-slate-200">
                <NumberingFormatsManager onToast={onToast} />
              </div>

              <div className="md:col-span-3 pt-4 border-t border-slate-200">
                <PaymentMethodsManager onToast={onToast} />
              </div>
            </div>
          )}

          {section === 'database' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Receipt / Report Printer</label>
                  <input
                    type="text"
                    value={form.default_printer || ''}
                    onChange={(e) => setForm({ ...form, default_printer: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Central Database Service Port</label>
                  <input
                    type="text"
                    value={form.lan_server_port || '3000'}
                    onChange={(e) => setForm({ ...form, lan_server_port: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3 text-[13px]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div>
                    <div className="font-semibold text-slate-900">About US PRINTINGS ERP</div>
                    <p className="text-[12px] text-slate-500 mt-0.5">
                      Commercial printing press management system with offline-embedded branding and LAN-ready central SQLite database.
                    </p>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shrink-0 self-start sm:self-center">
                    <OfficialLogo className="h-8 w-auto" />
                  </div>
                </div>
                <div className="font-semibold text-slate-900">LAN-Ready Central Database Architecture</div>
                <p className="text-slate-600 leading-relaxed">
                  All client workstations connect through this central HTTP/REST API service rather than opening the SQLite file directly over SMB/network shares. Write-ahead logging (WAL) and foreign key constraints are enforced on every transaction.
                </p>
                {sysInfo && (
                  <div className="pt-2 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
                    <div>
                      <span className="text-slate-500 block">Engine</span>
                      <span className="font-mono font-medium text-slate-900">{sysInfo.db_engine}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">File Size</span>
                      <span className="font-mono font-medium text-slate-900">{(sysInfo.db_size_bytes / 1024).toFixed(1)} KB</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Version</span>
                      <span className="font-mono font-medium text-slate-900">v{sysInfo.app_version}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Customers / Orders</span>
                      <span className="font-mono font-medium text-slate-900">
                        {sysInfo.table_counts.customers ?? 0} / {sysInfo.table_counts.job_orders ?? 0}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <LanHostPanel onToast={onToast} />
            </div>
          )}

          <div className="flex justify-end pt-3 border-t border-slate-200">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white text-[13.5px] font-semibold rounded-lg cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      )}

      {/* Master Data Manager (9 Configurable Tables) */}
      {section === 'master-data' && (
        <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-4 items-start">
          {/* Mobile compact selector */}
          <div className="lg:hidden">
            <label htmlFor="master-data-select" className="block text-[12px] font-medium text-slate-600 mb-1">
              Master Data Table
            </label>
            <SearchableSelect
              id="master-data-select"
              value={masterKey}
              onChange={(val) => setMasterKey(val as MasterDataKey)}
              ariaLabel="Master Data Table"
              placeholder="Select master data table"
              searchPlaceholder="Search tables..."
              options={MASTER_TABS.map((t) => ({ value: t.key, label: t.label }))}
            />
          </div>

          {/* Desktop left navigation rail */}
          <div className="hidden lg:block bg-white border border-slate-200 rounded-xl p-2 space-y-0.5">
            {MASTER_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setMasterKey(t.key)}
                className={`w-full text-left px-3 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                  masterKey === t.key
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-900">{activeMeta.label}</h3>
                <p className="text-[12.5px] text-slate-500">{activeMeta.hint}</p>
              </div>
              <button
                type="button"
                onClick={openAddMasterItem}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Add {activeMeta.singular}
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                    {(masterKey === 'machines' || masterKey === 'products') && (
                      <th className="py-2.5 px-4">Code</th>
                    )}
                    <th className="py-2.5 px-5">Name</th>
                    {(masterKey === 'machines' || masterKey === 'products') && (
                      <th className="py-2.5 px-4">Category</th>
                    )}
                    {masterKey === 'machines' && (
                      <>
                        <th className="py-2.5 px-4">Model / Capacity</th>
                        <th className="py-2.5 px-4">Status</th>
                      </>
                    )}
                    {(masterKey === 'products' || masterKey === 'finishing_options') && (
                      <th className="py-2.5 px-4 text-right">Base Rate</th>
                    )}
                    {masterKey === 'gsm_options' && <th className="py-2.5 px-4">GSM Value</th>}
                    {masterKey === 'paper_sizes' && <th className="py-2.5 px-4">Dimensions</th>}
                    {masterKey !== 'machines' && <th className="py-2.5 px-4">Notes</th>}
                    <th className="py-2.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13.5px]">
                  {loadingMaster ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">Loading...</td>
                    </tr>
                  ) : masterItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        No records configured yet.
                      </td>
                    </tr>
                  ) : (
                    masterItems.map((it) => (
                      <tr key={it.id} className="hover:bg-slate-50">
                        {(masterKey === 'machines' || masterKey === 'products') && (
                          <td className="py-3 px-4 font-mono text-[12.5px] font-medium text-[#1D4ED8] whitespace-nowrap">
                            {it.code}
                          </td>
                        )}
                        <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">{it.name}</td>
                        {(masterKey === 'machines' || masterKey === 'products') && (
                          <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{it.category_name || '—'}</td>
                        )}
                        {masterKey === 'machines' && (
                          <>
                            <td className="py-3 px-4 text-slate-600">
                              {[it.model, it.capacity].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="py-3 px-4"><StatusText status={it.status || 'Operational'} /></td>
                          </>
                        )}
                        {(masterKey === 'products' || masterKey === 'finishing_options') && (
                          <td className="py-3 px-4 text-right font-mono tabular-nums">
                            {formatCurrency(Number(it.base_rate ?? 0), settings.currency || 'PKR')}
                          </td>
                        )}
                        {masterKey === 'gsm_options' && (
                          <td className="py-3 px-4 font-mono">{it.gsm_value} g/m²</td>
                        )}
                        {masterKey === 'paper_sizes' && (
                          <td className="py-3 px-4 font-mono text-[12.5px]">{it.dimensions || '—'}</td>
                        )}
                        {masterKey !== 'machines' && (
                          <td className="py-3 px-4 text-slate-500 max-w-[260px] truncate">{it.description || '—'}</td>
                        )}
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditMasterItem(it)}
                              title={`Edit ${it.name}`}
                              aria-label={`Edit ${it.name}`}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(it)}
                              title={`Delete ${it.name}`}
                              aria-label={`Delete ${it.name}`}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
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
        </div>
      )}

      {/* Add / Edit Master Data Item Dialog */}
      <Dialog
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
          setEditingItem(null);
        }}
        title={editingItem ? `Edit ${activeMeta.singular}` : `Add ${activeMeta.singular}`}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSaveMasterItem} className="space-y-4">
          {itemError && (
            <div role="alert" className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[13px]">
              {itemError}
            </div>
          )}

          {(masterKey === 'machines' || masterKey === 'products') && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Code</label>
              <input
                type="text"
                value={itemForm.code}
                onChange={(e) => setItemForm({ ...itemForm, code: e.target.value })}
                placeholder={masterKey === 'machines' ? 'e.g. MCH-07' : 'e.g. PRD-007'}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Name *</label>
            <input
              type="text"
              required
              value={itemForm.name}
              onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
              placeholder="Enter display name"
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>

          {masterKey === 'machines' && (
            <>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Machine Category</label>
                <SearchableSelect
                  value={itemForm.category_id}
                  onChange={(val) => setItemForm({ ...itemForm, category_id: val })}
                  ariaLabel="Machine category"
                  placeholder="Select category"
                  searchPlaceholder="Search machine categories..."
                  clearable
                  options={machineCats.map((c) => ({ value: String(c.id), label: c.name }))}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Model</label>
                  <input
                    type="text"
                    value={itemForm.model}
                    onChange={(e) => setItemForm({ ...itemForm, model: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Capacity</label>
                  <input
                    type="text"
                    value={itemForm.capacity}
                    onChange={(e) => setItemForm({ ...itemForm, capacity: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Operator</label>
                  <input
                    type="text"
                    value={itemForm.assigned_operator}
                    onChange={(e) => setItemForm({ ...itemForm, assigned_operator: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Status</label>
                  <SearchableSelect
                    value={itemForm.status}
                    onChange={(val) => setItemForm({ ...itemForm, status: val })}
                    ariaLabel="Machine status"
                    placeholder="Select status"
                    searchPlaceholder="Search status..."
                    options={[
                      { value: 'Operational', label: 'Operational' },
                      { value: 'Maintenance', label: 'Maintenance' },
                      { value: 'Offline', label: 'Offline' },
                    ]}
                  />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={itemForm.notes}
                  onChange={(e) => setItemForm({ ...itemForm, notes: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
            </>
          )}

          {masterKey === 'products' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Category</label>
                <SearchableSelect
                  value={itemForm.category_id}
                  onChange={(val) => setItemForm({ ...itemForm, category_id: val })}
                  ariaLabel="Product category"
                  placeholder="Select category"
                  searchPlaceholder="Search product categories..."
                  clearable
                  options={productCats.map((c) => ({ value: String(c.id), label: c.name }))}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Unit</label>
                <input
                  type="text"
                  value={itemForm.unit}
                  onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          )}

          {(masterKey === 'products' || masterKey === 'finishing_options') && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">
                Base Rate ({settings.currency || 'PKR'})
              </label>
              <input
                type="number"
                step="0.01"
                value={itemForm.base_rate}
                onChange={(e) => setItemForm({ ...itemForm, base_rate: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {masterKey === 'products' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Paper Type</label>
                <input
                  type="text"
                  value={itemForm.default_paper_type}
                  onChange={(e) => setItemForm({ ...itemForm, default_paper_type: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default GSM</label>
                <input
                  type="text"
                  value={itemForm.default_gsm}
                  onChange={(e) => setItemForm({ ...itemForm, default_gsm: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Paper Size</label>
                <input
                  type="text"
                  value={itemForm.default_paper_size}
                  onChange={(e) => setItemForm({ ...itemForm, default_paper_size: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Printing Colours</label>
                <input
                  type="text"
                  value={itemForm.default_colour}
                  onChange={(e) => setItemForm({ ...itemForm, default_colour: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Finishing</label>
                <input
                  type="text"
                  value={itemForm.default_finishing}
                  onChange={(e) => setItemForm({ ...itemForm, default_finishing: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Printing Sides</label>
                <SearchableSelect
                  value={itemForm.default_printing_sides}
                  onChange={(val) => setItemForm({ ...itemForm, default_printing_sides: val })}
                  ariaLabel="Default printing sides"
                  placeholder="Select printing sides"
                  searchPlaceholder="Search printing sides..."
                  options={[
                    { value: 'Single Side', label: 'Single Side' },
                    { value: 'Double Side', label: 'Double Side' },
                    { value: 'Front & Back', label: 'Front & Back' },
                  ]}
                />
              </div>
            </div>
          )}

          {masterKey === 'gsm_options' && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">GSM Numeric Value</label>
              <input
                type="number"
                value={itemForm.gsm_value}
                onChange={(e) => setItemForm({ ...itemForm, gsm_value: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {masterKey === 'paper_sizes' && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Dimensions</label>
              <input
                type="text"
                value={itemForm.dimensions}
                onChange={(e) => setItemForm({ ...itemForm, dimensions: e.target.value })}
                placeholder="e.g. 210 × 297 mm"
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {masterKey !== 'machines' && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={itemForm.description}
                onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {editingItem && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Active Status</label>
              <SearchableSelect
                value={itemForm.is_active}
                onChange={(val) => setItemForm({ ...itemForm, is_active: val })}
                ariaLabel="Active status"
                placeholder="Select status"
                searchPlaceholder="Search status..."
                options={[
                  { value: '1', label: 'Active' },
                  { value: '0', label: 'Inactive' },
                ]}
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                setAddOpen(false);
                setEditingItem(null);
              }}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
            >
              {editingItem ? 'Save Changes' : 'Save Entry'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Delete Master Data Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingItem) setDeleteTarget(null);
        }}
        onConfirm={() => void handleConfirmDeleteMasterItem()}
        title={`Delete ${activeMeta.singular}`}
        description={deleteTarget?.name}
        message={
          deleteTarget
            ? `Are you sure you want to delete "${deleteTarget.name}"? This action cannot be undone.`
            : ''
        }
        confirmLabel="Confirm Delete"
        cancelLabel="Cancel"
        tone="danger"
        loading={deletingItem}
      />

      {/* Delete Blocked Warning Dialog */}
      <Dialog
        open={Boolean(deleteWarning)}
        onClose={() => setDeleteWarning(null)}
        title={deleteWarning?.title || 'Cannot Delete Record'}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-5">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg border bg-amber-50 text-amber-700 border-amber-200 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <p className="text-[13.5px] text-slate-700 leading-relaxed pt-1">{deleteWarning?.message}</p>
          </div>
          <div className="flex justify-end pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setDeleteWarning(null)}
              className="px-4 py-2 text-[13px] font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function PaymentMethodsManager({ onToast }: { onToast: (msg: string, tone?: 'success' | 'error') => void }) {
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);
  const [name, setName] = useState('');

  async function load() {
    try {
      const res = await apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods');
      setMethods(res.methods);
    } catch {
      // ignore initial load error
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleAdd() {
    const trimmed = name.trim();
    if (trimmed.length < 2) return;
    try {
      await apiFetch('/api/payment-methods', { method: 'POST', body: JSON.stringify({ name: trimmed }) });
      setName('');
      onToast(`Payment method "${trimmed}" added.`, 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to add payment method', 'error');
    }
  }

  return (
    <div className="space-y-2.5">
      <label className="block text-[13px] font-semibold text-slate-800">Configurable Payment Methods</label>
      <div className="flex flex-wrap gap-2 text-[12.5px]">
        {methods.map((m) => (
          <span key={m.id} className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-800 border border-slate-200">
            {m.name}
          </span>
        ))}
      </div>
      <div className="flex gap-2 max-w-sm pt-1">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Add method (e.g. SadaPay, Wire)"
          className="flex-1 px-3 py-1.5 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
        />
        <button
          type="button"
          onClick={() => void handleAdd()}
          className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0B1F3A] hover:bg-[#112C52] text-white text-[12.5px] font-semibold rounded-lg cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add
        </button>
      </div>
    </div>
  );
}

const SEQUENCE_LABELS: Record<string, string> = {
  customer: 'Customer ID',
  employee: 'Employee ID',
  job_order: 'Job Order',
  invoice: 'Invoice',
  machine_slip: 'Machine Slip',
  payment: 'Payment Receipt',
  expense: 'Expense Voucher',
  purchase: 'Purchase Order',
  adjustment: 'Ledger Adjustment',
  supplier: 'Supplier ID',
  supplier_payment: 'Supplier Payment',
};

function formatPreviewSeq(s: DocumentSequence): string {
  const year = new Date().getFullYear();
  const nextVal = Number(s.last_value ?? 0) + 1;
  const num = String(nextVal).padStart(Number(s.padding || 4), '0');
  if (s.include_year === 1) {
    return `${s.prefix.toUpperCase()}${s.separator}${year}${s.separator}${num}`;
  }
  return `${s.prefix.toUpperCase()}${s.separator}${num}`;
}

function NumberingFormatsManager({ onToast }: { onToast: (msg: string, tone?: 'success' | 'error') => void }) {
  const [sequences, setSequences] = useState<DocumentSequence[]>([]);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  async function load() {
    try {
      const res = await apiFetch<{ sequences: DocumentSequence[] }>('/api/sequences');
      setSequences(res.sequences);
    } catch {
      // ignore if user lacks permission
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function updateLocal(seqKey: string, patch: Partial<DocumentSequence>) {
    setSequences((prev) => prev.map((s) => (s.seq_key === seqKey ? { ...s, ...patch } : s)));
  }

  async function saveSeq(s: DocumentSequence) {
    setSavingKey(s.seq_key);
    try {
      const res = await apiFetch<{ sequence: DocumentSequence }>(`/api/sequences/${s.seq_key}`, {
        method: 'PUT',
        body: JSON.stringify({
          prefix: s.prefix.toUpperCase(),
          padding: s.padding,
          separator: s.separator,
          include_year: s.include_year,
        }),
      });
      setSequences((prev) => prev.map((it) => (it.seq_key === s.seq_key ? res.sequence : it)));
      onToast(`Saved numbering format for ${SEQUENCE_LABELS[s.seq_key] || s.seq_key}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save numbering format', 'error');
    } finally {
      setSavingKey(null);
    }
  }

  if (sequences.length === 0) return null;

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-[13.5px] font-semibold text-slate-900">Atomic Document Numbering Formats</h3>
        <p className="text-[12px] text-slate-500">
          Numbers increment atomically in SQLite, never duplicate under concurrent LAN users, and never reuse cancelled document IDs. Click <strong>Update</strong> on a row to save — changes apply only to newly created numbers.
        </p>
      </div>
      <div className="overflow-x-auto border border-slate-200 rounded-lg">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
              <th className="py-2 px-3">Document Type</th>
              <th className="py-2 px-3">Prefix</th>
              <th className="py-2 px-3">Separator</th>
              <th className="py-2 px-3">Digits</th>
              <th className="py-2 px-3">Include Year</th>
              <th className="py-2 px-3">Next Preview</th>
              <th className="py-2 px-3 text-right">Update</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sequences.map((s) => (
              <tr key={s.seq_key}>
                <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                  {SEQUENCE_LABELS[s.seq_key] || s.seq_key}
                </td>
                <td className="py-2 px-3">
                  <input
                    type="text"
                    value={s.prefix}
                    onChange={(e) => updateLocal(s.seq_key, { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                    className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                  />
                </td>
                <td className="py-2 px-3">
                  <SearchableSelect
                    compact
                    value={s.separator}
                    onChange={(val) => updateLocal(s.seq_key, { separator: val as '-' | '/' | '' })}
                    ariaLabel={`Separator for ${SEQUENCE_LABELS[s.seq_key] || s.seq_key}`}
                    placeholder="None"
                    searchPlaceholder="Search..."
                    className="w-28"
                    options={[
                      { value: '-', label: 'Dash (-)' },
                      { value: '/', label: 'Slash (/)' },
                      { value: '', label: 'None' },
                    ]}
                  />
                </td>
                <td className="py-2 px-3">
                  <input
                    type="number"
                    min={3}
                    max={8}
                    value={s.padding}
                    onChange={(e) => updateLocal(s.seq_key, { padding: Number(e.target.value) })}
                    className="w-16 px-2 py-1 font-mono border border-slate-300 rounded"
                  />
                </td>
                <td className="py-2 px-3">
                  <input
                    type="checkbox"
                    checked={s.include_year === 1}
                    onChange={(e) => updateLocal(s.seq_key, { include_year: e.target.checked ? 1 : 0 })}
                    className="accent-[#1D4ED8]"
                  />
                </td>
                <td className="py-2 px-3 font-mono font-semibold text-[#1D4ED8] whitespace-nowrap">
                  {formatPreviewSeq(s)}
                </td>
                <td className="py-2 px-3 text-right">
                  <button
                    type="button"
                    disabled={savingKey === s.seq_key}
                    onClick={() => void saveSeq(s)}
                    className="px-2.5 py-1 text-[12px] font-medium bg-[#0B1F3A] hover:bg-[#112C52] text-white rounded cursor-pointer disabled:opacity-50"
                  >
                    {savingKey === s.seq_key ? '...' : 'Apply'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LanHostPanel({ onToast }: { onToast: (msg: string, tone?: 'success' | 'error') => void }) {
  const [lan, setLan] = useState<LanInfo | null>(null);

  useEffect(() => {
    apiFetch<LanInfo>('/api/system/lan-info').then(setLan).catch(() => {});
  }, []);

  function copyUrl(url: string) {
    navigator.clipboard?.writeText(url).then(
      () => onToast(`Copied ${url}`, 'success'),
      () => onToast('Unable to copy URL', 'error')
    );
  }

  if (!lan) return null;

  return (
    <div className="p-4 rounded-lg bg-blue-50/50 border border-blue-200 space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Network className="w-4 h-4 text-[#1D4ED8]" />
          LAN Host &amp; Multi-PC Connection Details
        </div>
        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Integrity: {lan.integrity.ok ? 'OK' : lan.integrity.status}
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
        <div>
          <span className="text-slate-500 block">Host Machine / OS</span>
          <span className="font-mono font-medium text-slate-900">{lan.hostname} ({lan.platform})</span>
        </div>
        <div>
          <span className="text-slate-500 block">Server Port / DB Size</span>
          <span className="font-mono font-medium text-slate-900">{lan.port} · {(lan.db_size_bytes / 1024).toFixed(1)} KB</span>
        </div>
        <div>
          <span className="text-slate-500 block">Local URL</span>
          <span className="font-mono font-medium text-[#1D4ED8]">{lan.local_url}</span>
        </div>
      </div>
      <div>
        <div className="text-[12px] font-medium text-slate-600 mb-1.5">Detected LAN URLs for Client Workstations:</div>
        <div className="flex flex-wrap gap-2">
          {(lan.lan_urls.length > 0 ? lan.lan_urls : [lan.local_url]).map((url) => (
            <button
              key={url}
              type="button"
              onClick={() => copyUrl(url)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-slate-300 hover:border-[#1D4ED8] font-mono text-[12px] text-slate-800 cursor-pointer"
            >
              {url}
              <Copy className="w-3 h-3 text-slate-400" />
            </button>
          ))}
        </div>
      </div>
      <p className="text-[12px] text-slate-600 leading-relaxed">
        On client PCs in the same office network, open the LAN URL above in Chrome/Edge or launch <span className="font-mono">scripts/start-client-windows.bat</span>. Never share <span className="font-mono">{lan.db_path}</span> directly over Windows SMB file sharing.
      </p>
    </div>
  );
}


