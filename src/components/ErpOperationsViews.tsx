import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  BookOpen,
  Download,
  Edit3,
  FolderPlus,
  History,
  Plus,
  Printer,
  Search,
  Trash2,
  Wallet,
} from 'lucide-react';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { calculateSalaryTotals, formatCurrency, formatDisplayDate } from '../lib/erpMath';
import {
  exportBusinessSummaryPDF,
  exportEmployeeProfilePDF,
  exportExpensesPDF,
  exportPurchasesReportPDF,
  exportSalaryHistoryPDF,
  exportSalarySlipPDF,
  exportSupplierLedgerPDF,
} from '../lib/exports';
import { printDocument } from '../lib/print';
import type {
  CompanySettings,
  DashboardData,
  Employee,
  Expense,
  ExpenseCategory,
  PaymentMethodConfig,
  Purchase,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
} from '../types/erp';

interface CommonProps {
  settings: Partial<CompanySettings>;
  onDataChanged: () => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  openAddTrigger?: number;
}

/* ==================== EXPENSES VIEW ==================== */
export function ExpensesView({ settings, onDataChanged, onToast, openAddTrigger = 0 }: CommonProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<Array<{ month: string; count: number; total: number }>>([]);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState({
    category: 'Raw Materials', title: '', vendor: '', amount: '',
    payment_method: 'Cash', expense_date: new Date().toISOString().slice(0, 10), notes: '',
  });

  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCat, setNewCat] = useState({ name: '', description: '' });
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function loadLookups() {
    const [cRes, mRes] = await Promise.all([
      apiFetch<{ categories: ExpenseCategory[] }>('/api/expense-categories'),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
    ]);
    setCategories(cRes.categories);
    setMethods(mRes.methods.filter((m) => m.is_active !== 0));
  }

  async function loadExpenses() {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (catFilter !== 'all') params.set('category', catFilter);
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    const res = await apiFetch<{
      expenses: Expense[];
      monthly_summary: Array<{ month: string; count: number; total: number }>;
    }>(`/api/expenses?${params.toString()}`);
    setExpenses(res.expenses);
    setMonthlySummary(res.monthly_summary || []);
  }

  useEffect(() => { void loadLookups(); }, []);
  useEffect(() => {
    const t = setTimeout(() => void loadExpenses(), 160);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, catFilter, fromDate, toDate]);

  useEffect(() => {
    if (openAddTrigger > 0) openAdd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAddTrigger]);

  function openAdd() {
    setEditing(null);
    setForm({
      category: categories[0]?.name || 'Raw Materials',
      title: '', vendor: '', amount: '',
      payment_method: methods[0]?.name || 'Cash',
      expense_date: new Date().toISOString().slice(0, 10),
      notes: '',
    });
    setOpen(true);
  }

  function openEdit(ex: Expense) {
    setEditing(ex);
    setForm({
      category: ex.category,
      title: ex.title,
      vendor: ex.vendor || '',
      amount: String(ex.amount),
      payment_method: ex.payment_method || 'Cash',
      expense_date: ex.expense_date,
      notes: ex.notes || '',
    });
    setOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload = { ...form, amount: Number(form.amount) };
      if (editing) {
        await apiFetch(`/api/expenses/${editing.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Expense updated.', 'success');
      } else {
        await apiFetch('/api/expenses', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Expense recorded.', 'success');
      }
      setOpen(false);
      await loadExpenses();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save expense', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteExpense() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/expenses/${deleteTarget.id}`, { method: 'DELETE' });
      onToast(`Expense ${deleteTarget.expense_number} deleted.`, 'success');
      setDeleteTarget(null);
      await loadExpenses();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete expense', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/expense-categories', { method: 'POST', body: JSON.stringify(newCat) });
      setNewCat({ name: '', description: '' });
      setCatModalOpen(false);
      await loadLookups();
      onToast('Expense category added.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to add category', 'error');
    }
  }

  const totalFiltered = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const catNames = categories.length > 0 ? categories.map((c) => c.name) : ['Raw Materials', 'Utilities', 'Maintenance', 'Salaries', 'Rent', 'Delivery', 'Office Supplies'];
  const editCatOptions = form.category && !catNames.includes(form.category) ? [form.category, ...catNames] : catNames;
  const methodNames = methods.length > 0 ? methods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque', 'Online'];
  const editMethodOptions = form.payment_method && !methodNames.includes(form.payment_method) ? [form.payment_method, ...methodNames] : methodNames;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Expenses</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            {expenses.length} vouchers · Filtered Total: <span className="font-mono font-semibold text-rose-700">{formatCurrency(totalFiltered, currency)}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setCatModalOpen(true)} className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer">
            <FolderPlus className="w-4 h-4" /> Categories
          </button>
          <button type="button" onClick={() => printDocument({ kind: 'expenses', expenses, settings })} className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer">
            <Printer className="w-4 h-4" /> Print
          </button>
          <button type="button" onClick={() => exportExpensesPDF(expenses, settings)} className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer">
            <Download className="w-4 h-4" /> PDF Report
          </button>
          <button type="button" onClick={openAdd} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer">
            <Plus className="w-4 h-4" /> Add Expense
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col lg:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search voucher #, description, vendor, or category..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <SearchableSelect
            value={catFilter}
            onChange={setCatFilter}
            ariaLabel="Filter expenses by category"
            placeholder="All Categories"
            searchPlaceholder="Search categories..."
            clearable
            clearValue="all"
            className="w-48 shrink-0"
            options={[
              { value: 'all', label: 'All Categories' },
              ...catNames.map((c) => ({ value: c, label: c })),
            ]}
          />
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
        </div>
      </div>

      {/* Monthly Summary Strip */}
      {monthlySummary.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          {monthlySummary.slice(0, 6).map((m) => (
            <div key={m.month} className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] text-slate-500 font-mono">{m.month}</div>
              <div className="text-[15px] font-bold font-mono tabular-nums text-slate-900 mt-0.5">{formatCurrency(m.total, currency)}</div>
              <div className="text-[11px] text-slate-400">{m.count} voucher{m.count === 1 ? '' : 's'}</div>
            </div>
          ))}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-5">Voucher #</th>
              <th className="py-2.5 px-4">Category</th>
              <th className="py-2.5 px-4">Description</th>
              <th className="py-2.5 px-4">Vendor</th>
              <th className="py-2.5 px-4">Method</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4 text-right">Amount</th>
              <th className="py-2.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {expenses.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 px-5 text-center text-slate-500">
                  No expenses recorded yet. Click <strong>Add Expense</strong> above to record a voucher.
                </td>
              </tr>
            ) : expenses.map((ex) => (
              <tr key={ex.id} className="hover:bg-slate-50">
                <td className="py-3 px-5 font-mono text-[#1D4ED8] whitespace-nowrap">{ex.expense_number}</td>
                <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{ex.category}</td>
                <td className="py-3 px-4 font-medium text-slate-900">{ex.title}</td>
                <td className="py-3 px-4 text-slate-600">{ex.vendor || '—'}</td>
                <td className="py-3 px-4 text-slate-600">{ex.payment_method}</td>
                <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(ex.expense_date, dateFormat)}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-rose-700 whitespace-nowrap">{formatCurrency(ex.amount, currency)}</td>
                <td className="py-3 px-5 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(ex)}
                      title="Edit expense voucher"
                      aria-label={`Edit expense ${ex.expense_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(ex)}
                      title="Delete expense voucher"
                      aria-label={`Delete expense ${ex.expense_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={open} onClose={() => setOpen(false)} title={editing ? `Edit Expense ${editing.expense_number}` : 'Record Expense Voucher'} maxWidthClass="max-w-lg">
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Category</label>
              <SearchableSelect
                value={form.category}
                onChange={(val) => setForm({ ...form, category: val })}
                ariaLabel="Expense category"
                placeholder="Select category"
                searchPlaceholder="Search categories..."
                options={editCatOptions.map((c) => ({ value: c, label: c }))}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Amount ({currency}) *</label>
              <input required type="number" min={0.01} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Title / Description *</label>
            <input required type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Vendor</label>
              <input type="text" value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Method</label>
              <SearchableSelect
                value={form.payment_method}
                onChange={(val) => setForm({ ...form, payment_method: val })}
                ariaLabel="Expense payment method"
                placeholder="Select method"
                searchPlaceholder="Search methods..."
                options={editMethodOptions.map((m) => ({ value: m, label: m }))}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Expense Date *</label>
              <input required type="date" value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Notes</label>
            <input type="text" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" disabled={saving} className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer">
              {saving ? 'Saving...' : editing ? 'Update Expense' : 'Save Expense'}
            </button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteExpense()}
        title="Delete Expense Voucher"
        description={deleteTarget ? `${deleteTarget.expense_number} · ${deleteTarget.category}` : undefined}
        message={
          deleteTarget
            ? `Delete expense "${deleteTarget.title}" (${formatCurrency(deleteTarget.amount, currency)})? Expense totals and monthly summaries will update immediately. This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete Expense"
        tone="danger"
        loading={deleting}
      />

      <Dialog open={catModalOpen} onClose={() => setCatModalOpen(false)} title="Expense Categories" maxWidthClass="max-w-md">
        <div className="space-y-4">
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-[200px] overflow-y-auto text-[13px]">
            {categories.map((c) => (
              <div key={c.id} className="px-3 py-2">
                <div className="font-medium text-slate-900">{c.name}</div>
                {c.description && <div className="text-[11.5px] text-slate-500">{c.description}</div>}
              </div>
            ))}
          </div>
          <form onSubmit={handleAddCategory} className="space-y-2.5 pt-2 border-t border-slate-200">
            <input required type="text" placeholder="New category name" value={newCat.name} onChange={(e) => setNewCat({ ...newCat, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            <input type="text" placeholder="Description (optional)" value={newCat.description} onChange={(e) => setNewCat({ ...newCat, description: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            <div className="flex justify-end">
              <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Add Category</button>
            </div>
          </form>
        </div>
      </Dialog>
    </div>
  );
}

/* ==================== SUPPLIERS & PURCHASES VIEW ==================== */
export function SuppliersAndPurchasesView({
  mode,
  settings,
  onToast,
  onDataChanged,
}: {
  mode: 'suppliers' | 'purchases';
  settings: Partial<CompanySettings>;
  onToast: (m: string, t?: 'success' | 'error') => void;
  onDataChanged?: () => void;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);

  const [supModal, setSupModal] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [savingSup, setSavingSup] = useState(false);
  const [deleteSupTarget, setDeleteSupTarget] = useState<Supplier | null>(null);
  const [deletingSup, setDeletingSup] = useState(false);
  const [supForm, setSupForm] = useState({
    name: '', company_name: '', phone: '', category: 'Paper & Board',
    address: '', opening_balance: '0', notes: '', is_active: 1,
  });

  const [poModal, setPoModal] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null);
  const [savingPo, setSavingPo] = useState(false);
  const [deletePoTarget, setDeletePoTarget] = useState<Purchase | null>(null);
  const [deletingPo, setDeletingPo] = useState(false);
  const [poForm, setPoForm] = useState({
    supplier_id: '', item_description: '', quantity: '10', unit_cost: '1500',
    paid_amount: '0', payment_method: 'Bank Transfer',
    purchase_date: new Date().toISOString().slice(0, 10), status: 'Received' as Purchase['status'], notes: '',
  });

  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerData, setLedgerData] = useState<{
    supplier: Supplier;
    purchases: Purchase[];
    payments: SupplierPayment[];
    ledger: SupplierLedgerEntry[];
    summary: { opening_balance: number; total_purchased: number; total_paid: number; pending_payable: number };
  } | null>(null);
  const [payForm, setPayForm] = useState({
    amount: '', method: 'Bank Transfer', payment_date: new Date().toISOString().slice(0, 10), reference_no: '', notes: '',
  });

  async function loadAll() {
    const [sRes, pRes, mRes] = await Promise.all([
      apiFetch<{ suppliers: Supplier[] }>('/api/suppliers'),
      apiFetch<{ purchases: Purchase[] }>('/api/purchases'),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
    ]);
    setSuppliers(sRes.suppliers);
    setPurchases(pRes.purchases);
    setMethods(mRes.methods.filter((m) => m.is_active !== 0));
    if (sRes.suppliers.length > 0 && !poForm.supplier_id) {
      setPoForm((p) => ({ ...p, supplier_id: String(sRes.suppliers[0].id) }));
    }
  }

  useEffect(() => { void loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  function openAddSupplier() {
    setEditingSupplier(null);
    setSupForm({ name: '', company_name: '', phone: '', category: 'Paper & Board', address: '', opening_balance: '0', notes: '', is_active: 1 });
    setSupModal(true);
  }

  function openEditSupplier(s: Supplier) {
    setEditingSupplier(s);
    setSupForm({
      name: s.name,
      company_name: s.company_name || '',
      phone: s.phone || '',
      category: s.category || 'Paper & Board',
      address: s.address || '',
      opening_balance: String(s.opening_balance ?? 0),
      notes: s.notes || '',
      is_active: s.is_active !== undefined ? Number(s.is_active) : 1,
    });
    setSupModal(true);
  }

  function openAddPurchase() {
    setEditingPurchase(null);
    const defaultSup = suppliers.find((s) => s.is_active !== 0) || suppliers[0];
    setPoForm({
      supplier_id: defaultSup ? String(defaultSup.id) : '',
      item_description: '',
      quantity: '10',
      unit_cost: '1500',
      paid_amount: '0',
      payment_method: methods[0]?.name || 'Bank Transfer',
      purchase_date: new Date().toISOString().slice(0, 10),
      status: 'Received',
      notes: '',
    });
    setPoModal(true);
  }

  function openEditPurchase(pu: Purchase) {
    setEditingPurchase(pu);
    setPoForm({
      supplier_id: String(pu.supplier_id),
      item_description: pu.item_description,
      quantity: String(pu.quantity),
      unit_cost: String(pu.unit_cost),
      paid_amount: String(pu.paid_amount ?? 0),
      payment_method: methods[0]?.name || 'Bank Transfer',
      purchase_date: pu.purchase_date,
      status: pu.status,
      notes: pu.notes || '',
    });
    setPoModal(true);
  }

  async function openSupplierLedger(supplierId: number) {
    try {
      const res = await apiFetch<{
        supplier: Supplier;
        purchases: Purchase[];
        payments: SupplierPayment[];
        ledger: SupplierLedgerEntry[];
        summary: { opening_balance: number; total_purchased: number; total_paid: number; pending_payable: number };
      }>(`/api/suppliers/${supplierId}/ledger`);
      setLedgerData(res);
      setPayForm({ amount: '', method: methods[0]?.name || 'Bank Transfer', payment_date: new Date().toISOString().slice(0, 10), reference_no: '', notes: '' });
      setLedgerOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load supplier ledger', 'error');
    }
  }

  async function handleSaveSupplier(e: FormEvent) {
    e.preventDefault();
    if (savingSup) return;
    setSavingSup(true);
    try {
      const payload = {
        ...supForm,
        opening_balance: Number(supForm.opening_balance) || 0,
        is_active: Number(supForm.is_active),
      };
      if (editingSupplier) {
        await apiFetch(`/api/suppliers/${editingSupplier.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast('Supplier updated.', 'success');
      } else {
        await apiFetch('/api/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Supplier added.', 'success');
      }
      setSupModal(false);
      setEditingSupplier(null);
      setSupForm({ name: '', company_name: '', phone: '', category: 'Paper & Board', address: '', opening_balance: '0', notes: '', is_active: 1 });
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save supplier', 'error');
    } finally {
      setSavingSup(false);
    }
  }

  async function handleDeleteSupplier() {
    if (!deleteSupTarget || deletingSup) return;
    setDeletingSup(true);
    try {
      await apiFetch(`/api/suppliers/${deleteSupTarget.id}`, { method: 'DELETE' });
      onToast(`Supplier ${deleteSupTarget.supplier_code} deleted.`, 'success');
      setDeleteSupTarget(null);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete supplier', 'error');
    } finally {
      setDeletingSup(false);
    }
  }

  async function handleSavePurchase(e: FormEvent) {
    e.preventDefault();
    if (savingPo) return;
    setSavingPo(true);
    try {
      if (editingPurchase) {
        await apiFetch(`/api/purchases/${editingPurchase.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            supplier_id: Number(poForm.supplier_id),
            item_description: poForm.item_description,
            quantity: Number(poForm.quantity),
            unit_cost: Number(poForm.unit_cost),
            purchase_date: poForm.purchase_date,
            status: poForm.status,
            notes: poForm.notes,
          }),
        });
        onToast(`Purchase ${editingPurchase.purchase_number} updated.`, 'success');
      } else {
        await apiFetch('/api/purchases', {
          method: 'POST',
          body: JSON.stringify({
            ...poForm,
            supplier_id: Number(poForm.supplier_id),
            quantity: Number(poForm.quantity),
            unit_cost: Number(poForm.unit_cost),
            paid_amount: Number(poForm.paid_amount) || 0,
          }),
        });
        onToast('Purchase recorded and supplier ledger updated.', 'success');
      }
      setPoModal(false);
      setEditingPurchase(null);
      setPoForm((p) => ({ ...p, item_description: '', paid_amount: '0', notes: '' }));
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save purchase', 'error');
    } finally {
      setSavingPo(false);
    }
  }

  async function handleDeletePurchase() {
    if (!deletePoTarget || deletingPo) return;
    setDeletingPo(true);
    try {
      await apiFetch(`/api/purchases/${deletePoTarget.id}`, { method: 'DELETE' });
      onToast(`Purchase ${deletePoTarget.purchase_number} deleted.`, 'success');
      setDeletePoTarget(null);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete purchase', 'error');
    } finally {
      setDeletingPo(false);
    }
  }

  async function handleSupplierPayment(e: FormEvent) {
    e.preventDefault();
    if (!ledgerData) return;
    try {
      await apiFetch('/api/supplier-payments', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: ledgerData.supplier.id,
          amount: Number(payForm.amount),
          method: payForm.method,
          payment_date: payForm.payment_date,
          reference_no: payForm.reference_no,
          notes: payForm.notes,
        }),
      });
      onToast('Supplier payment recorded.', 'success');
      await loadAll();
      onDataChanged?.();
      await openSupplierLedger(ledgerData.supplier.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to post supplier payment', 'error');
    }
  }

  const methodNames = methods.length > 0 ? methods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque'];
  const editPoHasLinkedPayments = Boolean(
    editingPurchase && ((editingPurchase.linked_payments_count ?? 0) > 0 || (editingPurchase.paid_amount ?? 0) > 0)
  );
  const editPoTotal = (Number(poForm.quantity) || 0) * (Number(poForm.unit_cost) || 0);
  const editPoPaid = editingPurchase ? Number(editingPurchase.paid_amount ?? 0) : 0;
  const editPoRemaining = poForm.status === 'Cancelled' ? 0 : Math.max(0, editPoTotal - editPoPaid);

  const deleteSupHasLinks = Boolean(
    deleteSupTarget && ((deleteSupTarget.purchases_count ?? 0) > 0 || (deleteSupTarget.payments_count ?? 0) > 0)
  );
  const deletePoHasLinks = Boolean(
    deletePoTarget && ((deletePoTarget.linked_payments_count ?? 0) > 0 || (deletePoTarget.paid_amount ?? 0) > 0)
  );

  if (mode === 'suppliers') {
    return (
      <div className="space-y-5 max-w-[1440px] mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Suppliers</h2>
            <p className="text-[13.5px] text-slate-500 mt-0.5">Paper mills, ink suppliers, and finishing material vendors with live payable ledgers</p>
          </div>
          <button type="button" onClick={openAddSupplier} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
            <Plus className="w-4 h-4" /> Add Supplier
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Code</th>
                <th className="py-2.5 px-4">Supplier / Company</th>
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4">Phone</th>
                <th className="py-2.5 px-4 text-right">Purchased</th>
                <th className="py-2.5 px-4 text-right">Paid</th>
                <th className="py-2.5 px-4 text-right">Pending Payable</th>
                <th className="py-2.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {suppliers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 px-5 text-center text-slate-500">
                    No suppliers added yet. Click <strong>Add Supplier</strong> above before recording material purchases.
                  </td>
                </tr>
              ) : suppliers.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="py-3 px-5 font-mono text-[#1D4ED8] whitespace-nowrap">{s.supplier_code}</td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900 flex items-center gap-2">
                      <span>{s.company_name || s.name}</span>
                      {s.is_active === 0 && (
                        <span className="text-[11px] font-medium text-slate-500">(Inactive)</span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-slate-500">{s.name}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-600">{s.category}</td>
                  <td className="py-3 px-4 font-mono text-[12px]">{s.phone}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatCurrency(s.total_purchased ?? 0, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">{formatCurrency(s.total_paid ?? 0, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700">{formatCurrency(s.pending_payable ?? s.opening_balance, currency)}</td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void openSupplierLedger(s.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5" /> Ledger
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditSupplier(s)}
                        title="Edit supplier"
                        aria-label={`Edit supplier ${s.supplier_code}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteSupTarget(s)}
                        title="Delete supplier"
                        aria-label={`Delete supplier ${s.supplier_code}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <Dialog
          open={supModal}
          onClose={() => { setSupModal(false); setEditingSupplier(null); }}
          title={editingSupplier ? `Edit Supplier ${editingSupplier.supplier_code}` : 'Add Supplier'}
          maxWidthClass="max-w-lg"
        >
          <form onSubmit={handleSaveSupplier} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Contact Name *</label>
                <input required type="text" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Company Name</label>
                <input type="text" value={supForm.company_name} onChange={(e) => setSupForm({ ...supForm, company_name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Phone</label>
                <input type="text" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Category</label>
                <input type="text" value={supForm.category} onChange={(e) => setSupForm({ ...supForm, category: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Opening Balance ({currency})</label>
                <input type="number" step="0.01" value={supForm.opening_balance} onChange={(e) => setSupForm({ ...supForm, opening_balance: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Address</label>
                <input type="text" value={supForm.address} onChange={(e) => setSupForm({ ...supForm, address: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
              <input type="text" value={supForm.notes} onChange={(e) => setSupForm({ ...supForm, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            {editingSupplier && (
              <div className="flex items-center justify-between pt-1">
                <label className="inline-flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={supForm.is_active === 1}
                    onChange={(e) => setSupForm({ ...supForm, is_active: e.target.checked ? 1 : 0 })}
                    className="rounded border-slate-300"
                  />
                  <span>Active supplier</span>
                </label>
                <span className="text-[11.5px] text-slate-500">Existing purchases &amp; payments remain linked.</span>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => { setSupModal(false); setEditingSupplier(null); }} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={savingSup} className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer">
                {savingSup ? 'Saving...' : editingSupplier ? 'Update Supplier' : 'Save Supplier'}
              </button>
            </div>
          </form>
        </Dialog>

        <ConfirmDialog
          open={Boolean(deleteSupTarget)}
          onClose={() => setDeleteSupTarget(null)}
          onConfirm={() => {
            if (deleteSupHasLinks) {
              setDeleteSupTarget(null);
              return;
            }
            void handleDeleteSupplier();
          }}
          title={deleteSupHasLinks ? 'Cannot Delete Supplier' : 'Delete Supplier'}
          description={deleteSupTarget ? `${deleteSupTarget.supplier_code} · ${deleteSupTarget.company_name || deleteSupTarget.name}` : undefined}
          message={
            deleteSupTarget
              ? deleteSupHasLinks
                ? `This supplier has ${deleteSupTarget.purchases_count ?? 0} purchase order(s) and ${deleteSupTarget.payments_count ?? 0} supplier payment(s). To protect financial history and ledger integrity, suppliers with linked transactions cannot be deleted. Use Edit to mark this supplier Inactive instead.`
                : `Delete supplier "${deleteSupTarget.company_name || deleteSupTarget.name}"? This supplier has no linked purchases or payments. This action cannot be undone.`
              : ''
          }
          confirmLabel={deleteSupHasLinks ? 'Got It' : 'Delete Supplier'}
          tone={deleteSupHasLinks ? 'warning' : 'danger'}
          loading={deletingSup}
        />

        <Dialog
          open={ledgerOpen && Boolean(ledgerData)}
          onClose={() => setLedgerOpen(false)}
          title={ledgerData ? `${ledgerData.supplier.company_name || ledgerData.supplier.name} — Supplier Ledger` : 'Supplier Ledger'}
          maxWidthClass="max-w-4xl"
        >
          {ledgerData && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-5 text-[13px]">
                  <div>Purchased: <span className="font-mono font-semibold">{formatCurrency(ledgerData.summary.total_purchased, currency)}</span></div>
                  <div>Paid: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(ledgerData.summary.total_paid, currency)}</span></div>
                  <div>Payable: <span className="font-mono font-bold text-amber-700">{formatCurrency(ledgerData.summary.pending_payable, currency)}</span></div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => printDocument({ kind: 'supplier-ledger', supplier: ledgerData.supplier, ledger: ledgerData.ledger, pendingPayable: ledgerData.summary.pending_payable, settings })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-medium rounded-lg cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() => exportSupplierLedgerPDF(ledgerData.supplier, ledgerData.ledger, ledgerData.summary.pending_payable, settings)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0B1F3A] text-white text-[12.5px] font-semibold rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Export PDF
                  </button>
                </div>
              </div>

              <form onSubmit={handleSupplierPayment} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Pay Amount *</label>
                  <input required type="number" min={1} step="0.01" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Method</label>
                  <SearchableSelect
                    compact
                    value={payForm.method}
                    onChange={(val) => setPayForm({ ...payForm, method: val })}
                    ariaLabel="Supplier payment method"
                    placeholder="Select method"
                    searchPlaceholder="Search methods..."
                    options={methodNames.map((m) => ({ value: m, label: m }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Date</label>
                  <input type="date" value={payForm.payment_date} onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Ref #</label>
                  <input type="text" value={payForm.reference_no} onChange={(e) => setPayForm({ ...payForm, reference_no: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-slate-300 rounded-lg" />
                </div>
                <button type="submit" className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-[12.5px] font-semibold rounded-lg cursor-pointer">
                  Record Payment
                </button>
              </form>

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Ref #</th>
                      <th className="py-2 px-3">Type</th>
                      <th className="py-2 px-3">Description</th>
                      <th className="py-2 px-3 text-right">Purchase (Dr)</th>
                      <th className="py-2 px-3 text-right">Paid (Cr)</th>
                      <th className="py-2 px-3 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ledgerData.ledger.map((row) => (
                      <tr key={row.id}>
                        <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(row.date, dateFormat)}</td>
                        <td className="py-2 px-3 font-mono text-[#1D4ED8]">{row.ref_number}</td>
                        <td className="py-2 px-3">{row.entry_type}</td>
                        <td className="py-2 px-3">{row.description}</td>
                        <td className="py-2 px-3 text-right font-mono">{row.debit > 0 ? formatCurrency(row.debit, currency) : '—'}</td>
                        <td className="py-2 px-3 text-right font-mono text-emerald-700">{row.credit > 0 ? formatCurrency(row.credit, currency) : '—'}</td>
                        <td className="py-2 px-3 text-right font-mono font-semibold">{formatCurrency(row.balance, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Dialog>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Purchases</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">Raw paper stock, ink, plates &amp; finishing material purchase orders</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => printDocument({ kind: 'purchases', purchases, settings })}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
          >
            <Printer className="w-4 h-4" /> Print
          </button>
          <button
            type="button"
            onClick={() => exportPurchasesReportPDF(purchases, settings, 'download')}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
          >
            <Download className="w-4 h-4" /> PDF Report
          </button>
          <button type="button" onClick={openAddPurchase} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
            <Plus className="w-4 h-4" /> Record Purchase
          </button>
        </div>
      </div>
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-5">PO #</th>
              <th className="py-2.5 px-4">Supplier</th>
              <th className="py-2.5 px-4">Material</th>
              <th className="py-2.5 px-4 text-right">Qty × Rate</th>
              <th className="py-2.5 px-4 text-right">Total</th>
              <th className="py-2.5 px-4 text-right">Paid / Remaining</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4">Status</th>
              <th className="py-2.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {purchases.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 px-5 text-center text-slate-500">
                  No material purchases recorded yet. Click <strong>Record Purchase</strong> above to log paper, ink, or plate stock.
                </td>
              </tr>
            ) : purchases.map((pu) => (
              <tr key={pu.id} className="hover:bg-slate-50">
                <td className="py-3 px-5 font-mono text-[#1D4ED8] whitespace-nowrap">{pu.purchase_number}</td>
                <td className="py-3 px-4 font-medium text-slate-900">{pu.supplier_name}</td>
                <td className="py-3 px-4 text-slate-700">{pu.item_description}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">{pu.quantity} × {formatCurrency(pu.unit_cost, currency)}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatCurrency(pu.total_amount, currency)}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums text-[12px]">
                  <div className="text-emerald-700">{formatCurrency(pu.paid_amount ?? 0, currency)}</div>
                  <div className="text-amber-700">Bal: {formatCurrency(pu.remaining_amount ?? Math.max(0, pu.total_amount - (pu.paid_amount ?? 0)), currency)}</div>
                </td>
                <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(pu.purchase_date, dateFormat)}</td>
                <td className="py-3 px-4"><StatusText status={pu.status} /></td>
                <td className="py-3 px-5 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditPurchase(pu)}
                      title="Edit purchase order"
                      aria-label={`Edit purchase ${pu.purchase_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletePoTarget(pu)}
                      title="Delete purchase order"
                      aria-label={`Delete purchase ${pu.purchase_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog
        open={poModal}
        onClose={() => { setPoModal(false); setEditingPurchase(null); }}
        title={editingPurchase ? `Edit Purchase ${editingPurchase.purchase_number}` : 'Record Material Purchase'}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSavePurchase} className="space-y-3.5">
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Supplier *</label>
            <SearchableSelect
              required
              disabled={editPoHasLinkedPayments}
              value={poForm.supplier_id}
              onChange={(val) => setPoForm({ ...poForm, supplier_id: val })}
              ariaLabel="Supplier"
              placeholder={suppliers.length === 0 ? 'No suppliers yet' : 'Select supplier'}
              searchPlaceholder="Search supplier name, code, phone..."
              emptyMessage="No suppliers found"
              options={suppliers.map((s) => ({
                value: String(s.id),
                label: `${s.supplier_code} — ${s.company_name || s.name}`,
                sublabel: [s.name && s.company_name ? s.name : '', s.phone].filter(Boolean).join(' · ') || undefined,
                keywords: `${s.supplier_code} ${s.company_name || ''} ${s.name || ''} ${s.phone || ''}`,
              }))}
            />
            {suppliers.length === 0 && (
              <p className="text-[11.5px] text-amber-700 mt-1">Add a supplier first in the <strong>Suppliers</strong> tab.</p>
            )}
            {editPoHasLinkedPayments && (
              <p className="text-[11.5px] text-slate-500 mt-1">Supplier is locked because payment record(s) are linked to this purchase order.</p>
            )}
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Material Description *</label>
            <input required type="text" value={poForm.item_description} onChange={(e) => setPoForm({ ...poForm, item_description: e.target.value })} placeholder="e.g. 150 GSM Art Paper Reams (23×36)" className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Quantity *</label>
              <input required type="number" min={0.01} step="any" value={poForm.quantity} onChange={(e) => setPoForm({ ...poForm, quantity: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Unit Rate ({currency})</label>
              <input required type="number" min={0} step="0.01" value={poForm.unit_cost} onChange={(e) => setPoForm({ ...poForm, unit_cost: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            {editingPurchase ? (
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Already Paid</label>
                <div className="w-full px-3 py-2 text-[13px] font-mono bg-slate-100 border border-slate-200 rounded-lg text-emerald-700 font-semibold">
                  {formatCurrency(editPoPaid, currency)}
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Initial Paid</label>
                <input type="number" min={0} step="0.01" value={poForm.paid_amount} onChange={(e) => setPoForm({ ...poForm, paid_amount: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
            )}
            {!editingPurchase && (
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Method</label>
                <SearchableSelect
                  value={poForm.payment_method}
                  onChange={(val) => setPoForm({ ...poForm, payment_method: val })}
                  ariaLabel="Purchase payment method"
                  placeholder="Select method"
                  searchPlaceholder="Search methods..."
                  options={methodNames.map((m) => ({ value: m, label: m }))}
                />
              </div>
            )}
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date *</label>
              <input required type="date" value={poForm.purchase_date} onChange={(e) => setPoForm({ ...poForm, purchase_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div className={editingPurchase ? 'sm:col-span-2' : ''}>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
              <SearchableSelect
                value={poForm.status}
                onChange={(val) => setPoForm({ ...poForm, status: val as Purchase['status'] })}
                ariaLabel="Purchase status"
                placeholder="Select status"
                searchPlaceholder="Search status..."
                options={[
                  { value: 'Received', label: 'Received' },
                  { value: 'Ordered', label: 'Ordered' },
                  { value: 'Pending', label: 'Pending' },
                  ...(editingPurchase && !editPoHasLinkedPayments
                    ? [{ value: 'Cancelled', label: 'Cancelled' }]
                    : []),
                ]}
              />
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
            <input type="text" value={poForm.notes} onChange={(e) => setPoForm({ ...poForm, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          {editingPurchase && (
            <p className="text-[11.5px] text-slate-500">
              Supplier payments are managed separately from the supplier ledger to prevent duplicate transactions. Remaining balance updates automatically on save.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
            <div className="text-[13px] space-x-3">
              <span>Total: <strong className="font-mono text-[#1D4ED8]">{formatCurrency(editPoTotal, currency)}</strong></span>
              {editingPurchase && (
                <span>Bal: <strong className="font-mono text-amber-700">{formatCurrency(editPoRemaining, currency)}</strong></span>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => { setPoModal(false); setEditingPurchase(null); }} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={savingPo} className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer">
                {savingPo ? 'Saving...' : editingPurchase ? 'Update Purchase' : 'Save Purchase'}
              </button>
            </div>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deletePoTarget)}
        onClose={() => setDeletePoTarget(null)}
        onConfirm={() => {
          if (deletePoHasLinks) {
            setDeletePoTarget(null);
            return;
          }
          void handleDeletePurchase();
        }}
        title={deletePoHasLinks ? 'Cannot Delete Purchase' : 'Delete Purchase Order'}
        description={deletePoTarget ? `${deletePoTarget.purchase_number} · ${deletePoTarget.supplier_name || ''}` : undefined}
        message={
          deletePoTarget
            ? deletePoHasLinks
              ? `Purchase ${deletePoTarget.purchase_number} has ${deletePoTarget.linked_payments_count ?? 0} linked supplier payment(s) totaling ${formatCurrency(deletePoTarget.paid_amount ?? 0, currency)}. Linked payment history must be preserved to keep supplier balances accurate.`
              : `Delete purchase order "${deletePoTarget.item_description}" (${formatCurrency(deletePoTarget.total_amount, currency)})? The supplier's pending balance will recalculate immediately. This action cannot be undone.`
            : ''
        }
        confirmLabel={deletePoHasLinks ? 'Got It' : 'Delete Purchase'}
        tone={deletePoHasLinks ? 'warning' : 'danger'}
        loading={deletingPo}
      />
    </div>
  );
}

/* ==================== EMPLOYEES & SALARIES VIEW ==================== */
export function EmployeesView({
  mode,
  settings,
  onToast,
  openAddTrigger = 0,
  canViewSalaries = true,
}: {
  mode: 'employees' | 'salaries';
  settings: Partial<CompanySettings>;
  onToast: (m: string, t?: 'success' | 'error') => void;
  openAddTrigger?: number;
  canViewSalaries?: boolean;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [salaries, setSalaries] = useState<SalaryPayment[]>([]);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);
  const [search, setSearch] = useState('');

  const [empOpen, setEmpOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<Employee | null>(null);
  const [form, setForm] = useState({
    full_name: '', designation: '', department: 'Production', phone: '', address: '',
    monthly_salary: '50000', salary_type: 'Monthly' as 'Monthly' | 'Daily' | 'Contract',
    emergency_contact: '', notes: '', joining_date: new Date().toISOString().slice(0, 10), is_active: 1,
  });

  const [histOpen, setHistOpen] = useState(false);
  const [histData, setHistData] = useState<{ employee: Employee; salaries: SalaryPayment[] } | null>(null);

  const currentMonthLabel = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const [salOpen, setSalOpen] = useState(false);
  const [salForm, setSalForm] = useState({
    employee_id: '', month_label: currentMonthLabel, base_salary: '50000',
    advance_amount: '0', deductions: '0', bonus: '0', amount: '50000',
    payment_date: new Date().toISOString().slice(0, 10), payment_method: 'Bank Transfer', notes: '',
  });

  async function load() {
    const [eRes, mRes] = await Promise.all([
      apiFetch<{ employees: Employee[] }>('/api/employees'),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
    ]);
    setEmployees(eRes.employees);
    setMethods(mRes.methods.filter((m) => m.is_active !== 0));
    if (eRes.employees.length > 0 && !salForm.employee_id) {
      setSalForm((p) => ({
        ...p,
        employee_id: String(eRes.employees[0].id),
        base_salary: String(eRes.employees[0].monthly_salary),
        amount: String(eRes.employees[0].monthly_salary),
      }));
    }
    if (canViewSalaries) {
      const sRes = await apiFetch<{ salaries: SalaryPayment[] }>('/api/salaries');
      setSalaries(sRes.salaries);
    }
  }

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [canViewSalaries]);
  useEffect(() => { if (openAddTrigger > 0 && mode === 'employees') openAddEmp(); }, [openAddTrigger, mode]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(
      (e) =>
        e.full_name.toLowerCase().includes(q) ||
        e.employee_code.toLowerCase().includes(q) ||
        e.designation.toLowerCase().includes(q) ||
        e.department.toLowerCase().includes(q) ||
        (e.phone || '').toLowerCase().includes(q)
    );
  }, [employees, search]);

  function openAddEmp() {
    setEditingEmp(null);
    setForm({
      full_name: '', designation: '', department: 'Production', phone: '', address: '',
      monthly_salary: '50000', salary_type: 'Monthly', emergency_contact: '', notes: '',
      joining_date: new Date().toISOString().slice(0, 10), is_active: 1,
    });
    setEmpOpen(true);
  }

  function openEditEmp(emp: Employee) {
    setEditingEmp(emp);
    setForm({
      full_name: emp.full_name,
      designation: emp.designation,
      department: emp.department,
      phone: emp.phone || '',
      address: emp.address || '',
      monthly_salary: String(emp.monthly_salary),
      salary_type: emp.salary_type || 'Monthly',
      emergency_contact: emp.emergency_contact || '',
      notes: emp.notes || '',
      joining_date: emp.joining_date,
      is_active: emp.is_active,
    });
    setEmpOpen(true);
  }

  async function handleSaveEmp(e: FormEvent) {
    e.preventDefault();
    try {
      const payload = { ...form, monthly_salary: Number(form.monthly_salary) };
      if (editingEmp) {
        await apiFetch(`/api/employees/${editingEmp.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Employee updated.', 'success');
      } else {
        await apiFetch('/api/employees', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Employee added.', 'success');
      }
      setEmpOpen(false);
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save employee', 'error');
    }
  }

  async function openHistory(emp: Employee) {
    if (!canViewSalaries) {
      onToast('Salary history requires payroll permission.', 'error');
      return;
    }
    try {
      const res = await apiFetch<{ employee: Employee; salaries: SalaryPayment[] }>(`/api/employees/${emp.id}/history`);
      setHistData(res);
      setHistOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load salary history', 'error');
    }
  }

  const salaryCalc = calculateSalaryTotals({
    baseSalary: Number(salForm.base_salary) || 0,
    bonus: Number(salForm.bonus) || 0,
    advanceAmount: Number(salForm.advance_amount) || 0,
    deductions: Number(salForm.deductions) || 0,
    paidAmount: Number(salForm.amount) || 0,
  });

  async function handleSaveSalary(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/salaries', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: Number(salForm.employee_id),
          month_label: salForm.month_label.trim(),
          base_salary: Number(salForm.base_salary) || 0,
          advance_amount: Number(salForm.advance_amount) || 0,
          deductions: Number(salForm.deductions) || 0,
          bonus: Number(salForm.bonus) || 0,
          amount: Number(salForm.amount) || 0,
          payment_date: salForm.payment_date,
          payment_method: salForm.payment_method,
          notes: salForm.notes.trim(),
        }),
      });
      setSalOpen(false);
      onToast('Salary payment recorded.', 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to record salary', 'error');
    }
  }

  const methodNames = methods.length > 0 ? methods.map((m) => m.name) : ['Bank Transfer', 'Cash', 'JazzCash', 'Easypaisa', 'Cheque'];

  if (mode === 'salaries') {
    if (!canViewSalaries) {
      return (
        <div className="max-w-[1440px] mx-auto bg-white border border-slate-200 rounded-xl p-10 text-center">
          <Wallet className="w-8 h-8 text-slate-400 mx-auto mb-2" />
          <h2 className="text-[18px] font-semibold text-slate-900">Restricted Payroll Access</h2>
          <p className="text-[13.5px] text-slate-500 mt-1">Only authorized Administrators and Accountants can access Salary Management.</p>
        </div>
      );
    }
    return (
      <div className="space-y-5 max-w-[1440px] mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Salary Management</h2>
            <p className="text-[13.5px] text-slate-500 mt-0.5">Payroll disbursements with advance, deductions, bonus &amp; duplicate month protection</p>
          </div>
          <button type="button" onClick={() => setSalOpen(true)} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
            <Plus className="w-4 h-4" /> Record Salary
          </button>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Employee</th>
                <th className="py-2.5 px-4">Month</th>
                <th className="py-2.5 px-4 text-right">Base</th>
                <th className="py-2.5 px-4 text-right">Bonus</th>
                <th className="py-2.5 px-4 text-right">Adv / Ded</th>
                <th className="py-2.5 px-4 text-right">Paid</th>
                <th className="py-2.5 px-4 text-right">Remaining</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-5 text-right">Slip</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {salaries.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 px-5 text-center text-slate-500">
                    No salary payments recorded yet. Click <strong>Record Salary</strong> above to disburse monthly payroll.
                  </td>
                </tr>
              ) : salaries.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="py-3 px-5">
                    <div className="font-medium text-slate-900">{s.employee_name}</div>
                    <div className="text-[11.5px] text-slate-500">{s.designation}</div>
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">{s.month_label}</td>
                  <td className="py-3 px-4 text-right font-mono">{formatCurrency(s.base_salary || s.amount, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono text-emerald-700">{formatCurrency(s.bonus || 0, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono text-rose-700">{formatCurrency((s.advance_amount || 0) + (s.deductions || 0), currency)}</td>
                  <td className="py-3 px-4 text-right font-mono font-semibold">{formatCurrency(s.amount, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono text-amber-700">{formatCurrency(s.remaining_salary || 0, currency)}</td>
                  <td className="py-3 px-4"><StatusText status={s.status} /></td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => printDocument({ kind: 'salary-slip', salary: s, settings })}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" /> Print
                      </button>
                      <button
                        type="button"
                        onClick={() => exportSalarySlipPDF(s, settings)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" /> PDF
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <Dialog open={salOpen} onClose={() => setSalOpen(false)} title="Disburse Monthly Salary" maxWidthClass="max-w-lg">
          <form onSubmit={handleSaveSalary} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Employee *</label>
                <SearchableSelect
                  required
                  value={salForm.employee_id}
                  onChange={(id) => {
                    const emp = employees.find((x) => String(x.id) === id);
                    setSalForm({ ...salForm, employee_id: id, base_salary: String(emp?.monthly_salary || 0), amount: String(emp?.monthly_salary || 0) });
                  }}
                  ariaLabel="Employee"
                  placeholder={employees.length === 0 ? 'No employees yet' : 'Select employee'}
                  searchPlaceholder="Search employee name, code, phone..."
                  emptyMessage="No employees found"
                  options={employees.map((e) => ({
                    value: String(e.id),
                    label: `${e.employee_code} — ${e.full_name}`,
                    sublabel: [e.designation, e.phone].filter(Boolean).join(' · ') || undefined,
                    keywords: `${e.employee_code} ${e.full_name} ${e.designation || ''} ${e.phone || ''}`,
                  }))}
                />
                {employees.length === 0 && (
                  <p className="text-[11.5px] text-amber-700 mt-1">Add an employee first in the <strong>Employees</strong> tab.</p>
                )}
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Salary Month *</label>
                <input required type="text" value={salForm.month_label} onChange={(e) => setSalForm({ ...salForm, month_label: e.target.value })} placeholder="e.g. December 2026" className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Monthly Base Salary</label>
                <input required type="number" min={0} value={salForm.base_salary} onChange={(e) => setSalForm({ ...salForm, base_salary: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Bonus</label>
                <input type="number" min={0} value={salForm.bonus} onChange={(e) => setSalForm({ ...salForm, bonus: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Advance Adjusted</label>
                <input type="number" min={0} value={salForm.advance_amount} onChange={(e) => setSalForm({ ...salForm, advance_amount: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Deductions</label>
                <input type="number" min={0} value={salForm.deductions} onChange={(e) => setSalForm({ ...salForm, deductions: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Amount Paid Now *</label>
                <input required type="number" min={0} value={salForm.amount} onChange={(e) => setSalForm({ ...salForm, amount: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                <p className="text-[11px] text-slate-500 mt-1">Net Payable = Base + Bonus − Advance − Deductions.</p>
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Method</label>
                <SearchableSelect
                  value={salForm.payment_method}
                  onChange={(val) => setSalForm({ ...salForm, payment_method: val })}
                  ariaLabel="Salary payment method"
                  placeholder="Select method"
                  searchPlaceholder="Search methods..."
                  options={methodNames.map((m) => ({ value: m, label: m }))}
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Date</label>
                <input type="date" value={salForm.payment_date} onChange={(e) => setSalForm({ ...salForm, payment_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
                <input type="text" value={salForm.notes} onChange={(e) => setSalForm({ ...salForm, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex justify-between text-[13px]">
              <span>Net Payable: <strong className="font-mono text-[#1D4ED8]">{formatCurrency(salaryCalc.netPayable, currency)}</strong></span>
              <span>Remaining: <strong className="font-mono text-amber-700">{formatCurrency(salaryCalc.remainingSalary, currency)}</strong></span>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setSalOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Record Salary</button>
            </div>
          </form>
        </Dialog>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Employees</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">{employees.length} press operators, designers &amp; office staff</p>
        </div>
        <button type="button" onClick={openAddEmp} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
          <Plus className="w-4 h-4" /> Add Employee
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3.5">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search employees by ID, name, designation, department, or phone..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-5">Code</th>
              <th className="py-2.5 px-4">Full Name</th>
              <th className="py-2.5 px-4">Designation</th>
              <th className="py-2.5 px-4">Department</th>
              <th className="py-2.5 px-4">Phone</th>
              <th className="py-2.5 px-4 text-right">Salary ({currency})</th>
              <th className="py-2.5 px-4">Status</th>
              <th className="py-2.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {filteredEmployees.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 px-5 text-center text-slate-500">
                  No employees found. Click <strong>Add Employee</strong> above to add your press staff.
                </td>
              </tr>
            ) : filteredEmployees.map((emp) => (
              <tr key={emp.id} className="hover:bg-slate-50">
                <td className="py-3 px-5 font-mono text-[#1D4ED8] whitespace-nowrap">{emp.employee_code}</td>
                <td className="py-3 px-4 font-medium text-slate-900">{emp.full_name}</td>
                <td className="py-3 px-4 text-slate-700">{emp.designation}</td>
                <td className="py-3 px-4 text-slate-600">{emp.department}</td>
                <td className="py-3 px-4 font-mono text-[12px]">{emp.phone || '—'}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatCurrency(emp.monthly_salary, currency)}</td>
                <td className="py-3 px-4"><StatusText status={emp.is_active === 1 ? 'Active' : 'Inactive'} /></td>
                <td className="py-3 px-5 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    {canViewSalaries && (
                      <button type="button" onClick={() => void openHistory(emp)} title="Salary History" aria-label={`Salary history for ${emp.full_name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer">
                        <History className="w-4 h-4" />
                      </button>
                    )}
                    <button type="button" onClick={() => openEditEmp(emp)} title="Edit Employee" aria-label={`Edit employee ${emp.full_name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer">
                      <Edit3 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={empOpen} onClose={() => setEmpOpen(false)} title={editingEmp ? `Edit ${editingEmp.full_name}` : 'Add Employee'} maxWidthClass="max-w-xl">
        <form onSubmit={handleSaveEmp} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Full Name *</label>
              <input required type="text" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Designation *</label>
              <input required type="text" value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Department</label>
              <input type="text" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Phone</label>
              <input type="text" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Emergency Contact</label>
              <input type="text" value={form.emergency_contact} onChange={(e) => setForm({ ...form, emergency_contact: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Salary ({currency}) *</label>
              <input required type="number" min={0} value={form.monthly_salary} onChange={(e) => setForm({ ...form, monthly_salary: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Salary Type</label>
              <SearchableSelect
                value={form.salary_type}
                onChange={(val) => setForm({ ...form, salary_type: val as 'Monthly' | 'Daily' | 'Contract' })}
                ariaLabel="Salary type"
                placeholder="Select salary type"
                searchPlaceholder="Search salary type..."
                options={[
                  { value: 'Monthly', label: 'Monthly' },
                  { value: 'Daily', label: 'Daily' },
                  { value: 'Contract', label: 'Contract' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Joining Date</label>
              <input type="date" value={form.joining_date} onChange={(e) => setForm({ ...form, joining_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
              <SearchableSelect
                value={String(form.is_active)}
                onChange={(val) => setForm({ ...form, is_active: Number(val) })}
                ariaLabel="Employee status"
                placeholder="Select status"
                searchPlaceholder="Search status..."
                options={[
                  { value: '1', label: 'Active' },
                  { value: '0', label: 'Inactive' },
                ]}
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Address</label>
              <input type="text" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div className="col-span-2">
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
              <input type="text" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setEmpOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Save Employee</button>
          </div>
        </form>
      </Dialog>

      <Dialog open={histOpen && Boolean(histData)} onClose={() => setHistOpen(false)} title={histData ? `${histData.employee.full_name} — Profile & Payroll History` : 'History'} maxWidthClass="max-w-2xl">
        {histData && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-[12.5px] p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div><span className="text-slate-500 block">Designation</span><strong>{histData.employee.designation}</strong></div>
              <div><span className="text-slate-500 block">Joined</span><strong className="font-mono">{formatDisplayDate(histData.employee.joining_date, dateFormat)}</strong></div>
              <div><span className="text-slate-500 block">Base Salary</span><strong className="font-mono">{formatCurrency(histData.employee.monthly_salary, currency)}</strong></div>
            </div>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-[13px]">
              {histData.salaries.length === 0 ? (
                <div className="py-6 text-center text-slate-500">No salary payments recorded yet.</div>
              ) : (
                histData.salaries.map((s) => (
                  <div key={s.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-900">{s.month_label}</div>
                      <div className="text-[11.5px] text-slate-500">{formatDisplayDate(s.payment_date, dateFormat)} · {s.payment_method}</div>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusText status={s.status} />
                      <span className="font-mono font-semibold">{formatCurrency(s.amount, currency)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => exportEmployeeProfilePDF(histData.employee, histData.salaries, settings, canViewSalaries, 'download')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Employee Profile PDF
              </button>
              {canViewSalaries && (
                <button
                  type="button"
                  onClick={() => exportSalaryHistoryPDF(histData.employee, histData.salaries, settings, 'download')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Salary History PDF
                </button>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

/* ==================== REPORTS VIEW ==================== */
export function ReportsView({ dashboard, settings }: { dashboard: DashboardData | null; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Reports &amp; Exports</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">Executive financial summaries generated from live SQLite records (Part 3 expands advanced analytics)</p>
        </div>
        {dashboard && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => printDocument({ kind: 'business-summary', dashboard, settings })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap w-fit"
            >
              <Printer className="w-4 h-4" /> Print Summary
            </button>
            <button
              type="button"
              onClick={() => exportBusinessSummaryPDF(dashboard, settings)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit"
            >
              <Download className="w-4 h-4" /> Export Executive PDF
            </button>
          </div>
        )}
      </div>

      {dashboard && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Month</th>
                <th className="py-2.5 px-4 text-right">Invoiced Sales</th>
                <th className="py-2.5 px-4 text-right">Payments Received</th>
                <th className="py-2.5 px-4 text-right">Expenses</th>
                <th className="py-2.5 px-5 text-right">Net Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {dashboard.monthly_overview.map((m) => (
                <tr key={m.month} className="hover:bg-slate-50">
                  <td className="py-3 px-5 font-medium text-slate-900">{m.month}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatCurrency(m.sales, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">{formatCurrency(m.payments, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-700">{formatCurrency(m.expenses, currency)}</td>
                  <td className={`py-3 px-5 text-right font-mono tabular-nums font-semibold ${m.profit >= 0 ? 'text-slate-900' : 'text-rose-700'}`}>
                    {formatCurrency(m.profit, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
