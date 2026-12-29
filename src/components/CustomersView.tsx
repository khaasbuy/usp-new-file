import { useEffect, useState, type FormEvent } from 'react';
import {
  Download,
  Edit2,
  Eye,
  FileSpreadsheet,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import { exportCustomersExcel, exportCustomersPDF } from '../lib/exports';
import type { CompanySettings, Customer } from '../types/erp';

const CUSTOMER_TYPES: Array<Customer['customer_type']> = [
  'Corporate',
  'Commercial',
  'Agency',
  'Educational',
  'Government',
  'Walk-in',
];

interface CustomersViewProps {
  settings: Partial<CompanySettings>;
  onOpenProfile: (customerId: number) => void;
  onDataChanged: () => void;
  openAddTrigger?: number;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

const EMPTY_FORM = {
  name: '',
  company_name: '',
  mobile: '',
  whatsapp: '',
  address: '',
  customer_type: 'Commercial' as Customer['customer_type'],
  opening_balance: '0',
  notes: '',
  registration_date: new Date().toISOString().slice(0, 10),
  is_active: 1,
};

export function CustomersView({
  settings,
  onOpenProfile,
  onDataChanged,
  openAddTrigger = 0,
  onToast,
}: CustomersViewProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Customer | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);

  async function loadCustomers() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const res = await apiFetch<{ customers: Customer[] }>(`/api/customers?${params.toString()}`);
      setCustomers(res.customers);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load customers', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadCustomers();
    }, 150);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, typeFilter, statusFilter]);

  useEffect(() => {
    if (openAddTrigger > 0) {
      openAddModal();
    }
  }, [openAddTrigger]);

  function openAddModal() {
    setEditingCustomer(null);
    setForm({ ...EMPTY_FORM, registration_date: new Date().toISOString().slice(0, 10) });
    setFormError('');
    setDialogOpen(true);
  }

  function openEditModal(customer: Customer) {
    setEditingCustomer(customer);
    setForm({
      name: customer.name,
      company_name: customer.company_name || '',
      mobile: customer.mobile,
      whatsapp: customer.whatsapp || '',
      address: customer.address || '',
      customer_type: customer.customer_type,
      opening_balance: String(customer.opening_balance ?? 0),
      notes: customer.notes || '',
      registration_date: customer.registration_date,
      is_active: customer.is_active,
    });
    setFormError('');
    setDialogOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      const payload = {
        ...form,
        opening_balance: Number(form.opening_balance) || 0,
      };
      if (editingCustomer) {
        await apiFetch(`/api/customers/${editingCustomer.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast(`Updated customer "${form.name}".`, 'success');
      } else {
        await apiFetch('/api/customers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast(`Added new customer "${form.name}".`, 'success');
      }
      setDialogOpen(false);
      await loadCustomers();
      onDataChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save customer.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await apiFetch(`/api/customers/${deleteTarget.id}`, { method: 'DELETE' });
      onToast(`Deleted customer "${deleteTarget.name}".`, 'success');
      setDeleteTarget(null);
      await loadCustomers();
      onDataChanged();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setDeleting(false);
    }
  }

  const totalPending = customers.reduce((sum, c) => sum + (c.pending_balance ?? 0), 0);

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Customer Management</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            {customers.length} listed · Combined pending balance{' '}
            <span className="font-mono font-medium text-slate-800">
              {formatCurrency(totalPending, currency)}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportCustomersPDF(customers, settings)}
            disabled={customers.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            Export PDF
          </button>
          <button
            type="button"
            onClick={() => exportCustomersExcel(customers, currency)}
            disabled={customers.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Export Excel
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Add Customer
          </button>
        </div>
      </div>

      {/* Search & Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row items-stretch md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by customer name, company, mobile, or Customer ID..."
            aria-label="Search customers"
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
          />
        </div>

        <SearchableSelect
          value={typeFilter}
          onChange={setTypeFilter}
          ariaLabel="Filter by customer type"
          placeholder="All Types"
          searchPlaceholder="Search type..."
          className="sm:w-44 shrink-0"
          options={[
            { value: 'all', label: 'All Types' },
            ...CUSTOMER_TYPES.map((t) => ({ value: t, label: t })),
          ]}
        />

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
          {(['all', 'active', 'inactive'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1 text-[12.5px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st === 'all' ? 'All' : st === 'active' ? 'Active' : 'Inactive'}
            </button>
          ))}
        </div>
      </div>

      {/* Customers Data Grid */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {!loading && customers.length === 0 ? (
          <div className="py-12 px-5 text-center">
            <p className="text-[14px] font-medium text-slate-700">No customers match your filters</p>
            <p className="text-[13px] text-slate-500 mt-1">
              Adjust your search criteria or add a new customer to get started.
            </p>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5 whitespace-nowrap">Customer ID</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Customer &amp; Company</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Mobile / WhatsApp</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Type</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Registered</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Pending Balance</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-5 text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={8} className="py-4 px-5">
                      <div className="h-5 bg-slate-100 rounded animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : (
                customers.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-5 font-mono text-[13px] font-medium text-[#1D4ED8] whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(c.id)}
                        className="hover:underline cursor-pointer"
                      >
                        {c.customer_code}
                      </button>
                    </td>
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(c.id)}
                        className="text-left group cursor-pointer"
                      >
                        <div className="font-semibold text-slate-900 group-hover:text-[#1D4ED8] transition-colors">
                          {c.name}
                        </div>
                        <div className="text-[12px] text-slate-500 truncate max-w-[230px]">
                          {c.company_name || 'Individual account'}
                        </div>
                      </button>
                    </td>
                    <td className="py-3 px-4 font-mono text-[12.5px] text-slate-700 whitespace-nowrap">
                      <div>{c.mobile}</div>
                      {c.whatsapp && c.whatsapp !== c.mobile && (
                        <div className="text-[11.5px] text-slate-400">WA: {c.whatsapp}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{c.customer_type}</td>
                    <td className="py-3 px-4 font-mono text-[12.5px] text-slate-600 whitespace-nowrap">
                      {formatDisplayDate(c.registration_date, dateFormat)}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        (c.pending_balance ?? 0) > 0 ? 'text-amber-700' : 'text-slate-800'
                      }`}
                    >
                      {formatCurrency(c.pending_balance ?? 0, currency)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <StatusText status={c.is_active === 1 ? 'Active' : 'Inactive'} />
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onOpenProfile(c.id)}
                          title="View customer profile & ledger"
                          aria-label={`View profile for ${c.name}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(c)}
                          title="Edit customer details"
                          aria-label={`Edit ${c.name}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError('');
                            setDeleteTarget(c);
                          }}
                          title="Delete customer"
                          aria-label={`Delete ${c.name}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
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
        )}
      </div>

      {/* Add / Edit Customer Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={editingCustomer ? `Edit Customer — ${editingCustomer.customer_code}` : 'Add New Customer'}
        description="Customer ID is generated automatically upon saving."
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          {formError && (
            <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[13px]">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="cust-name" className="block text-[13px] font-medium text-slate-700 mb-1">
                Customer Name *
              </label>
              <input
                id="cust-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Hassan Raza"
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="cust-company" className="block text-[13px] font-medium text-slate-700 mb-1">
                Company Name
              </label>
              <input
                id="cust-company"
                type="text"
                value={form.company_name}
                onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                placeholder="e.g. Metro Packaging Ltd."
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="cust-mobile" className="block text-[13px] font-medium text-slate-700 mb-1">
                Mobile Number *
              </label>
              <input
                id="cust-mobile"
                type="text"
                required
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                placeholder="+92 300 000 0000"
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="cust-whatsapp" className="block text-[13px] font-medium text-slate-700 mb-1">
                WhatsApp Number
              </label>
              <input
                id="cust-whatsapp"
                type="text"
                value={form.whatsapp}
                onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
                placeholder="Leave blank to copy mobile"
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="cust-type" className="block text-[13px] font-medium text-slate-700 mb-1">
                Customer Type
              </label>
              <SearchableSelect
                id="cust-type"
                value={form.customer_type}
                onChange={(val) => setForm({ ...form, customer_type: val as Customer['customer_type'] })}
                searchPlaceholder="Search customer type..."
                options={CUSTOMER_TYPES.map((t) => ({ value: t, label: t }))}
              />
            </div>

            <div>
              <label htmlFor="cust-opening" className="block text-[13px] font-medium text-slate-700 mb-1">
                Opening Balance ({currency})
              </label>
              <input
                id="cust-opening"
                type="number"
                step="0.01"
                value={form.opening_balance}
                onChange={(e) => setForm({ ...form, opening_balance: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
              <p className="text-[11.5px] text-slate-500 mt-1">
                Previous unpaid amount before using this system (leave 0 for new customers).
              </p>
            </div>

            <div>
              <label htmlFor="cust-regdate" className="block text-[13px] font-medium text-slate-700 mb-1">
                Registration Date
              </label>
              <input
                id="cust-regdate"
                type="date"
                value={form.registration_date}
                onChange={(e) => setForm({ ...form, registration_date: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="cust-status" className="block text-[13px] font-medium text-slate-700 mb-1">
                Account Status
              </label>
              <SearchableSelect
                id="cust-status"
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
            <label htmlFor="cust-address" className="block text-[13px] font-medium text-slate-700 mb-1">
              Address
            </label>
            <input
              id="cust-address"
              type="text"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="Street, industrial area, city"
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div>
            <label htmlFor="cust-notes" className="block text-[13px] font-medium text-slate-700 mb-1">
              Notes &amp; Credit Terms
            </label>
            <textarea
              id="cust-notes"
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Print preferences, proof sign-off rules, or billing terms..."
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setDialogOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer"
            >
              {saving ? 'Saving...' : editingCustomer ? 'Save Changes' : 'Create Customer'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Safe Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Customer"
        description={deleteTarget ? `${deleteTarget.customer_code} · ${deleteTarget.name}` : ''}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-[13.5px] text-slate-600 leading-relaxed">
            Customers with linked job orders, invoices, or payment receipts are protected from deletion to keep accounting ledgers consistent.
          </p>
          {deleteError && (
            <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[13px]">
              {deleteError}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={handleConfirmDelete}
              className="px-4 py-2 text-[13px] font-semibold bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 text-white rounded-lg cursor-pointer"
            >
              {deleting ? 'Checking...' : 'Delete Permanently'}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
