import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, ClipboardList, Edit3, Plus, Power, Search, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import type { CompanySettings, JobOrder, MasterDataRecord } from '../types/erp';

interface ModuleProps {
  settings: Partial<CompanySettings>;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  onOpenOrder?: (orderId: number) => void;
}

/* ==================== MACHINE MANAGEMENT VIEW ==================== */
export function MachinesView({ settings, onToast, onOpenOrder }: ModuleProps) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [tab, setTab] = useState<'machines' | 'categories'>('machines');
  const [machines, setMachines] = useState<MasterDataRecord[]>([]);
  const [categories, setCategories] = useState<MasterDataRecord[]>([]);
  const [search, setSearch] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MasterDataRecord | null>(null);
  const [form, setForm] = useState({
    code: '', name: '', category_id: '', model: '', capacity: '', status: 'Operational',
    assigned_operator: '', notes: '', is_active: 1,
  });

  const [catOpen, setCatOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<MasterDataRecord | null>(null);
  const [catForm, setCatForm] = useState({ name: '', description: '' });
  const [deleteCatTarget, setDeleteCatTarget] = useState<MasterDataRecord | null>(null);
  const [deletingCat, setDeletingCat] = useState(false);

  const [workloadOpen, setWorkloadOpen] = useState(false);
  const [workloadMachine, setWorkloadMachine] = useState<MasterDataRecord | null>(null);
  const [workloadOrders, setWorkloadOrders] = useState<JobOrder[]>([]);

  async function load() {
    const [mRes, cRes] = await Promise.all([
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/machines'),
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/machine_categories'),
    ]);
    setMachines(mRes.items);
    setCategories(cRes.items);
  }

  useEffect(() => { void load(); }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return machines;
    return machines.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.code || '').toLowerCase().includes(q) ||
        (m.category_name || '').toLowerCase().includes(q) ||
        (m.assigned_operator || '').toLowerCase().includes(q)
    );
  }, [machines, search]);

  function openAdd() {
    setEditing(null);
    setForm({
      code: '', name: '', category_id: categories[0] ? String(categories[0].id) : '',
      model: '', capacity: '', status: 'Operational', assigned_operator: '', notes: '', is_active: 1,
    });
    setFormOpen(true);
  }

  function openEdit(m: MasterDataRecord) {
    setEditing(m);
    setForm({
      code: m.code || '',
      name: m.name,
      category_id: m.category_id ? String(m.category_id) : '',
      model: m.model || '',
      capacity: m.capacity || '',
      status: m.status || 'Operational',
      assigned_operator: m.assigned_operator || '',
      notes: m.notes || '',
      is_active: m.is_active ?? 1,
    });
    setFormOpen(true);
  }

  async function handleSaveMachine(e: FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        ...form,
        category_id: form.category_id ? Number(form.category_id) : null,
      };
      if (editing) {
        await apiFetch(`/api/master-data/machines/${editing.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Machine updated.', 'success');
      } else {
        await apiFetch('/api/master-data/machines', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Machine added.', 'success');
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save machine', 'error');
    }
  }

  async function toggleActive(m: MasterDataRecord) {
    try {
      await apiFetch(`/api/master-data/machines/${m.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: m.name,
          code: m.code,
          category_id: m.category_id || null,
          model: m.model,
          capacity: m.capacity,
          status: m.is_active === 1 ? 'Offline' : 'Operational',
          assigned_operator: m.assigned_operator,
          notes: m.notes,
          is_active: m.is_active === 1 ? 0 : 1,
        }),
      });
      await load();
      onToast(`Machine ${m.is_active === 1 ? 'deactivated' : 'activated'}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update machine status', 'error');
    }
  }

  async function handleDelete(m: MasterDataRecord) {
    try {
      await apiFetch(`/api/master-data/machines/${m.id}`, { method: 'DELETE' });
      onToast('Machine removed.', 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Cannot delete machine with linked orders.', 'error');
    }
  }

  async function openWorkload(m: MasterDataRecord) {
    try {
      const res = await apiFetch<{ orders: JobOrder[] }>(`/api/machines/${m.id}/orders`);
      setWorkloadMachine(m);
      setWorkloadOrders(res.orders);
      setWorkloadOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load machine workload', 'error');
    }
  }

  function openAddCategory() {
    setEditingCat(null);
    setCatForm({ name: '', description: '' });
    setCatOpen(true);
  }

  function openEditCategory(c: MasterDataRecord) {
    setEditingCat(c);
    setCatForm({ name: c.name, description: c.description || '' });
    setCatOpen(true);
  }

  async function handleSaveCategory(e: FormEvent) {
    e.preventDefault();
    try {
      if (editingCat) {
        await apiFetch(`/api/master-data/machine_categories/${editingCat.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: catForm.name,
            description: catForm.description,
            is_active: editingCat.is_active ?? 1,
          }),
        });
        onToast('Machine category updated.', 'success');
      } else {
        await apiFetch('/api/master-data/machine_categories', { method: 'POST', body: JSON.stringify(catForm) });
        onToast('Machine category added.', 'success');
      }
      setCatOpen(false);
      setEditingCat(null);
      setCatForm({ name: '', description: '' });
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : editingCat ? 'Failed to update category' : 'Failed to add category', 'error');
    }
  }

  const deleteCatLinkedCount = deleteCatTarget
    ? machines.filter((m) => m.category_id === deleteCatTarget.id).length
    : 0;

  async function handleConfirmDeleteCategory() {
    if (!deleteCatTarget) return;
    setDeletingCat(true);
    try {
      await apiFetch(`/api/master-data/machine_categories/${deleteCatTarget.id}`, {
        method: 'DELETE',
      });
      onToast(`Category "${deleteCatTarget.name}" deleted.`, 'success');
      setDeleteCatTarget(null);
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Cannot delete category assigned to machines.', 'error');
      setDeleteCatTarget(null);
    } finally {
      setDeletingCat(false);
    }
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Machine Management</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">Configure presses, assign default operators, and track active workload</p>
        </div>
        <button
          type="button"
          onClick={() => (tab === 'machines' ? openAdd() : openAddCategory())}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit"
        >
          <Plus className="w-4 h-4" /> {tab === 'machines' ? 'Add Machine' : 'Add Category'}
        </button>
      </div>

      <div className="flex items-center gap-1 border-b border-slate-200">
        {([
          ['machines', `Machines (${machines.length})`],
          ['categories', `Categories (${categories.length})`],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-4 py-2 text-[13.5px] font-medium border-b-2 cursor-pointer ${
              tab === id ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white' : 'border-transparent text-slate-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'machines' ? (
        <>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search machines by code, name, category, or operator..."
                className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Code</th>
                  <th className="py-2.5 px-4">Machine Name</th>
                  <th className="py-2.5 px-4">Category</th>
                  <th className="py-2.5 px-4">Operator</th>
                  <th className="py-2.5 px-4 text-right">Active / Total Jobs</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 px-5 text-center text-slate-500">
                      No machines found. Click <strong>Add Machine</strong> above to add a printing press before sending job orders.
                    </td>
                  </tr>
                ) : filtered.map((m) => (
                  <tr key={m.id} className={m.is_active === 0 ? 'bg-slate-50/70 text-slate-400' : 'hover:bg-slate-50'}>
                    <td className="py-3 px-5 font-mono font-medium text-[#1D4ED8] whitespace-nowrap">{m.code}</td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{m.name}</div>
                      <div className="text-[11.5px] text-slate-500">{[m.model, m.capacity].filter(Boolean).join(' · ') || '—'}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-600">{m.category_name || '—'}</td>
                    <td className="py-3 px-4 text-slate-700">{m.assigned_operator || 'Unassigned'}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void openWorkload(m)}
                        className="inline-flex items-center gap-1.5 text-[#1D4ED8] font-semibold hover:underline cursor-pointer"
                      >
                        <ClipboardList className="w-3.5 h-3.5" />
                        {m.active_orders_count ?? 0} / {m.total_orders_count ?? 0}
                      </button>
                    </td>
                    <td className="py-3 px-4"><StatusText status={m.is_active === 0 ? 'Inactive' : m.status || 'Operational'} /></td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(m)} title="Edit machine" aria-label={`Edit machine ${m.name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer">
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={() => void toggleActive(m)} title={m.is_active === 1 ? 'Deactivate machine' : 'Activate machine'} aria-label={`${m.is_active === 1 ? 'Deactivate' : 'Activate'} machine ${m.name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 cursor-pointer">
                          <Power className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={() => void handleDelete(m)} title="Safe Delete" aria-label={`Delete machine ${m.name}`} className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full min-w-[440px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Category Name</th>
                <th className="py-2.5 px-4">Description</th>
                <th className="py-2.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {categories.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-10 px-5 text-center text-slate-500">
                    No categories found. Click <strong>Add Category</strong> above to create one.
                  </td>
                </tr>
              ) : categories.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="py-3 px-5 font-medium text-slate-900">{c.name}</td>
                  <td className="py-3 px-4 text-slate-600">{c.description || '—'}</td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditCategory(c)}
                        title="Edit category"
                        aria-label={`Edit category ${c.name}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteCatTarget(c)}
                        title="Delete category"
                        aria-label={`Delete category ${c.name}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Add/Edit Machine Dialog */}
      <Dialog open={formOpen} onClose={() => setFormOpen(false)} title={editing ? 'Edit Machine' : 'Add Machine'} maxWidthClass="max-w-lg">
        <form onSubmit={handleSaveMachine} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Code</label>
              <input type="text" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="MCH-07" className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Category</label>
              <SearchableSelect
                value={form.category_id}
                onChange={(val) => setForm({ ...form, category_id: val })}
                placeholder="Uncategorized"
                searchPlaceholder="Search category..."
                clearable
                options={[
                  { value: '', label: 'Uncategorized' },
                  ...categories.map((c) => ({ value: String(c.id), label: c.name })),
                ]}
              />
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Machine Name *</label>
            <input required type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Model</label>
              <input type="text" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Capacity</label>
              <input type="text" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Default Operator</label>
              <input type="text" value={form.assigned_operator} onChange={(e) => setForm({ ...form, assigned_operator: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
              <SearchableSelect
                value={form.status}
                onChange={(val) => setForm({ ...form, status: val })}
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
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
            <input type="text" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setFormOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Save Machine</button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={catOpen}
        onClose={() => {
          setCatOpen(false);
          setEditingCat(null);
        }}
        title={editingCat ? 'Edit Machine Category' : 'Add Machine Category'}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSaveCategory} className="space-y-3.5">
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Category Name *</label>
            <input required type="text" value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Description</label>
            <input type="text" value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                setCatOpen(false);
                setEditingCat(null);
              }}
              className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">
              {editingCat ? 'Save Changes' : 'Add Category'}
            </button>
          </div>
        </form>
      </Dialog>

      {deleteCatTarget && deleteCatLinkedCount > 0 ? (
        <Dialog
          open={Boolean(deleteCatTarget)}
          onClose={() => setDeleteCatTarget(null)}
          title="Cannot Delete Category"
          description={deleteCatTarget.name}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg border bg-amber-50 text-amber-700 border-amber-200 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <p className="text-[13.5px] text-slate-700 leading-relaxed pt-1">
                Cannot delete <strong>{deleteCatTarget.name}</strong> because it is currently assigned to{' '}
                <strong>{deleteCatLinkedCount}</strong> machine{deleteCatLinkedCount === 1 ? '' : 's'}. Reassign or remove those machines first.
              </p>
            </div>
            <div className="flex justify-end pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setDeleteCatTarget(null)}
                className="px-4 py-2 text-[13px] font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
              >
                OK
              </button>
            </div>
          </div>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={Boolean(deleteCatTarget)}
          onClose={() => {
            if (!deletingCat) setDeleteCatTarget(null);
          }}
          onConfirm={() => void handleConfirmDeleteCategory()}
          title="Delete Category"
          description={deleteCatTarget?.name}
          message={
            deleteCatTarget
              ? `Are you sure you want to delete "${deleteCatTarget.name}"? This action cannot be undone.`
              : ''
          }
          confirmLabel="Confirm Delete"
          cancelLabel="Cancel"
          tone="danger"
          loading={deletingCat}
        />
      )}

      <Dialog open={workloadOpen} onClose={() => setWorkloadOpen(false)} title={workloadMachine ? `${workloadMachine.name} — Workload` : 'Machine Workload'} maxWidthClass="max-w-3xl">
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2 px-3">JO #</th>
                <th className="py-2 px-3">Customer</th>
                <th className="py-2 px-3">Product</th>
                <th className="py-2 px-3 text-right">Qty</th>
                <th className="py-2 px-3">Operator</th>
                <th className="py-2 px-3">Due</th>
                <th className="py-2 px-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {workloadOrders.length === 0 ? (
                <tr><td colSpan={7} className="py-8 text-center text-slate-500">No job orders currently assigned to this machine.</td></tr>
              ) : (
                workloadOrders.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono font-semibold text-[#1D4ED8]">
                      <button type="button" onClick={() => { setWorkloadOpen(false); onOpenOrder?.(o.id); }} className="hover:underline cursor-pointer">
                        {o.order_number}
                      </button>
                    </td>
                    <td className="py-2.5 px-3">{o.customer_name}</td>
                    <td className="py-2.5 px-3">{o.product_name}</td>
                    <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap">{o.quantity.toLocaleString()} {o.unit || 'Pcs'}</td>
                    <td className="py-2.5 px-3">{o.assigned_operator || '—'}</td>
                    <td className="py-2.5 px-3 font-mono text-[12px]">{formatDisplayDate(o.due_date, dateFormat)}</td>
                    <td className="py-2.5 px-3"><StatusText status={o.status} /></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Dialog>
    </div>
  );
}

const PRINTING_SIDES_OPTIONS = ['Single Side', 'Double Side'] as const;

const STANDARD_PRODUCT_FIELDS = new Set<string>([
  'Paper Type',
  'Paper GSM',
  'Paper Size',
  'Printing Colours',
  'Printing Sides',
  'Finishing',
]);

const NUMERIC_PRODUCT_EXTRA_FIELDS = new Set<string>([
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'Bundle Quantity',
]);

const PREDEFINED_PRODUCT_FIELDS: readonly string[] = [
  'Custom Width',
  'Custom Height',
  'Paper Type',
  'Paper GSM',
  'Paper Size',
  'Printing Colours',
  'Printing Sides',
  'Finishing',
  'Special Instructions',
  'Lamination Type',
  'Binding Type',
  'Cover GSM',
  'Inside Paper GSM',
  'Paper Colour',
  'Folding Type',
  'Cutting Size',
  'Final Size',
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'UV Coating',
  'Spot UV',
  'Foiling',
  'Embossing',
  'Debossing',
  'Die Cutting',
  'Perforation',
  'Creasing',
  'Packaging Type',
  'Bundle Quantity',
];

function getSavedProductFields(product: MasterDataRecord): string[] {
  const fields: string[] = [];
  if (product.default_paper_type?.trim()) fields.push('Paper Type');
  if (product.default_gsm?.trim()) fields.push('Paper GSM');
  if (product.default_paper_size?.trim()) fields.push('Paper Size');
  if (product.default_colour?.trim()) fields.push('Printing Colours');
  if (product.default_printing_sides?.trim()) fields.push('Printing Sides');
  if (product.default_finishing?.trim()) fields.push('Finishing');
  for (const extra of product.extra_fields || []) {
    if (extra.label && !fields.includes(extra.label)) {
      fields.push(extra.label);
    }
  }
  return fields;
}

/* ==================== PRODUCTS & CATEGORIES VIEW ==================== */
export function ProductsView({ settings, onToast }: ModuleProps) {
  const currency = settings.currency || 'PKR';
  const [tab, setTab] = useState<'products' | 'categories'>('products');
  const [products, setProducts] = useState<MasterDataRecord[]>([]);
  const [categories, setCategories] = useState<MasterDataRecord[]>([]);
  const [paperTypes, setPaperTypes] = useState<MasterDataRecord[]>([]);
  const [gsmOptions, setGsmOptions] = useState<MasterDataRecord[]>([]);
  const [paperSizes, setPaperSizes] = useState<MasterDataRecord[]>([]);
  const [colours, setColours] = useState<MasterDataRecord[]>([]);
  const [finishings, setFinishings] = useState<MasterDataRecord[]>([]);
  const [search, setSearch] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MasterDataRecord | null>(null);
  const [form, setForm] = useState({
    code: '', name: '', category_id: '', description: '', unit: 'pcs', base_rate: '0',
    default_paper_type: '', default_gsm: '', default_paper_size: '', default_colour: '',
    default_printing_sides: '', default_finishing: '', is_active: 1,
  });
  const [extraFields, setExtraFields] = useState<Array<{ label: string; value: string }>>([]);
  const [activeProductFields, setActiveProductFields] = useState<string[]>([]);
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [addFieldQuery, setAddFieldQuery] = useState('');
  const [selectedPredefinedField, setSelectedPredefinedField] = useState('');

  const [catOpen, setCatOpen] = useState(false);
  const [catForm, setCatForm] = useState({ name: '', description: '' });

  async function load() {
    try {
      const [pRes, cRes, ptRes, gRes, psRes, colRes, finRes] = await Promise.all([
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/products'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/product_categories'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/paper_types'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/gsm_options'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/paper_sizes'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/printing_colours'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/finishing_options'),
      ]);
      setProducts(pRes.items);
      setCategories(cRes.items);
      setPaperTypes(ptRes.items);
      setGsmOptions(gRes.items);
      setPaperSizes(psRes.items);
      setColours(colRes.items);
      setFinishings(finRes.items);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load products', 'error');
    }
  }

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.code || '').toLowerCase().includes(q) ||
        (p.category_name || '').toLowerCase().includes(q) ||
        (p.default_paper_type || '').toLowerCase().includes(q)
    );
  }, [products, search]);

  function openAdd() {
    setEditing(null);
    setForm({
      code: '', name: '', category_id: categories[0] ? String(categories[0].id) : '',
      description: '', unit: 'pcs', base_rate: '0',
      default_paper_type: '', default_gsm: '', default_paper_size: '',
      default_colour: '', default_printing_sides: '', default_finishing: '', is_active: 1,
    });
    setExtraFields([]);
    setActiveProductFields([]);
    setAddFieldOpen(false);
    setAddFieldQuery('');
    setSelectedPredefinedField('');
    setFormOpen(true);
  }

  function openEdit(p: MasterDataRecord) {
    setEditing(p);
    setForm({
      code: p.code || '',
      name: p.name,
      category_id: p.category_id ? String(p.category_id) : '',
      description: p.description || '',
      unit: p.unit || 'pcs',
      base_rate: String(p.base_rate ?? 0),
      default_paper_type: p.default_paper_type || '',
      default_gsm: p.default_gsm || '',
      default_paper_size: p.default_paper_size || '',
      default_colour: p.default_colour || '',
      default_printing_sides: p.default_printing_sides || '',
      default_finishing: p.default_finishing || '',
      is_active: p.is_active ?? 1,
    });
    setExtraFields((p.extra_fields || []).map((f) => ({ label: f.label, value: f.value ?? '' })));
    setActiveProductFields(getSavedProductFields(p));
    setAddFieldOpen(false);
    setAddFieldQuery('');
    setSelectedPredefinedField('');
    setFormOpen(true);
  }

  function updateExtraFieldValue(label: string, value: string) {
    setExtraFields((prev) => {
      const idx = prev.findIndex((f) => f.label === label);
      if (idx === -1) return [...prev, { label, value }];
      return prev.map((f, i) => (i === idx ? { ...f, value } : f));
    });
  }

  function removeProductField(fieldLabel: string) {
    setActiveProductFields((prev) => prev.filter((name) => name !== fieldLabel));
    switch (fieldLabel) {
      case 'Paper Type':
        setForm((prev) => ({ ...prev, default_paper_type: '' }));
        break;
      case 'Paper GSM':
        setForm((prev) => ({ ...prev, default_gsm: '' }));
        break;
      case 'Paper Size':
        setForm((prev) => ({ ...prev, default_paper_size: '' }));
        break;
      case 'Printing Colours':
        setForm((prev) => ({ ...prev, default_colour: '' }));
        break;
      case 'Printing Sides':
        setForm((prev) => ({ ...prev, default_printing_sides: '' }));
        break;
      case 'Finishing':
        setForm((prev) => ({ ...prev, default_finishing: '' }));
        break;
      default:
        setExtraFields((prev) => prev.filter((f) => f.label !== fieldLabel));
        break;
    }
  }

  async function handleSaveProduct(e: FormEvent) {
    e.preventDefault();
    try {
      const activeSet = new Set(activeProductFields);
      const seenLabels = new Set<string>();
      const cleanedExtraFields = extraFields
        .filter((f) => {
          if (!activeSet.has(f.label) || seenLabels.has(f.label)) return false;
          seenLabels.add(f.label);
          return true;
        })
        .map((f) => ({ label: f.label, value: f.value }));

      const payload = {
        ...form,
        category_id: form.category_id ? Number(form.category_id) : null,
        base_rate: Number(form.base_rate) || 0,
        extra_fields: cleanedExtraFields,
      };
      if (editing) {
        await apiFetch(`/api/master-data/products/${editing.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Product updated.', 'success');
      } else {
        await apiFetch('/api/master-data/products', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Product added.', 'success');
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save product', 'error');
    }
  }

  async function handleDelete(id: number) {
    try {
      await apiFetch(`/api/master-data/products/${id}`, { method: 'DELETE' });
      onToast('Product removed.', 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete product', 'error');
    }
  }

  async function handleSaveCategory(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/master-data/product_categories', { method: 'POST', body: JSON.stringify(catForm) });
      setCatOpen(false);
      setCatForm({ name: '', description: '' });
      onToast('Product category added.', 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to add category', 'error');
    }
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Products &amp; Categories</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">Standard print SKUs with default specs auto-loaded into Job Orders &amp; Invoices</p>
        </div>
        <button
          type="button"
          onClick={() => (tab === 'products' ? openAdd() : setCatOpen(true))}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit"
        >
          <Plus className="w-4 h-4" /> {tab === 'products' ? 'Add Product' : 'Add Category'}
        </button>
      </div>

      <div className="flex items-center gap-1 border-b border-slate-200">
        {([
          ['products', `Products (${products.length})`],
          ['categories', `Categories (${categories.length})`],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-4 py-2 text-[13.5px] font-medium border-b-2 cursor-pointer ${
              tab === id ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white' : 'border-transparent text-slate-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'products' ? (
        <>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search products by code, name, category, or paper type..."
                className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Code</th>
                  <th className="py-2.5 px-4">Product Name</th>
                  <th className="py-2.5 px-4">Category</th>
                  <th className="py-2.5 px-4">Default Specifications</th>
                  <th className="py-2.5 px-4 text-right">Unit / Base Rate</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 px-5 text-center text-slate-500">
                      No products found. Click <strong>Add Product</strong> above to save reusable printing presets for faster Job Orders.
                    </td>
                  </tr>
                ) : filtered.map((p) => (
                  <tr key={p.id} className={p.is_active === 0 ? 'bg-slate-50/70 text-slate-400' : 'hover:bg-slate-50'}>
                    <td className="py-3 px-5 font-mono font-medium text-[#1D4ED8] whitespace-nowrap">{p.code}</td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{p.name}</div>
                      {p.description && <div className="text-[11.5px] text-slate-500">{p.description}</div>}
                    </td>
                    <td className="py-3 px-4 text-slate-600">{p.category_name || '—'}</td>
                    <td className="py-3 px-4 text-[12px] text-slate-600">
                      {[
                        p.default_paper_type,
                        p.default_gsm,
                        p.default_paper_size,
                        p.default_colour,
                        p.default_printing_sides,
                        p.default_finishing,
                        ...(p.extra_fields || [])
                          .filter((f) => f.value?.trim())
                          .map((f) => `${f.label}: ${f.value}`),
                      ].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatCurrency(Number(p.base_rate ?? 0), currency)} / {p.unit || 'pcs'}
                    </td>
                    <td className="py-3 px-4"><StatusText status={p.is_active === 0 ? 'Inactive' : 'Active'} /></td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(p)} title="Edit product" aria-label={`Edit product ${p.name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer">
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={() => void handleDelete(p.id)} title="Delete product" aria-label={`Delete product ${p.name}`} className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full min-w-[440px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Category Name</th>
                <th className="py-2.5 px-4">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {categories.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="py-3 px-5 font-medium text-slate-900">{c.name}</td>
                  <td className="py-3 px-4 text-slate-600">{c.description || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={formOpen} onClose={() => setFormOpen(false)} title={editing ? 'Edit Product' : 'Add Product'} maxWidthClass="max-w-2xl">
        <form onSubmit={handleSaveProduct} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Product Code</label>
              <input type="text" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="PRD-007" className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Category</label>
              <SearchableSelect
                value={form.category_id}
                onChange={(val) => setForm({ ...form, category_id: val })}
                placeholder="Uncategorized"
                searchPlaceholder="Search category..."
                clearable
                options={[
                  { value: '', label: 'Uncategorized' },
                  ...categories.map((c) => ({ value: String(c.id), label: c.name })),
                ]}
              />
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Product Name *</label>
            <input required type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Default Unit</label>
              <input type="text" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Base Rate ({currency})</label>
              <input type="number" min={0} step="0.01" value={form.base_rate} onChange={(e) => setForm({ ...form, base_rate: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
              <SearchableSelect
                value={String(form.is_active)}
                onChange={(val) => setForm({ ...form, is_active: Number(val) })}
                searchPlaceholder="Search status..."
                options={[
                  { value: '1', label: 'Active' },
                  { value: '0', label: 'Inactive' },
                ]}
              />
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Description</label>
            <input type="text" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>

          <div className="pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-slate-700">Product Specifications</span>
              <button
                type="button"
                onClick={() => {
                  setAddFieldQuery('');
                  setSelectedPredefinedField('');
                  setAddFieldOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add Field
              </button>
            </div>

            {activeProductFields.length > 0 && (
              <div
                id="product-specifications-fields"
                className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
              >
                {activeProductFields.map((fieldLabel) => {
                  const fieldId = `product-field-${fieldLabel.replace(/\s+/g, '-').toLowerCase()}`;
                  const colSpanClass =
                    fieldLabel === 'Special Instructions' ? 'sm:col-span-2 lg:col-span-3' : '';

                  const renderHeader = () => (
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <label
                        htmlFor={fieldId}
                        className="block text-[11.5px] font-medium text-slate-600 truncate"
                      >
                        {fieldLabel}
                      </label>
                      <button
                        type="button"
                        aria-label={`Remove ${fieldLabel}`}
                        title={`Remove ${fieldLabel}`}
                        onClick={() => removeProductField(fieldLabel)}
                        className="p-0.5 text-slate-400 hover:text-rose-600 rounded cursor-pointer shrink-0"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  );

                  if (fieldLabel === 'Paper Type') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <SearchableSelect
                          id={fieldId}
                          compact
                          allowCustom
                          clearable
                          value={form.default_paper_type}
                          onChange={(val) => setForm({ ...form, default_paper_type: val })}
                          ariaLabel="Paper Type"
                          placeholder="Select paper type..."
                          searchPlaceholder="Search or type paper type..."
                          options={paperTypes.map((x) => ({ value: x.name, label: x.name }))}
                        />
                      </div>
                    );
                  }
                  if (fieldLabel === 'Paper GSM') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <SearchableSelect
                          id={fieldId}
                          compact
                          allowCustom
                          clearable
                          value={form.default_gsm}
                          onChange={(val) => setForm({ ...form, default_gsm: val })}
                          ariaLabel="Paper GSM"
                          placeholder="Select GSM..."
                          searchPlaceholder="Search or type GSM..."
                          options={gsmOptions.map((x) => ({ value: x.name, label: x.name }))}
                        />
                      </div>
                    );
                  }
                  if (fieldLabel === 'Paper Size') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <SearchableSelect
                          id={fieldId}
                          compact
                          allowCustom
                          clearable
                          value={form.default_paper_size}
                          onChange={(val) => setForm({ ...form, default_paper_size: val })}
                          ariaLabel="Paper Size"
                          placeholder="Select paper size..."
                          searchPlaceholder="Search or type size..."
                          options={paperSizes.map((x) => ({ value: x.name, label: x.name }))}
                        />
                      </div>
                    );
                  }
                  if (fieldLabel === 'Printing Colours') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <SearchableSelect
                          id={fieldId}
                          compact
                          allowCustom
                          clearable
                          value={form.default_colour}
                          onChange={(val) => setForm({ ...form, default_colour: val })}
                          ariaLabel="Printing Colours"
                          placeholder="Select colours..."
                          searchPlaceholder="Search or type colours..."
                          options={colours.map((x) => ({ value: x.name, label: x.name }))}
                        />
                      </div>
                    );
                  }
                  if (fieldLabel === 'Printing Sides') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <SearchableSelect
                          id={fieldId}
                          compact
                          clearable
                          value={form.default_printing_sides}
                          onChange={(val) => setForm({ ...form, default_printing_sides: val })}
                          ariaLabel="Printing Sides"
                          placeholder="Select sides"
                          searchPlaceholder="Search sides..."
                          options={PRINTING_SIDES_OPTIONS.map((s) => ({ value: s, label: s }))}
                        />
                      </div>
                    );
                  }
                  if (fieldLabel === 'Finishing') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <SearchableSelect
                          id={fieldId}
                          compact
                          allowCustom
                          clearable
                          value={form.default_finishing}
                          onChange={(val) => setForm({ ...form, default_finishing: val })}
                          ariaLabel="Finishing"
                          placeholder="Select finishing..."
                          searchPlaceholder="Search or type finishing..."
                          options={finishings.map((x) => ({ value: x.name, label: x.name }))}
                        />
                      </div>
                    );
                  }

                  const extraValue = extraFields.find((f) => f.label === fieldLabel)?.value ?? '';
                  if (fieldLabel === 'Special Instructions') {
                    return (
                      <div key={fieldLabel} className={colSpanClass}>
                        {renderHeader()}
                        <textarea
                          id={fieldId}
                          rows={2}
                          value={extraValue}
                          onChange={(e) => updateExtraFieldValue(fieldLabel, e.target.value)}
                          placeholder="Enter special instructions..."
                          className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg resize-y"
                        />
                      </div>
                    );
                  }

                  const isNumeric = NUMERIC_PRODUCT_EXTRA_FIELDS.has(fieldLabel);
                  return (
                    <div key={fieldLabel} className={colSpanClass}>
                      {renderHeader()}
                      <input
                        id={fieldId}
                        type={isNumeric ? 'number' : 'text'}
                        min={isNumeric ? 0 : undefined}
                        step={isNumeric ? '1' : undefined}
                        value={extraValue}
                        onChange={(e) => updateExtraFieldValue(fieldLabel, e.target.value)}
                        placeholder={isNumeric ? '0' : `Enter ${fieldLabel.toLowerCase()}...`}
                        className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setFormOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Save Product</button>
          </div>
        </form>
      </Dialog>

      {/* Predefined Product Field Picker Dialog (matches Job Order Add Field popup) */}
      <Dialog
        open={addFieldOpen}
        onClose={() => {
          setAddFieldOpen(false);
          setAddFieldQuery('');
          setSelectedPredefinedField('');
        }}
        title="Add Product Field"
        description="Select a predefined printing product field to add to this product."
        maxWidthClass="max-w-md"
      >
        {(() => {
          const addedSet = new Set(activeProductFields);
          const availableFields = PREDEFINED_PRODUCT_FIELDS.filter((name) => !addedSet.has(name));
          const q = addFieldQuery.trim().toLowerCase();
          const filteredFields = q
            ? availableFields.filter((name) => name.toLowerCase().includes(q))
            : availableFields;

          function handleConfirmAdd(fieldToAdd?: string) {
            const label = fieldToAdd || selectedPredefinedField;
            if (!label || addedSet.has(label)) return;
            setActiveProductFields((prev) => [...prev, label]);
            if (!STANDARD_PRODUCT_FIELDS.has(label)) {
              setExtraFields((prev) =>
                prev.some((f) => f.label === label) ? prev : [...prev, { label, value: '' }]
              );
            }
            setAddFieldOpen(false);
            setAddFieldQuery('');
            setSelectedPredefinedField('');
          }

          return (
            <div className="space-y-3">
              <div className="relative">
                <Search
                  className="w-4 h-4 text-slate-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  autoFocus
                  value={addFieldQuery}
                  onChange={(e) => {
                    setAddFieldQuery(e.target.value);
                    setSelectedPredefinedField('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (selectedPredefinedField) {
                        handleConfirmAdd(selectedPredefinedField);
                      } else if (filteredFields.length === 1) {
                        handleConfirmAdd(filteredFields[0]);
                      }
                    }
                  }}
                  placeholder="Search product fields..."
                  aria-label="Search predefined product fields"
                  className="w-full pl-9 pr-8 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
                {addFieldQuery && (
                  <button
                    type="button"
                    aria-label="Clear field search"
                    onClick={() => {
                      setAddFieldQuery('');
                      setSelectedPredefinedField('');
                    }}
                    className="p-1 text-slate-400 hover:text-slate-700 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div
                role="listbox"
                aria-label="Predefined product fields"
                className="max-h-64 overflow-y-auto erp-scroll border border-slate-200 rounded-lg divide-y divide-slate-100 bg-white"
              >
                {availableFields.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[13px] text-slate-500">
                    All predefined fields have been added.
                  </div>
                ) : filteredFields.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[13px] text-slate-500">
                    No matching fields found.
                  </div>
                ) : (
                  filteredFields.map((fieldName) => {
                    const isSelected = selectedPredefinedField === fieldName;
                    return (
                      <button
                        key={fieldName}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => setSelectedPredefinedField(fieldName)}
                        onDoubleClick={() => handleConfirmAdd(fieldName)}
                        className={`w-full text-left px-3.5 py-2.5 text-[13px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-blue-50 text-[#1D4ED8] font-medium'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{fieldName}</span>
                        {isSelected && <Check className="w-4 h-4 text-[#1D4ED8] shrink-0" aria-hidden="true" />}
                      </button>
                    );
                  })
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setAddFieldOpen(false);
                    setAddFieldQuery('');
                    setSelectedPredefinedField('');
                  }}
                  className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!selectedPredefinedField}
                  onClick={() => handleConfirmAdd()}
                  className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-300 text-white rounded-lg cursor-pointer disabled:cursor-not-allowed"
                >
                  Add
                </button>
              </div>
            </div>
          );
        })()}
      </Dialog>

      <Dialog open={catOpen} onClose={() => setCatOpen(false)} title="Add Product Category" maxWidthClass="max-w-md">
        <form onSubmit={handleSaveCategory} className="space-y-3.5">
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Name *</label>
            <input required type="text" value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Description</label>
            <input type="text" value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setCatOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Add Category</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
