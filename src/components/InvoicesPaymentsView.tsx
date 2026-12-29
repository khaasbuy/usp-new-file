import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Plus,
  Printer,
  Scale,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { OfficialLogo } from './BrandMark';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { calculateJobOrderTotal, formatCurrency, formatDisplayDate } from '../lib/erpMath';
import {
  exportCustomerLedgerExcel,
  exportCustomerLedgerPDF,
  exportInvoicePDF,
  exportPaymentReceiptPDF,
} from '../lib/exports';
import { printDocument } from '../lib/print';
import type {
  CompanySettings,
  Customer,
  CustomerProfileData,
  Invoice,
  InvoiceItem,
  InvoiceStatus,
  MasterDataRecord,
  Payment,
  PaymentMethodConfig,
} from '../types/erp';

interface CommonProps {
  settings: Partial<CompanySettings>;
  onDataChanged: () => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  openAddTrigger?: number;
}

const INVOICE_STATUS_LIST: InvoiceStatus[] = ['Unpaid', 'Partially Paid', 'Paid', 'Cancelled'];

function startOfPeriod(period: 'all' | 'today' | 'week' | 'month'): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  if (period === 'today') return { from: to, to };
  if (period === 'week') {
    const d = new Date(now);
    d.setDate(d.getDate() - 6);
    return { from: d.toISOString().slice(0, 10), to };
  }
  if (period === 'month') {
    const from = `${to.slice(0, 7)}-01`;
    return { from, to };
  }
  return { from: '', to: '' };
}

function matchInvoiceProducts(products: MasterDataRecord[], query: string): MasterDataRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: { product: MasterDataRecord; rank: number }[] = [];
  for (const p of products) {
    const nameLower = p.name.toLowerCase();
    const metaLower = [p.code, p.category_name, p.description, p.default_paper_type, p.default_gsm, p.default_finishing]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (nameLower.startsWith(q)) {
      scored.push({ product: p, rank: 0 });
    } else if (nameLower.includes(q)) {
      scored.push({ product: p, rank: 1 });
    } else if (metaLower.includes(q)) {
      scored.push({ product: p, rank: 2 });
    }
  }
  return scored
    .sort((a, b) => a.rank - b.rank || a.product.name.localeCompare(b.product.name))
    .slice(0, 12)
    .map((x) => x.product);
}

interface InvoiceProductAutocompleteProps {
  rowIndex: number;
  value: string;
  selectedProductId: number | null | undefined;
  products: MasterDataRecord[];
  currency: string;
  onChangeText: (text: string) => void;
  onSelectProduct: (product: MasterDataRecord) => void;
}

function InvoiceProductAutocomplete({
  rowIndex,
  value,
  selectedProductId,
  products,
  currency,
  onChangeText,
  onSelectProduct,
}: InvoiceProductAutocompleteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [dropdownRect, setDropdownRect] = useState<{
    top: number;
    left: number;
    width: number;
    flipUp: boolean;
  } | null>(null);

  const suggestions = useMemo(() => matchInvoiceProducts(products, value), [products, value]);
  const showDropdown = open && value.trim().length > 0;
  const listId = `invoice-product-suggestions-${rowIndex}`;

  useEffect(() => {
    if (!showDropdown) return;
    function updatePosition() {
      const el = inputRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const spaceBelow = window.innerHeight - r.bottom;
      const flipUp = spaceBelow < 220 && r.top > 220;
      setDropdownRect({
        top: flipUp ? r.top - 4 : r.bottom + 4,
        left: r.left,
        width: Math.max(r.width, 280),
        flipUp,
      });
    }
    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [showDropdown, value, suggestions.length]);

  useEffect(() => {
    if (!showDropdown) return;
    const el = inputRef.current;
    if (!el) return;
    function onNativeKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setActiveIdx(-1);
      }
    }
    el.addEventListener('keydown', onNativeKeyDown);
    return () => el.removeEventListener('keydown', onNativeKeyDown);
  }, [showDropdown]);

  function handleSelect(product: MasterDataRecord) {
    onSelectProduct(product);
    setOpen(false);
    setActiveIdx(-1);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!showDropdown) {
      if (e.key === 'ArrowDown' && value.trim().length > 0) {
        setOpen(true);
        setActiveIdx(suggestions.length > 0 ? 0 : -1);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIdx((prev) => (prev + 1) % suggestions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      }
    } else if (e.key === 'Enter' && activeIdx >= 0 && suggestions[activeIdx]) {
      e.preventDefault();
      handleSelect(suggestions[activeIdx]);
    }
  }

  return (
    <div className="relative w-full">
      <input
        ref={inputRef}
        required
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showDropdown}
        aria-controls={showDropdown ? listId : undefined}
        aria-activedescendant={showDropdown && activeIdx >= 0 && suggestions[activeIdx] ? `${listId}-opt-${activeIdx}` : undefined}
        aria-label={`Product name for row ${rowIndex + 1}`}
        placeholder="Search or enter product name"
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onChangeText(e.target.value);
          setOpen(true);
          setActiveIdx(-1);
        }}
        onFocus={() => {
          if (value.trim().length > 0 && !selectedProductId) {
            setOpen(true);
          }
        }}
        onBlur={() => {
          setOpen(false);
          setActiveIdx(-1);
        }}
        onKeyDown={handleKeyDown}
        className="w-full min-w-0 pl-2.5 pr-8 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
      />
      <Search className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
      {showDropdown && dropdownRect && createPortal(
        <div
          id={listId}
          role="listbox"
          aria-label={`Product suggestions for row ${rowIndex + 1}`}
          style={{
            position: 'fixed',
            top: dropdownRect.flipUp ? undefined : dropdownRect.top,
            bottom: dropdownRect.flipUp ? window.innerHeight - dropdownRect.top : undefined,
            left: dropdownRect.left,
            width: dropdownRect.width,
          }}
          className="z-[70] max-h-56 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl divide-y divide-slate-100"
        >
          {suggestions.length > 0 ? (
            suggestions.map((p, sIdx) => {
              const meta = [p.default_paper_type, p.default_gsm, p.default_finishing, p.category_name]
                .filter(Boolean)
                .join(' · ');
              const isActive = sIdx === activeIdx;
              const isSelected = selectedProductId === p.id;
              return (
                <button
                  key={p.id}
                  id={`${listId}-opt-${sIdx}`}
                  type="button"
                  role="option"
                  aria-selected={isActive || isSelected}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(p);
                  }}
                  onMouseEnter={() => setActiveIdx(sIdx)}
                  className={`w-full text-left px-3 py-2 flex items-start justify-between gap-3 transition-colors cursor-pointer ${
                    isActive ? 'bg-blue-50' : isSelected ? 'bg-slate-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-slate-900 truncate">{p.name}</div>
                    {meta && <div className="text-[11px] text-slate-500 truncate mt-0.5">{meta}</div>}
                  </div>
                  {Number(p.base_rate ?? 0) > 0 && (
                    <span className="text-[11.5px] font-mono tabular-nums font-medium text-[#1D4ED8] whitespace-nowrap shrink-0">
                      {formatCurrency(Number(p.base_rate), currency)}
                    </span>
                  )}
                </button>
              );
            })
          ) : (
            <div className="px-3 py-2.5 text-[12px] text-slate-500">
              No matching product found — <span className="font-medium text-slate-700">&ldquo;{value.trim()}&rdquo;</span> will be added as a custom item.
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

interface CustomerSearchDropdownProps {
  id: string;
  customers: Customer[];
  value: string;
  onChange: (customerId: string) => void;
}

function CustomerSearchDropdown({
  id,
  customers,
  value,
  onChange,
}: CustomerSearchDropdownProps) {
  const options = useMemo(
    () =>
      customers.map((c) => ({
        value: String(c.id),
        label: `${c.customer_code} — ${c.name}`,
        sublabel: [c.customer_code, c.mobile].filter(Boolean).join(' · ') || undefined,
        keywords: `${c.customer_code} ${c.id} ${c.name} ${c.company_name || ''} ${c.mobile || ''} ${c.whatsapp || ''}`,
      })),
    [customers]
  );

  return (
    <SearchableSelect
      id={id}
      value={value}
      onChange={onChange}
      options={options}
      disabled={customers.length === 0}
      placeholder={customers.length === 0 ? 'No customers yet' : 'Select customer...'}
      searchPlaceholder="Search name, ID, or phone..."
      emptyMessage="No customers found"
      ariaLabel="Customer"
      minDropdownWidth={300}
    />
  );
}

/* ==================== INVOICES VIEW ==================== */
export function InvoicesView({
  settings,
  onDataChanged,
  onToast,
  openAddTrigger = 0,
  initialInvoiceId = null,
  onClearDeepLink,
}: CommonProps & { initialInvoiceId?: number | null; onClearDeepLink?: () => void }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<MasterDataRecord[]>([]);
  const [productCategories, setProductCategories] = useState<MasterDataRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Create / Edit Dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  const [savingInvoice, setSavingInvoice] = useState(false);
  const [formError, setFormError] = useState('');
  const [formCustomerId, setFormCustomerId] = useState('');
  const [formDate, setFormDate] = useState(new Date().toISOString().slice(0, 10));
  const [formDueDate, setFormDueDate] = useState(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  const [formDiscount, setFormDiscount] = useState('0');
  const [formTax, setFormTax] = useState('0');
  const [formNotes, setFormNotes] = useState('');
  const [formItems, setFormItems] = useState<InvoiceItem[]>([
    { product_id: null, product_name: '', description: '', quantity: 1000, unit: 'pcs', unit_rate: 0, line_total: 0 },
  ]);

  // Edit Product Details & Rate Popup (directly from invoice row)
  const [editItemIdx, setEditItemIdx] = useState<number | null>(null);
  const [editProductId, setEditProductId] = useState<number | null>(null);
  const [editProductUsage, setEditProductUsage] = useState<{ invoice_count: number; item_count: number } | null>(null);
  const [loadingProductUsage, setLoadingProductUsage] = useState(false);
  const [editProductError, setEditProductError] = useState('');
  const [applyToAllInvoices, setApplyToAllInvoices] = useState(false);
  const [confirmPropagateOpen, setConfirmPropagateOpen] = useState(false);
  const [savingProductEdit, setSavingProductEdit] = useState(false);
  const [productEditForm, setProductEditForm] = useState({
    name: '',
    code: '',
    description: '',
    base_rate: '0',
    unit: 'pcs',
    category_id: '',
    default_paper_type: '',
    default_gsm: '',
    default_paper_size: '',
    default_colour: '',
    default_finishing: '',
    default_printing_sides: '',
  });
  const editProductOpen = editItemIdx !== null;

  // Delete Confirmation Dialog
  const [deleteTarget, setDeleteTarget] = useState<Invoice | null>(null);
  const [deletingInvoice, setDeletingInvoice] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Detail Dialog
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailInvoice, setDetailInvoice] = useState<Invoice | null>(null);
  const [detailPayments, setDetailPayments] = useState<Payment[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodConfig[]>([]);
  const [showAddPayment, setShowAddPayment] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);
  const [payForm, setPayForm] = useState({
    amount: '',
    payment_date: new Date().toISOString().slice(0, 10),
    method: 'Cash',
    reference_no: '',
    notes: '',
  });

  async function loadInvoices() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      const res = await apiFetch<{ invoices: Invoice[] }>(`/api/invoices?${params.toString()}`);
      setInvoices(res.invoices);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load invoices', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void Promise.all([
      apiFetch<{ customers: Customer[] }>('/api/customers'),
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/products'),
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/product_categories'),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
    ]).then(([cRes, pRes, catRes, mRes]) => {
      setCustomers(cRes.customers);
      setProducts(pRes.items.filter((p) => p.is_active !== 0));
      setProductCategories(catRes.items.filter((cat) => cat.is_active !== 0));
      const activeMethods = mRes.methods.filter((m) => m.is_active !== 0);
      setPaymentMethods(activeMethods);
      if (activeMethods.length > 0) {
        setPayForm((prev) => ({ ...prev, method: activeMethods[0].name }));
      }
      if (cRes.customers.length > 0 && !formCustomerId) {
        setFormCustomerId(String(cRes.customers[0].id));
      }
    }).catch((err) => {
      onToast(err instanceof Error ? err.message : 'Failed to load invoice options', 'error');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadInvoices(), 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, statusFilter, fromDate, toDate]);

  function resetFormToNew() {
    setEditingInvoice(null);
    setFormError('');
    setFormCustomerId(customers.length > 0 ? String(customers[0].id) : '');
    setFormDate(new Date().toISOString().slice(0, 10));
    setFormDueDate(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
    setFormDiscount('0');
    setFormTax('0');
    setFormNotes('');
    setFormItems([{ product_id: null, product_name: '', description: '', quantity: 1000, unit: 'pcs', unit_rate: 0, line_total: 0 }]);
  }

  function openCreateInvoice() {
    resetFormToNew();
    setCreateOpen(true);
  }

  async function openEditInvoice(inv: Invoice) {
    if (inv.status === 'Cancelled') {
      onToast('Cancelled invoices cannot be edited. Issue a new invoice instead.', 'error');
      return;
    }
    try {
      const res = await apiFetch<{ invoice: Invoice; items: InvoiceItem[]; payments: Payment[] }>(`/api/invoices/${inv.id}`);
      const fullInv: Invoice = { ...res.invoice, items: res.items, payments: res.payments };
      setEditingInvoice(fullInv);
      setFormError('');
      setFormCustomerId(String(fullInv.customer_id));
      setFormDate(fullInv.invoice_date);
      setFormDueDate(fullInv.due_date);
      setFormDiscount(String(fullInv.discount_amount ?? 0));
      setFormTax(String(fullInv.tax_amount ?? 0));
      setFormNotes(fullInv.notes || '');
      setFormItems(
        res.items.length > 0
          ? res.items.map((it) => ({
              id: it.id,
              invoice_id: it.invoice_id,
              product_id: it.product_id ?? null,
              product_name: it.product_name,
              description: it.description || '',
              quantity: Number(it.quantity) || 1,
              unit: it.unit || 'pcs',
              unit_rate: Number(it.unit_rate) || 0,
              line_total: calculateJobOrderTotal(Number(it.quantity) || 0, Number(it.unit_rate) || 0),
            }))
          : [{ product_id: null, product_name: '', description: '', quantity: 1, unit: 'pcs', unit_rate: 0, line_total: 0 }]
      );
      setCreateOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load invoice for editing', 'error');
    }
  }

  useEffect(() => {
    if (openAddTrigger > 0) openCreateInvoice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAddTrigger]);

  useEffect(() => {
    if (initialInvoiceId) {
      void openDetail(initialInvoiceId);
      onClearDeepLink?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInvoiceId]);

  async function openDetail(id: number) {
    try {
      const res = await apiFetch<{ invoice: Invoice; items: InvoiceItem[]; payments: Payment[] }>(`/api/invoices/${id}`);
      const remaining = Math.max(0, Math.round((res.invoice.total_amount - res.invoice.paid_amount) * 100) / 100);
      setDetailInvoice({ ...res.invoice, items: res.items, payments: res.payments });
      setDetailPayments(res.payments);
      setShowAddPayment(false);
      setPayForm((prev) => ({
        ...prev,
        amount: remaining > 0 ? String(remaining) : '',
        payment_date: new Date().toISOString().slice(0, 10),
        reference_no: '',
        notes: '',
      }));
      setDetailOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load invoice details', 'error');
    }
  }

  async function handleAddInvoicePayment(e: FormEvent) {
    e.preventDefault();
    if (!detailInvoice) return;
    const amt = Number(payForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      onToast('Enter a payment amount greater than zero.', 'error');
      return;
    }
    setSavingPayment(true);
    try {
      await apiFetch('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          customer_id: detailInvoice.customer_id,
          invoice_id: detailInvoice.id,
          job_order_id: detailInvoice.job_order_id ?? null,
          payment_type: 'Payment',
          payment_date: payForm.payment_date,
          amount: amt,
          method: payForm.method,
          reference_no: payForm.reference_no.trim(),
          notes: payForm.notes.trim(),
        }),
      });
      onToast('Payment recorded and synced with job order & ledger.', 'success');
      await openDetail(detailInvoice.id);
      await loadInvoices();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to record payment', 'error');
    } finally {
      setSavingPayment(false);
    }
  }

  function updateFormItem(idx: number, patch: Partial<InvoiceItem>) {
    setFormItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        next.line_total = calculateJobOrderTotal(Number(next.quantity) || 0, Number(next.unit_rate) || 0);
        return next;
      })
    );
  }

  function handleSelectProduct(idx: number, p: MasterDataRecord) {
    setFormItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const rate = Number(p.base_rate ?? 0);
        return {
          ...row,
          product_id: p.id,
          product_name: p.name,
          description: [p.default_paper_type, p.default_gsm, p.default_finishing].filter(Boolean).join(' · '),
          unit: p.unit || 'pcs',
          unit_rate: rate,
          line_total: calculateJobOrderTotal(Number(row.quantity) || 0, rate),
        };
      })
    );
  }

  function closeEditProductDialog() {
    setEditItemIdx(null);
    setEditProductId(null);
    setEditProductUsage(null);
    setLoadingProductUsage(false);
    setEditProductError('');
    setApplyToAllInvoices(false);
    setConfirmPropagateOpen(false);
  }

  function openEditProductDialog(idx: number) {
    const item = formItems[idx];
    if (!item) return;
    const catalogProd = item.product_id ? products.find((p) => p.id === item.product_id) || null : null;

    setEditItemIdx(idx);
    setEditProductId(catalogProd?.id ?? null);
    setEditProductError('');
    setApplyToAllInvoices(false);
    setConfirmPropagateOpen(false);
    setEditProductUsage(null);
    setProductEditForm({
      name: item.product_name || catalogProd?.name || '',
      code: catalogProd?.code || '',
      description: item.description || catalogProd?.description || '',
      base_rate: String(item.unit_rate ?? catalogProd?.base_rate ?? 0),
      unit: item.unit || catalogProd?.unit || 'pcs',
      category_id: catalogProd?.category_id ? String(catalogProd.category_id) : '',
      default_paper_type: catalogProd?.default_paper_type || '',
      default_gsm: catalogProd?.default_gsm || '',
      default_paper_size: catalogProd?.default_paper_size || '',
      default_colour: catalogProd?.default_colour || '',
      default_finishing: catalogProd?.default_finishing || '',
      default_printing_sides: catalogProd?.default_printing_sides || '',
    });

    if (catalogProd) {
      setLoadingProductUsage(true);
      void apiFetch<{ product_id: number; invoice_count: number; item_count: number }>(
        `/api/products/${catalogProd.id}/invoice-usage`
      )
        .then((usage) => {
          setEditProductUsage({ invoice_count: usage.invoice_count, item_count: usage.item_count });
        })
        .catch(() => {
          setEditProductUsage(null);
        })
        .finally(() => {
          setLoadingProductUsage(false);
        });
    } else {
      setLoadingProductUsage(false);
    }
  }

  function handleSubmitProductEdit(e: FormEvent) {
    e.preventDefault();
    setEditProductError('');
    if (editItemIdx === null) return;

    const trimmedName = productEditForm.name.trim();
    if (!trimmedName) {
      setEditProductError('Product name is required.');
      return;
    }
    const parsedRate = Number(productEditForm.base_rate);
    if (!Number.isFinite(parsedRate) || parsedRate < 0) {
      setEditProductError('Rate / price must be a valid non-negative number.');
      return;
    }
    const normalizedRate = Math.round(parsedRate * 100) / 100;
    const trimmedUnit = productEditForm.unit.trim() || 'pcs';
    const trimmedDesc = productEditForm.description.trim();

    if (editProductId !== null && applyToAllInvoices) {
      if (!productEditForm.code.trim()) {
        setEditProductError('Product SKU / Code is required when updating all previous invoices.');
        return;
      }
      setConfirmPropagateOpen(true);
      return;
    }

    // Current invoice item only — do not touch master product or previous invoices
    updateFormItem(editItemIdx, {
      product_name: trimmedName,
      description: trimmedDesc,
      unit: trimmedUnit,
      unit_rate: normalizedRate,
    });
    closeEditProductDialog();
    onToast('Updated item details for this invoice only.', 'success');
  }

  async function confirmPropagateProductUpdate() {
    if (editItemIdx === null || editProductId === null) return;
    setSavingProductEdit(true);
    setEditProductError('');

    const trimmedName = productEditForm.name.trim();
    const trimmedCode = productEditForm.code.trim();
    const trimmedDesc = productEditForm.description.trim();
    const trimmedUnit = productEditForm.unit.trim() || 'pcs';
    const normalizedRate = Math.round(Number(productEditForm.base_rate) * 100) / 100;

    try {
      const res = await apiFetch<{
        product: MasterDataRecord;
        updated_invoices_count: number;
        updated_items_count: number;
      }>(`/api/products/${editProductId}/propagate`, {
        method: 'PUT',
        body: JSON.stringify({
          name: trimmedName,
          code: trimmedCode,
          description: trimmedDesc,
          base_rate: normalizedRate,
          unit: trimmedUnit,
          category_id: productEditForm.category_id ? Number(productEditForm.category_id) : null,
          default_paper_type: productEditForm.default_paper_type.trim(),
          default_gsm: productEditForm.default_gsm.trim(),
          default_paper_size: productEditForm.default_paper_size.trim(),
          default_colour: productEditForm.default_colour.trim(),
          default_finishing: productEditForm.default_finishing.trim(),
          default_printing_sides: productEditForm.default_printing_sides.trim(),
        }),
      });

      setProducts((prev) => prev.map((p) => (p.id === res.product.id ? res.product : p)));
      setFormItems((prev) =>
        prev.map((row, idx) => {
          if (idx === editItemIdx || row.product_id === editProductId) {
            return {
              ...row,
              product_name: trimmedName,
              description: trimmedDesc,
              unit: trimmedUnit,
              unit_rate: normalizedRate,
              line_total: calculateJobOrderTotal(Number(row.quantity) || 0, normalizedRate),
            };
          }
          return row;
        })
      );

      setConfirmPropagateOpen(false);
      closeEditProductDialog();
      await loadInvoices();
      onDataChanged();
      onToast(
        res.updated_invoices_count > 0
          ? `Updated "${res.product.name}" in ${res.updated_invoices_count} previous invoice(s) and saved as default rate.`
          : `Updated "${res.product.name}" and saved as default rate for future invoices.`,
        'success'
      );
    } catch (err) {
      setConfirmPropagateOpen(false);
      setEditProductError(err instanceof Error ? err.message : 'Failed to update product across invoices.');
    } finally {
      setSavingProductEdit(false);
    }
  }

  const subtotal = Math.round(formItems.reduce((s, it) => s + calculateJobOrderTotal(Number(it.quantity) || 0, Number(it.unit_rate) || 0), 0) * 100) / 100;
  const grandTotal = Math.max(0, Math.round((subtotal + (Number(formTax) || 0) - (Number(formDiscount) || 0)) * 100) / 100);
  const editingPaidAmount = editingInvoice ? Number(editingInvoice.paid_amount ?? 0) : 0;
  const editingAdvanceAmount = editingInvoice ? Number(editingInvoice.advance_amount ?? 0) : 0;
  const editingNewRemaining = Math.round((grandTotal - editingPaidAmount) * 100) / 100;
  const selectedCustomer = customers.find((c) => String(c.id) === String(formCustomerId)) || null;

  async function handleSaveInvoice(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    if (!formCustomerId) {
      setFormError('Please select a customer.');
      return;
    }
    if (formDueDate < formDate) {
      setFormError('Due date cannot be earlier than invoice date.');
      return;
    }
    if (formItems.some((it) => !it.product_name.trim())) {
      setFormError('Every invoice line item requires a product name.');
      return;
    }
    if (editingInvoice && grandTotal + 0.009 < editingPaidAmount) {
      setFormError(
        `Grand total (${formatCurrency(grandTotal, currency)}) cannot be less than already received payments (${formatCurrency(editingPaidAmount, currency)}). Preserve or adjust linked payments first.`
      );
      return;
    }

    const payload = {
      customer_id: Number(formCustomerId),
      invoice_date: formDate,
      due_date: formDueDate,
      discount_amount: Number(formDiscount) || 0,
      tax_amount: Number(formTax) || 0,
      notes: formNotes.trim(),
      items: formItems.map((it) => ({
        product_id: it.product_id || null,
        product_name: it.product_name.trim(),
        description: it.description.trim(),
        quantity: Number(it.quantity) || 1,
        unit: (it.unit || 'pcs').trim(),
        unit_rate: Number(it.unit_rate) || 0,
      })),
    };

    setSavingInvoice(true);
    try {
      if (editingInvoice) {
        const res = await apiFetch<{ invoice: Invoice; items: InvoiceItem[]; payments: Payment[] }>(
          `/api/invoices/${editingInvoice.id}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
        const updatedInv: Invoice = { ...res.invoice, items: res.items, payments: res.payments };
        if (detailOpen && detailInvoice?.id === editingInvoice.id) {
          setDetailInvoice(updatedInv);
          setDetailPayments(res.payments);
        }
        setCreateOpen(false);
        setEditingInvoice(null);
        onToast(`Invoice ${updatedInv.invoice_number} updated and synced with balances.`, 'success');
      } else {
        await apiFetch('/api/invoices', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setCreateOpen(false);
        resetFormToNew();
        onToast('Invoice issued and posted to customer ledger.', 'success');
      }
      await loadInvoices();
      onDataChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : (editingInvoice ? 'Failed to update invoice' : 'Failed to issue invoice');
      setFormError(msg);
      onToast(msg, 'error');
    } finally {
      setSavingInvoice(false);
    }
  }

  function requestDeleteInvoice(inv: Invoice) {
    setDeleteError('');
    setDeleteTarget(inv);
  }

  async function handleConfirmDeleteInvoice() {
    if (!deleteTarget) return;
    setDeletingInvoice(true);
    setDeleteError('');
    try {
      const res = await apiFetch<{ deleted: boolean; invoice_number: string; unlinked_job_order_id: number | null }>(
        `/api/invoices/${deleteTarget.id}`,
        { method: 'DELETE' }
      );
      if (detailOpen && detailInvoice?.id === deleteTarget.id) {
        setDetailOpen(false);
        setDetailInvoice(null);
        setDetailPayments([]);
      }
      setDeleteTarget(null);
      onToast(
        res.unlinked_job_order_id
          ? `Invoice ${res.invoice_number} deleted. Linked Job Order was preserved.`
          : `Invoice ${res.invoice_number} deleted.`,
        'success'
      );
      await loadInvoices();
      onDataChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete invoice';
      setDeleteError(msg);
      onToast(msg, 'error');
    } finally {
      setDeletingInvoice(false);
    }
  }

  async function handleCancelInvoice(inv: Invoice) {
    try {
      await apiFetch(`/api/invoices/${inv.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Cancelled', notes: 'Cancelled by authorized user (audit trail preserved).' }),
      });
      onToast(`Invoice ${inv.invoice_number} marked as Cancelled.`, 'success');
      await loadInvoices();
      await openDetail(inv.id);
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Cannot cancel invoice', 'error');
    }
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Invoices</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">{invoices.length} invoices recorded · Duplicate job order invoicing prevented</p>
        </div>
        <button
          type="button"
          onClick={openCreateInvoice}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit"
        >
          <Plus className="w-4 h-4" /> New Invoice
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col lg:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by invoice #, customer, job order #, or product..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <SearchableSelect
            value={statusFilter}
            onChange={setStatusFilter}
            ariaLabel="Filter by invoice status"
            placeholder="All Statuses"
            searchPlaceholder="Search status..."
            clearable
            clearValue="all"
            className="w-44 shrink-0"
            options={[
              { value: 'all', label: 'All Statuses' },
              ...INVOICE_STATUS_LIST.map((s) => ({ value: s, label: s })),
            ]}
          />
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} aria-label="From date" className="px-2.5 py-2 text-[13px] bg-white border border-slate-200 rounded-lg" />
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} aria-label="To date" className="px-2.5 py-2 text-[13px] bg-white border border-slate-200 rounded-lg" />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="py-10 px-4 text-center text-[13px] text-slate-500">Loading invoices...</div>
        ) : invoices.length === 0 ? (
          <div className="py-10 px-4 text-center text-[13px] text-slate-500">No invoices matched your filters.</div>
        ) : (
        <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-5">Invoice #</th>
              <th className="py-2.5 px-4">Customer</th>
              <th className="py-2.5 px-4">JO Ref / Items</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Grand Total</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Received</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Remaining</th>
              <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
              <th className="py-2.5 px-5 text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {invoices.map((i) => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <td className="py-3 px-5 whitespace-nowrap">
                    <button type="button" onClick={() => void openDetail(i.id)} className="font-mono font-semibold text-[#1D4ED8] hover:underline cursor-pointer">
                      {i.invoice_number}
                    </button>
                  </td>
                  <td className="py-3 px-4 font-medium text-slate-900">{i.customer_name}</td>
                  <td className="py-3 px-4 text-[12px] text-slate-600">
                    {i.order_number && <div className="font-mono text-[#1D4ED8]">{i.order_number}</div>}
                    <div className="truncate max-w-[220px]">{i.product_summary || 'Commercial Printing'}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(i.invoice_date, dateFormat)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-medium whitespace-nowrap">{formatCurrency(i.total_amount, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                    <div>{formatCurrency(i.paid_amount, currency)}</div>
                    {(i.advance_amount ?? 0) > 0 && (
                      <div className="text-[11px] text-slate-500">Adv: {formatCurrency(i.advance_amount ?? 0, currency)}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap">{formatCurrency(Math.max(0, i.total_amount - i.paid_amount), currency)}</td>
                  <td className="py-3 px-4 whitespace-nowrap"><StatusText status={i.status} /></td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void openDetail(i.id)}
                        title="View / Print Invoice"
                        aria-label={`View or print invoice ${i.invoice_number}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={i.status === 'Cancelled'}
                        onClick={() => void openEditInvoice(i)}
                        title={i.status === 'Cancelled' ? 'Cancelled invoices cannot be edited' : 'Edit Invoice'}
                        aria-label={`Edit invoice ${i.invoice_number}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 disabled:text-slate-300 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDeleteInvoice(i)}
                        title={(i.payment_count ?? 0) > 0 || i.paid_amount > 0 ? 'Linked payments prevent unsafe deletion' : 'Delete Invoice'}
                        aria-label={`Delete invoice ${i.invoice_number}`}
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
        )}
      </div>

      {/* Create / Edit Multi-line Invoice Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => {
          if (editProductOpen || confirmPropagateOpen || savingProductEdit) return;
          setCreateOpen(false);
          setEditingInvoice(null);
          setFormError('');
        }}
        title={editingInvoice ? `Edit Invoice — ${editingInvoice.invoice_number}` : 'Issue New Invoice'}
        description={
          editingInvoice
            ? editingInvoice.order_number
              ? `Linked to ${editingInvoice.order_number}. Invoice number is preserved and Job Order & payment balances update automatically.`
              : 'Invoice number is preserved and totals/customer ledger recalculate automatically.'
            : 'Saved invoices automatically post to the customer ledger.'
        }
        maxWidthClass="max-w-4xl"
      >
        <form onSubmit={handleSaveInvoice} className="space-y-4">
          {formError && (
            <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[12.5px]">
              {formError}
            </div>
          )}

          {editingInvoice && (
            <div className="flex flex-wrap items-center gap-2 text-[12px] bg-blue-50/70 border border-blue-200 rounded-lg px-3 py-2 text-slate-700">
              <span className="font-mono font-semibold text-[#1D4ED8]">{editingInvoice.invoice_number}</span>
              <span aria-hidden="true">·</span>
              <StatusText status={editingInvoice.status} />
              {editingInvoice.order_number && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Job Order: <strong className="font-mono text-slate-900">{editingInvoice.order_number}</strong></span>
                </>
              )}
              {editingPaidAmount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Received: <strong className="font-mono text-emerald-700">{formatCurrency(editingPaidAmount, currency)}</strong>
                    {editingAdvanceAmount > 0 && ` (incl. ${formatCurrency(editingAdvanceAmount, currency)} advance)`}
                  </span>
                </>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="invoice-customer-select" className="block text-[12.5px] font-medium text-slate-700 mb-1">Customer *</label>
              <CustomerSearchDropdown
                id="invoice-customer-select"
                customers={customers}
                value={formCustomerId}
                onChange={setFormCustomerId}
              />
              {selectedCustomer && (
                <p className="text-[11px] text-slate-500 mt-1 truncate">
                  {[selectedCustomer.company_name, selectedCustomer.mobile].filter(Boolean).join(' · ') || 'Individual account'}
                </p>
              )}
              {customers.length === 0 && (
                <p className="text-[11.5px] text-amber-700 mt-1">Add a customer first from <strong>Customers</strong>.</p>
              )}
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Invoice Date</label>
              <input required type="date" value={formDate} onChange={(e) => setFormDate(e.target.value)} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Due Date</label>
              <input required type="date" value={formDueDate} onChange={(e) => setFormDueDate(e.target.value)} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-slate-800">Invoice Products ({formItems.length})</span>
              <button
                type="button"
                onClick={() => setFormItems((prev) => [...prev, { product_id: null, product_name: '', description: '', quantity: 1000, unit: 'pcs', unit_rate: 0, line_total: 0 }])}
                className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Product
              </button>
            </div>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                    <th className="py-2 px-3 min-w-[260px]">Product Name &amp; Details</th>
                    <th className="py-2 px-3 w-24 text-right">Quantity</th>
                    <th className="py-2 px-3 w-20">Unit</th>
                    <th className="py-2 px-3 w-28 text-right">Rate</th>
                    <th className="py-2 px-3 w-32 text-right">Total Amount</th>
                    <th className="py-2 px-2 w-10 text-center" aria-label="Remove row" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {formItems.map((it, idx) => {
                    const rowTotal = calculateJobOrderTotal(Number(it.quantity) || 0, Number(it.unit_rate) || 0);
                    return (
                      <tr key={idx}>
                        <td className="py-2 px-3 space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 min-w-0">
                              <InvoiceProductAutocomplete
                                rowIndex={idx}
                                value={it.product_name}
                                selectedProductId={it.product_id}
                                products={products}
                                currency={currency}
                                onChangeText={(text) => {
                                  const currentProd = products.find((p) => p.id === it.product_id);
                                  const stillMatches = currentProd && currentProd.name === text;
                                  updateFormItem(idx, {
                                    product_name: text,
                                    product_id: stillMatches ? it.product_id : null,
                                    description: it.description,
                                  });
                                }}
                                onSelectProduct={(product) => handleSelectProduct(idx, product)}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => openEditProductDialog(idx)}
                              title="Edit product details & rate"
                              aria-label={`Edit product details and rate for row ${idx + 1}`}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 border border-slate-200 hover:border-blue-200 shrink-0 cursor-pointer transition-colors"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <input
                            type="text"
                            value={it.description}
                            onChange={(e) => updateFormItem(idx, { description: e.target.value })}
                            placeholder="Description / paper / finishing details (optional)"
                            aria-label={`Description for row ${idx + 1}`}
                            className="w-full px-2.5 py-1 text-[11.5px] text-slate-600 bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
                          />
                        </td>
                        <td className="py-2 px-3 align-top">
                          <input
                            required
                            type="number"
                            min="0.01"
                            step="any"
                            aria-label={`Quantity for row ${idx + 1}`}
                            value={it.quantity}
                            onChange={(e) => updateFormItem(idx, { quantity: Number(e.target.value) })}
                            className="w-full px-2 py-1.5 text-[12.5px] text-right font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                          />
                        </td>
                        <td className="py-2 px-3 align-top">
                          <input
                            type="text"
                            maxLength={30}
                            aria-label={`Unit for row ${idx + 1}`}
                            value={it.unit}
                            onChange={(e) => updateFormItem(idx, { unit: e.target.value })}
                            className="w-full px-2 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg"
                          />
                        </td>
                        <td className="py-2 px-3 align-top">
                          <input
                            required
                            type="number"
                            min={0}
                            step="0.01"
                            aria-label={`Rate for row ${idx + 1}`}
                            value={it.unit_rate}
                            onChange={(e) => updateFormItem(idx, { unit_rate: Number(e.target.value) })}
                            className="w-full px-2 py-1.5 text-[12.5px] text-right font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                          />
                        </td>
                        <td className="py-2 px-3 align-top pt-3.5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                          {formatCurrency(rowTotal, currency)}
                        </td>
                        <td className="py-2 px-2 align-top pt-2.5 text-center">
                          {formItems.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remove product row ${idx + 1}`}
                              onClick={() => setFormItems((prev) => prev.filter((_, i) => i !== idx))}
                              className="p-1 text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-50 border-t border-slate-200 text-[12.5px]">
                    <td colSpan={4} className="py-2 px-3 text-right font-semibold text-slate-600">
                      Products Subtotal
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                      {formatCurrency(subtotal, currency)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Discount ({currency})</label>
              <input type="number" min={0} step="0.01" value={formDiscount} onChange={(e) => setFormDiscount(e.target.value)} className="w-full px-3 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Tax ({currency})</label>
              <input type="number" min={0} step="0.01" value={formTax} onChange={(e) => setFormTax(e.target.value)} className="w-full px-3 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Notes</label>
              <input type="text" value={formNotes} onChange={(e) => setFormNotes(e.target.value)} className="w-full px-3 py-1.5 text-[13px] border border-slate-300 rounded-lg" />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-200">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13.5px]">
              <div>
                Grand Total: <span className="font-mono font-bold text-[#1D4ED8]">{formatCurrency(grandTotal, currency)}</span>
              </div>
              {editingInvoice && (
                <>
                  <div className="text-slate-600">
                    Received: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(editingPaidAmount, currency)}</span>
                  </div>
                  <div className={editingNewRemaining < -0.009 ? 'text-rose-700 font-semibold' : 'text-slate-700'}>
                    New Balance:{' '}
                    <span className="font-mono font-bold">
                      {formatCurrency(editingNewRemaining, currency)}
                    </span>
                  </div>
                </>
              )}
            </div>
            <div className="flex gap-2 justify-end shrink-0">
              <button type="button" disabled={savingInvoice} onClick={() => { setCreateOpen(false); setEditingInvoice(null); setFormError(''); }} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={savingInvoice} className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer">
                {savingInvoice ? 'Saving...' : editingInvoice ? 'Save Changes' : 'Issue Invoice'}
              </button>
            </div>
          </div>
        </form>
      </Dialog>

      {/* Edit Product Details & Rate Popup */}
      <Dialog
        open={editProductOpen}
        onClose={() => {
          if (confirmPropagateOpen || savingProductEdit) return;
          closeEditProductDialog();
        }}
        title={editProductId !== null ? 'Edit Product Details & Rate' : 'Edit Invoice Item Details'}
        description={
          editProductId !== null
            ? 'Modify product information and rate directly from this invoice without creating duplicates.'
            : 'Update this custom item for the current invoice.'
        }
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSubmitProductEdit} className="space-y-4">
          {editProductError && (
            <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[12.5px]">
              {editProductError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={editProductId !== null ? '' : 'sm:col-span-2'}>
              <label htmlFor="ep-name" className="block text-[12.5px] font-medium text-slate-700 mb-1">
                Product Name *
              </label>
              <input
                id="ep-name"
                required
                type="text"
                maxLength={120}
                value={productEditForm.name}
                onChange={(e) => setProductEditForm((f) => ({ ...f, name: e.target.value }))}
                className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
              />
            </div>

            {editProductId !== null && (
              <div>
                <label htmlFor="ep-code" className="block text-[12.5px] font-medium text-slate-700 mb-1">
                  Product SKU / Code *
                </label>
                <input
                  id="ep-code"
                  required
                  type="text"
                  maxLength={40}
                  value={productEditForm.code}
                  onChange={(e) => setProductEditForm((f) => ({ ...f, code: e.target.value }))}
                  className="w-full px-3 py-2 text-[13px] font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
              </div>
            )}

            <div>
              <label htmlFor="ep-rate" className="block text-[12.5px] font-medium text-slate-700 mb-1">
                Product Rate / Price ({currency}) *
              </label>
              <input
                id="ep-rate"
                required
                type="number"
                min={0}
                step="0.01"
                value={productEditForm.base_rate}
                onChange={(e) => setProductEditForm((f) => ({ ...f, base_rate: e.target.value }))}
                className="w-full px-3 py-2 text-[13px] font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="ep-unit" className="block text-[12.5px] font-medium text-slate-700 mb-1">
                Unit
              </label>
              <input
                id="ep-unit"
                type="text"
                maxLength={30}
                value={productEditForm.unit}
                onChange={(e) => setProductEditForm((f) => ({ ...f, unit: e.target.value }))}
                placeholder="e.g. pcs, box, book"
                className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="ep-desc" className="block text-[12.5px] font-medium text-slate-700 mb-1">
              Product Description
            </label>
            <textarea
              id="ep-desc"
              rows={2}
              maxLength={400}
              value={productEditForm.description}
              onChange={(e) => setProductEditForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Paper, finishing, or product description..."
              className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] resize-none"
            />
          </div>

          {editProductId !== null && (
            <div className="pt-2 border-t border-slate-200 space-y-3">
              <div className="text-[12px] font-semibold text-slate-700">
                Additional Product Specifications
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ep-category" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Category
                  </label>
                  <SearchableSelect
                    id="ep-category"
                    compact
                    value={productEditForm.category_id}
                    onChange={(val) => setProductEditForm((f) => ({ ...f, category_id: val }))}
                    ariaLabel="Product category"
                    placeholder="Uncategorized"
                    searchPlaceholder="Search categories..."
                    clearable
                    options={productCategories.map((cat) => ({
                      value: String(cat.id),
                      label: cat.name,
                    }))}
                  />
                </div>
                <div>
                  <label htmlFor="ep-paper-type" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Default Paper Type
                  </label>
                  <input
                    id="ep-paper-type"
                    type="text"
                    maxLength={80}
                    value={productEditForm.default_paper_type}
                    onChange={(e) => setProductEditForm((f) => ({ ...f, default_paper_type: e.target.value }))}
                    className="w-full px-3 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label htmlFor="ep-gsm" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Default GSM
                  </label>
                  <input
                    id="ep-gsm"
                    type="text"
                    maxLength={40}
                    value={productEditForm.default_gsm}
                    onChange={(e) => setProductEditForm((f) => ({ ...f, default_gsm: e.target.value }))}
                    className="w-full px-3 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label htmlFor="ep-size" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Default Paper Size
                  </label>
                  <input
                    id="ep-size"
                    type="text"
                    maxLength={60}
                    value={productEditForm.default_paper_size}
                    onChange={(e) => setProductEditForm((f) => ({ ...f, default_paper_size: e.target.value }))}
                    className="w-full px-3 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label htmlFor="ep-colour" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Default Printing Colours
                  </label>
                  <input
                    id="ep-colour"
                    type="text"
                    maxLength={80}
                    value={productEditForm.default_colour}
                    onChange={(e) => setProductEditForm((f) => ({ ...f, default_colour: e.target.value }))}
                    className="w-full px-3 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label htmlFor="ep-sides" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Default Printing Sides
                  </label>
                  <input
                    id="ep-sides"
                    type="text"
                    maxLength={60}
                    value={productEditForm.default_printing_sides}
                    onChange={(e) => setProductEditForm((f) => ({ ...f, default_printing_sides: e.target.value }))}
                    className="w-full px-3 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="ep-finishing" className="block text-[12px] font-medium text-slate-600 mb-1">
                    Default Finishing
                  </label>
                  <input
                    id="ep-finishing"
                    type="text"
                    maxLength={120}
                    value={productEditForm.default_finishing}
                    onChange={(e) => setProductEditForm((f) => ({ ...f, default_finishing: e.target.value }))}
                    className="w-full px-3 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  />
                </div>
              </div>
            </div>
          )}

          <div
            className={`rounded-lg border p-3 ${
              editProductId !== null && applyToAllInvoices
                ? 'bg-amber-50/70 border-amber-300'
                : 'bg-slate-50 border-slate-200'
            }`}
          >
            <label
              className={`flex items-start gap-2.5 select-none ${
                editProductId !== null ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
              }`}
            >
              <input
                type="checkbox"
                checked={editProductId !== null && applyToAllInvoices}
                disabled={editProductId === null}
                onChange={(e) => setApplyToAllInvoices(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
              />
              <span className="text-[12.5px] leading-snug text-slate-800">
                <strong className="font-semibold">Update this product in all previous invoices too</strong>
                <span className="block text-[11.5px] text-slate-600 mt-0.5">
                  {editProductId === null
                    ? 'Custom item not linked to a catalog product. Changes apply to this invoice item only.'
                    : applyToAllInvoices
                      ? loadingProductUsage
                        ? 'Checking affected previous invoices...'
                        : editProductUsage
                          ? `Updates the product record, its default rate for future invoices, and ${editProductUsage.invoice_count} previous non-cancelled invoice(s) (${editProductUsage.item_count} line item(s)).`
                          : 'Updates the product record, its default rate for future invoices, and all previous non-cancelled invoices containing this product.'
                      : 'Leave unchecked to apply changes only to this invoice item.'}
                </span>
              </span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              disabled={savingProductEdit}
              onClick={closeEditProductDialog}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingProductEdit}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer"
            >
              {savingProductEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Confirmation Dialog Before Propagating Product Update Across Previous Invoices */}
      <ConfirmDialog
        open={confirmPropagateOpen}
        onClose={() => {
          if (savingProductEdit) return;
          setConfirmPropagateOpen(false);
        }}
        onConfirm={() => void confirmPropagateProductUpdate()}
        title="Update Product in All Previous Invoices?"
        description={`${productEditForm.code} — ${productEditForm.name}`}
        message={
          editProductUsage && editProductUsage.invoice_count > 0
            ? `This will update "${productEditForm.name}" (${productEditForm.code}) to rate ${formatCurrency(Number(productEditForm.base_rate) || 0, currency)}, save it as the default rate for future invoices, and update ${editProductUsage.invoice_count} previous non-cancelled invoice(s) (${editProductUsage.item_count} line item(s)). All affected subtotals, grand totals, and payment statuses will be recalculated automatically.`
            : `This will update "${productEditForm.name}" (${productEditForm.code}) to rate ${formatCurrency(Number(productEditForm.base_rate) || 0, currency)} as the default rate for future invoices. No previous non-cancelled invoices currently contain this product.`
        }
        confirmLabel="Update All Invoices"
        cancelLabel="Cancel"
        tone="warning"
        loading={savingProductEdit}
      />

      {/* Invoice Detail Dialog */}
      <Dialog
        open={detailOpen && Boolean(detailInvoice)}
        onClose={() => setDetailOpen(false)}
        title={detailInvoice ? `Invoice ${detailInvoice.invoice_number}` : 'Invoice'}
        description={detailInvoice ? `${detailInvoice.customer_name} · ${detailInvoice.order_number || 'Direct Invoice'}` : ''}
        maxWidthClass="max-w-3xl"
      >
        {detailInvoice && (() => {
          const advancePaid = detailInvoice.advance_amount ?? detailPayments
            .filter((p) => p.payment_type === 'Advance')
            .reduce((s, p) => s + Number(p.amount || 0), 0);
          const remainingBalance = Math.max(0, Math.round((detailInvoice.total_amount - detailInvoice.paid_amount) * 100) / 100);
          const methodList = paymentMethods.length > 0 ? paymentMethods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque', 'Online'];
          const invoiceForPdf: Invoice = { ...detailInvoice, advance_amount: advancePaid, payments: detailPayments };
          return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1D4ED8]/30">
              <div className="flex items-center gap-3">
                <OfficialLogo className="h-7 w-auto" />
                <StatusText status={detailInvoice.status} />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => printDocument({ kind: 'invoice', invoice: invoiceForPdf, settings })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print
                </button>
                <button
                  type="button"
                  onClick={() => exportInvoicePDF(invoiceForPdf, settings, false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Download PDF
                </button>
                {detailInvoice.status !== 'Cancelled' && (
                  <button
                    type="button"
                    onClick={() => void openEditInvoice(detailInvoice)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Edit
                  </button>
                )}
                {detailInvoice.status !== 'Cancelled' && detailInvoice.paid_amount === 0 && (
                  <button
                    type="button"
                    onClick={() => void handleCancelInvoice(detailInvoice)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-rose-700 border border-rose-200 hover:bg-rose-50 rounded-lg cursor-pointer"
                  >
                    <Ban className="w-3.5 h-3.5" /> Cancel
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => requestDeleteInvoice({ ...detailInvoice, payment_count: detailPayments.length })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-rose-700 border border-rose-200 hover:bg-rose-50 rounded-lg cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                    <th className="py-2 px-3">Product Name</th>
                    <th className="py-2 px-3 text-right">Quantity</th>
                    <th className="py-2 px-3 text-right">Rate</th>
                    <th className="py-2 px-3 text-right">Total Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(detailInvoice.items || []).map((it, idx) => (
                    <tr key={it.id ?? idx}>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-900">{it.product_name}</div>
                        {it.description && <div className="text-[11.5px] text-slate-500">{it.description}</div>}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">{it.quantity.toLocaleString()} {it.unit}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">{formatCurrency(it.unit_rate, currency)}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap">{formatCurrency(it.line_total ?? calculateJobOrderTotal(it.quantity, it.unit_rate), currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex flex-wrap justify-end gap-x-6 gap-y-2 text-[13px]">
                <div>Subtotal: <span className="font-mono">{formatCurrency(detailInvoice.subtotal, currency)}</span></div>
                {detailInvoice.discount_amount > 0 && (
                  <div>Discount: <span className="font-mono text-rose-700">- {formatCurrency(detailInvoice.discount_amount, currency)}</span></div>
                )}
                {detailInvoice.tax_amount > 0 && (
                  <div>Tax: <span className="font-mono">{formatCurrency(detailInvoice.tax_amount, currency)}</span></div>
                )}
              </div>
              <div className="mt-2.5 pt-2.5 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-3 text-[13px]">
                <div>
                  <div className="text-[11.5px] text-slate-500">Invoice Total</div>
                  <div className="font-mono font-bold text-[#1D4ED8]">{formatCurrency(detailInvoice.total_amount, currency)}</div>
                </div>
                <div>
                  <div className="text-[11.5px] text-slate-500">Advance Payment</div>
                  <div className="font-mono font-semibold text-emerald-700">{formatCurrency(advancePaid, currency)}</div>
                </div>
                <div>
                  <div className="text-[11.5px] text-slate-500">Total Received</div>
                  <div className="font-mono font-semibold text-emerald-700">{formatCurrency(detailInvoice.paid_amount, currency)}</div>
                </div>
                <div>
                  <div className="text-[11.5px] text-slate-500">Remaining Balance</div>
                  <div className={`font-mono font-bold ${remainingBalance > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                    {formatCurrency(remainingBalance, currency)}
                  </div>
                </div>
              </div>
            </div>

            {/* Payment History & Inline Add Payment */}
            <div className="pt-2 border-t border-slate-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-[13px] font-semibold text-slate-800">
                  Payment History ({detailPayments.length})
                </h4>
                {detailInvoice.status !== 'Cancelled' && remainingBalance > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddPayment((v) => !v);
                      setPayForm((prev) => ({ ...prev, amount: prev.amount || String(remainingBalance) }));
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> {showAddPayment ? 'Close Form' : 'Add Payment'}
                  </button>
                )}
              </div>

              {showAddPayment && detailInvoice.status !== 'Cancelled' && (
                <form onSubmit={handleAddInvoicePayment} className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/40 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-700 mb-1">Amount ({currency}) *</label>
                      <input
                        required
                        type="number"
                        min={1}
                        step="0.01"
                        value={payForm.amount}
                        onChange={(e) => setPayForm((p) => ({ ...p, amount: e.target.value }))}
                        className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-700 mb-1">Payment Date *</label>
                      <input
                        required
                        type="date"
                        value={payForm.payment_date}
                        onChange={(e) => setPayForm((p) => ({ ...p, payment_date: e.target.value }))}
                        className="w-full px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-700 mb-1">Method</label>
                      <SearchableSelect
                        compact
                        value={payForm.method}
                        onChange={(val) => setPayForm((p) => ({ ...p, method: val }))}
                        ariaLabel="Payment method"
                        placeholder="Select method"
                        searchPlaceholder="Search methods..."
                        options={methodList.map((m) => ({ value: m, label: m }))}
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-700 mb-1">Reference #</label>
                      <input
                        type="text"
                        value={payForm.reference_no}
                        onChange={(e) => setPayForm((p) => ({ ...p, reference_no: e.target.value }))}
                        placeholder="Optional"
                        className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <input
                      type="text"
                      value={payForm.notes}
                      onChange={(e) => setPayForm((p) => ({ ...p, notes: e.target.value }))}
                      placeholder="Optional note..."
                      className="flex-1 px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg"
                    />
                    <button
                      type="submit"
                      disabled={savingPayment}
                      className="px-4 py-1.5 text-[12.5px] font-semibold bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-400 text-white rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      {savingPayment ? 'Saving...' : 'Save Payment'}
                    </button>
                  </div>
                </form>
              )}

              {detailPayments.length === 0 ? (
                <div className="px-3 py-4 text-center text-[12.5px] text-slate-500 border border-dashed border-slate-300 rounded-lg">
                  No payments recorded for this invoice yet.
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-[12.5px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Receipt #</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Method</th>
                        <th className="py-2 px-3">Reference</th>
                        <th className="py-2 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailPayments.map((p) => (
                        <tr key={p.id}>
                          <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(p.payment_date, dateFormat)}</td>
                          <td className="py-2 px-3 font-mono font-medium text-[#1D4ED8] whitespace-nowrap">{p.receipt_number}</td>
                          <td className="py-2 px-3 whitespace-nowrap">{p.payment_type || 'Payment'}</td>
                          <td className="py-2 px-3 whitespace-nowrap">{p.method}</td>
                          <td className="py-2 px-3 font-mono text-slate-500">{p.reference_no || '—'}</td>
                          <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">
                            {formatCurrency(p.amount, currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
          );
        })()}
      </Dialog>

      {/* Delete Invoice Confirmation / Safety Warning Dialog */}
      {(() => {
        const hasLinkedPayments = Boolean(
          deleteTarget && ((deleteTarget.payment_count ?? 0) > 0 || Number(deleteTarget.paid_amount || 0) > 0)
        );
        const warningText = deleteError || (
          deleteTarget && hasLinkedPayments
            ? `Cannot safely delete invoice ${deleteTarget.invoice_number} because it has ${
                (deleteTarget.payment_count ?? 0) > 0
                  ? `${deleteTarget.payment_count} linked payment receipt(s) totaling ${formatCurrency(deleteTarget.paid_amount, currency)}`
                  : `recorded payments of ${formatCurrency(deleteTarget.paid_amount, currency)}`
              }. Advance and received payments must be preserved in the customer ledger. Adjust or remove the linked payments first if you need to delete this invoice.`
            : ''
        );
        if (deleteTarget && (hasLinkedPayments || deleteError)) {
          return (
            <Dialog
              open={Boolean(deleteTarget)}
              onClose={() => { setDeleteTarget(null); setDeleteError(''); }}
              title={`Cannot Delete ${deleteTarget.invoice_number}`}
              description="Linked financial records must be preserved."
              maxWidthClass="max-w-md"
            >
              <div className="space-y-4">
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[13px] leading-relaxed">
                  {warningText}
                </div>
                <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => { setDeleteTarget(null); setDeleteError(''); }}
                    className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled
                    className="px-4 py-2 text-[13px] font-semibold bg-rose-300 text-white rounded-lg cursor-not-allowed"
                  >
                    Confirm Delete
                  </button>
                </div>
              </div>
            </Dialog>
          );
        }
        return (
          <ConfirmDialog
            open={Boolean(deleteTarget)}
            onClose={() => { setDeleteTarget(null); setDeleteError(''); }}
            onConfirm={() => void handleConfirmDeleteInvoice()}
            title={deleteTarget ? `Delete Invoice ${deleteTarget.invoice_number}?` : 'Delete Invoice'}
            description="This action cannot be undone."
            message={
              deleteTarget
                ? `Are you sure you want to permanently delete unpaid invoice ${deleteTarget.invoice_number} (${formatCurrency(deleteTarget.total_amount, currency)}) for ${deleteTarget.customer_name || 'this customer'}?${
                    deleteTarget.order_number
                      ? ` Linked Job Order ${deleteTarget.order_number} and its production records will NOT be deleted.`
                      : ' Customer ledger balances will update automatically.'
                  }`
                : ''
            }
            confirmLabel="Confirm Delete"
            cancelLabel="Cancel"
            tone="danger"
            loading={deletingInvoice}
          />
        );
      })()}
    </div>
  );
}

/* ==================== PAYMENTS VIEW ==================== */
export function PaymentsView({ settings, onDataChanged, onToast, openAddTrigger = 0 }: CommonProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [payments, setPayments] = useState<Payment[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [allInvoices, setAllInvoices] = useState<Invoice[]>([]);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Payment | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Payment | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({
    customer_id: '', invoice_id: '', job_order_id: '' as string, payment_type: 'Payment' as 'Advance' | 'Payment',
    amount: '', method: 'Bank Transfer',
    reference_no: '', payment_date: new Date().toISOString().slice(0, 10), notes: '',
  });

  async function load() {
    try {
      const [pRes, cRes, iRes, mRes] = await Promise.all([
        apiFetch<{ payments: Payment[] }>('/api/payments'),
        apiFetch<{ customers: Customer[] }>('/api/customers'),
        apiFetch<{ invoices: Invoice[] }>('/api/invoices'),
        apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
      ]);
      setPayments(pRes.payments);
      setCustomers(cRes.customers);
      setAllInvoices(iRes.invoices.filter((i) => i.status !== 'Cancelled'));
      setMethods(mRes.methods.filter((m) => m.is_active !== 0));
      if (cRes.customers.length > 0 && !form.customer_id) {
        setForm((p) => ({
          ...p,
          customer_id: String(cRes.customers[0].id),
          method: mRes.methods[0]?.name || 'Cash',
        }));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load payments', 'error');
    }
  }

  function openAdd() {
    setEditing(null);
    setForm({
      customer_id: customers[0] ? String(customers[0].id) : '',
      invoice_id: '',
      job_order_id: '',
      payment_type: 'Payment',
      amount: '',
      method: methods[0]?.name || 'Cash',
      reference_no: '',
      payment_date: new Date().toISOString().slice(0, 10),
      notes: '',
    });
    setOpen(true);
  }

  function openEdit(p: Payment) {
    setEditing(p);
    setForm({
      customer_id: String(p.customer_id),
      invoice_id: p.invoice_id ? String(p.invoice_id) : '',
      job_order_id: p.job_order_id ? String(p.job_order_id) : '',
      payment_type: p.payment_type === 'Advance' ? 'Advance' : 'Payment',
      amount: String(p.amount),
      method: p.method || methods[0]?.name || 'Cash',
      reference_no: p.reference_no || '',
      payment_date: p.payment_date,
      notes: p.notes || '',
    });
    setOpen(true);
  }

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { if (openAddTrigger > 0) openAdd(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [openAddTrigger]);

  const filteredPayments = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return payments;
    return payments.filter(
      (p) =>
        p.receipt_number.toLowerCase().includes(q) ||
        (p.customer_name || '').toLowerCase().includes(q) ||
        (p.invoice_number || '').toLowerCase().includes(q) ||
        (p.order_number || '').toLowerCase().includes(q) ||
        p.method.toLowerCase().includes(q) ||
        (p.reference_no || '').toLowerCase().includes(q)
    );
  }, [payments, search]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload = {
        customer_id: Number(form.customer_id),
        invoice_id: form.invoice_id ? Number(form.invoice_id) : null,
        job_order_id: form.job_order_id ? Number(form.job_order_id) : null,
        payment_type: editing ? form.payment_type : undefined,
        amount: Number(form.amount),
        method: form.method,
        reference_no: form.reference_no,
        payment_date: form.payment_date,
        notes: form.notes,
      };
      if (editing) {
        await apiFetch(`/api/payments/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast(`Payment ${editing.receipt_number} updated and balances recalculated.`, 'success');
      } else {
        await apiFetch('/api/payments', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Payment receipt recorded and ledger updated.', 'success');
      }
      setOpen(false);
      setEditing(null);
      setForm((p) => ({ ...p, amount: '', reference_no: '', notes: '', invoice_id: '', job_order_id: '' }));
      await load();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save payment', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeletePayment() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/payments/${deleteTarget.id}`, { method: 'DELETE' });
      onToast(`Payment ${deleteTarget.receipt_number} deleted and balances recalculated.`, 'success');
      setDeleteTarget(null);
      await load();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete payment', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const invoicesForCustomer = allInvoices.filter(
    (i) =>
      String(i.customer_id) === form.customer_id &&
      (i.status !== 'Paid' || (editing && editing.invoice_id === i.id))
  );
  const methodOptions = methods.length > 0 ? methods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque', 'Online'];
  const editMethodOptions = form.method && !methodOptions.includes(form.method) ? [form.method, ...methodOptions] : methodOptions;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Payments Received</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">{payments.length} receipts posted · Supports advance, partial &amp; multiple payments</p>
        </div>
        <button type="button" onClick={openAdd} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit">
          <Plus className="w-4 h-4" /> Record Payment
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3.5">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by receipt #, customer, invoice #, method, or reference..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-5">Receipt #</th>
              <th className="py-2.5 px-4">Customer</th>
              <th className="py-2.5 px-4">Invoice</th>
              <th className="py-2.5 px-4">Method</th>
              <th className="py-2.5 px-4">Reference</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4 text-right">Amount</th>
              <th className="py-2.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {filteredPayments.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 px-5 text-center text-slate-500">
                  No payments recorded yet. Click <strong>Record Payment</strong> above to log a customer payment or advance.
                </td>
              </tr>
            ) : filteredPayments.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <td className="py-3 px-5 font-mono font-semibold text-[#1D4ED8] whitespace-nowrap">{p.receipt_number}</td>
                <td className="py-3 px-4 font-medium text-slate-900">{p.customer_name}</td>
                <td className="py-3 px-4 font-mono text-[12px] text-slate-600">
                  {p.invoice_number || (p.order_number ? `${p.payment_type || 'Advance'} · ${p.order_number}` : 'Advance / On Account')}
                </td>
                <td className="py-3 px-4">{p.method}</td>
                <td className="py-3 px-4 font-mono text-[12px] text-slate-500">{p.reference_no || '—'}</td>
                <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(p.payment_date, dateFormat)}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">{formatCurrency(p.amount, currency)}</td>
                <td className="py-3 px-5 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => printDocument({ kind: 'payment-receipt', payment: p, settings })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" /> Print
                    </button>
                    <button
                      type="button"
                      onClick={() => exportPaymentReceiptPDF(p, settings, false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(p)}
                      title="Edit payment receipt"
                      aria-label={`Edit payment ${p.receipt_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(p)}
                      title="Delete payment receipt"
                      aria-label={`Delete payment ${p.receipt_number}`}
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
        open={open}
        onClose={() => { setOpen(false); setEditing(null); }}
        title={editing ? `Edit Payment ${editing.receipt_number}` : 'Record Customer Payment'}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Customer *</label>
            <CustomerSearchDropdown
              id="payment-customer-select"
              customers={customers}
              value={form.customer_id}
              onChange={(val) => setForm({ ...form, customer_id: val, invoice_id: '', job_order_id: '' })}
            />
            {customers.length === 0 && (
              <p className="text-[11.5px] text-amber-700 mt-1">Add a customer first from <strong>Customers</strong>.</p>
            )}
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Link Invoice (optional)</label>
            <SearchableSelect
              value={form.invoice_id}
              onChange={(invId) => {
                const inv = invoicesForCustomer.find((x) => String(x.id) === invId);
                setForm({
                  ...form,
                  invoice_id: invId,
                  job_order_id: inv?.job_order_id ? String(inv.job_order_id) : '',
                  amount: !editing && inv ? String(Math.max(0, inv.total_amount - inv.paid_amount)) : form.amount,
                });
              }}
              ariaLabel="Link invoice"
              placeholder="Advance / General Account Payment"
              searchPlaceholder="Search invoice number..."
              emptyMessage="No invoices found"
              clearable
              options={[
                { value: '', label: 'Advance / General Account Payment' },
                ...invoicesForCustomer.map((i) => ({
                  value: String(i.id),
                  label: `${i.invoice_number} — ${i.status === 'Paid' ? 'Paid' : `Balance ${formatCurrency(Math.max(0, i.total_amount - i.paid_amount), currency)}`}`,
                  keywords: `${i.invoice_number} ${i.status}`,
                })),
              ]}
            />
            <p className="text-[11.5px] text-slate-500 mt-1">
              {editing
                ? 'Changing the amount or linked invoice automatically recalculates both old and new balances.'
                : 'Selecting an invoice auto-fills its remaining balance. Leave as Advance for an on-account payment.'}
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Amount ({currency}) *</label>
              <input required type="number" min={0.01} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Payment Method</label>
              <SearchableSelect
                value={form.method}
                onChange={(val) => setForm({ ...form, method: val })}
                ariaLabel="Payment method"
                placeholder="Select method"
                searchPlaceholder="Search methods..."
                options={editMethodOptions.map((m) => ({ value: m, label: m }))}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Payment Date *</label>
              <input required type="date" value={form.payment_date} onChange={(e) => setForm({ ...form, payment_date: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Reference / Cheque #</label>
              <input type="text" value={form.reference_no} onChange={(e) => setForm({ ...form, reference_no: e.target.value })} className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Notes</label>
            <input type="text" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => { setOpen(false); setEditing(null); }} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" disabled={saving} className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer">
              {saving ? 'Saving...' : editing ? 'Update Payment' : 'Record Receipt'}
            </button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeletePayment()}
        title="Delete Payment Receipt"
        description={deleteTarget ? `${deleteTarget.receipt_number} · ${deleteTarget.customer_name || ''}` : undefined}
        message={
          deleteTarget
            ? `Delete payment receipt ${deleteTarget.receipt_number} (${formatCurrency(deleteTarget.amount, currency)} via ${deleteTarget.method})? The customer's outstanding balance${deleteTarget.invoice_number ? `, invoice ${deleteTarget.invoice_number}` : ''}${deleteTarget.order_number ? `, and job order ${deleteTarget.order_number}` : ''} will recalculate automatically. This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete Payment"
        tone="danger"
        loading={deleting}
      />
    </div>
  );
}

/* ==================== CUSTOMER LEDGER VIEW ==================== */
export function CustomerLedgerView({ settings, onToast, onDataChanged }: Pick<CommonProps, 'settings' | 'onToast'> & { onDataChanged?: () => void }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [profile, setProfile] = useState<CustomerProfileData | null>(null);
  const [period, setPeriod] = useState<'all' | 'today' | 'week' | 'month' | 'custom'>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Adjustment dialog
  const [adjOpen, setAdjOpen] = useState(false);
  const [adjForm, setAdjForm] = useState({
    type: 'Debit' as 'Debit' | 'Credit',
    amount: '',
    adjustment_date: new Date().toISOString().slice(0, 10),
    reason: '',
  });

  useEffect(() => {
    apiFetch<{ customers: Customer[] }>('/api/customers')
      .then((res) => {
        setCustomers(res.customers);
        if (res.customers.length > 0) setSelectedId(String(res.customers[0].id));
      })
      .catch((err) => onToast(err instanceof Error ? err.message : 'Unable to load customers', 'error'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadProfile(id: string) {
    if (!id) return;
    const res = await apiFetch<CustomerProfileData>(`/api/customers/${id}/profile`);
    setProfile(res);
  }

  useEffect(() => {
    if (selectedId) void loadProfile(selectedId);
  }, [selectedId]);

  function applyPeriod(p: 'all' | 'today' | 'week' | 'month') {
    setPeriod(p);
    const range = startOfPeriod(p);
    setFromDate(range.from);
    setToDate(range.to);
  }

  const filteredLedger = useMemo(() => {
    if (!profile) return [];
    return profile.ledger.filter((row) => {
      if (fromDate && row.date < fromDate) return false;
      if (toDate && row.date > toDate) return false;
      return true;
    });
  }, [profile, fromDate, toDate]);

  async function handleSaveAdjustment(e: FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    try {
      await apiFetch(`/api/customers/${selectedId}/adjustments`, {
        method: 'POST',
        body: JSON.stringify({
          customer_id: Number(selectedId),
          type: adjForm.type,
          amount: Number(adjForm.amount),
          adjustment_date: adjForm.adjustment_date,
          reason: adjForm.reason.trim(),
        }),
      });
      setAdjOpen(false);
      setAdjForm({ type: 'Debit', amount: '', adjustment_date: new Date().toISOString().slice(0, 10), reason: '' });
      await loadProfile(selectedId);
      onDataChanged?.();
      onToast(`${adjForm.type} adjustment posted to ledger.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to post adjustment', 'error');
    }
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Customer Ledger</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">Authoritative running statement of job orders, invoices, payments, and adjustments</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {profile && (
            <>
              <button
                type="button"
                onClick={() => setAdjOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Scale className="w-4 h-4" /> Adjustment
              </button>
              <button
                type="button"
                onClick={() => exportCustomerLedgerExcel({ ...profile, ledger: filteredLedger }, currency)}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
              >
                <FileSpreadsheet className="w-4 h-4" /> Excel
              </button>
              <button
                type="button"
                onClick={() => printDocument({ kind: 'customer-ledger', profile: { ...profile, ledger: filteredLedger }, settings })}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4" /> Print
              </button>
              <button
                type="button"
                onClick={() => exportCustomerLedgerPDF({ ...profile, ledger: filteredLedger }, settings, false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" /> PDF
              </button>
            </>
          )}
        </div>
      </div>

      {/* Customer & Period Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SearchableSelect
            value={selectedId}
            onChange={setSelectedId}
            ariaLabel="Select customer account"
            placeholder={customers.length === 0 ? 'No customers yet' : 'Select customer account'}
            searchPlaceholder="Search name, ID, or phone..."
            emptyMessage="No customers found"
            disabled={customers.length === 0}
            className="min-w-[230px] w-full sm:w-[280px]"
            minDropdownWidth={280}
            options={customers.map((c) => ({
              value: String(c.id),
              label: `${c.customer_code} — ${c.name}`,
              sublabel: [c.customer_code, c.mobile].filter(Boolean).join(' · ') || undefined,
              keywords: `${c.customer_code} ${c.id} ${c.name} ${c.company_name || ''} ${c.mobile || ''} ${c.whatsapp || ''}`,
            }))}
          />
          <div className="flex flex-wrap gap-1.5">
            {([
              ['all', 'All Time'],
              ['today', 'Today'],
              ['week', 'This Week'],
              ['month', 'This Month'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyPeriod(key)}
                className={`px-3 py-1.5 text-[12.5px] font-medium rounded-lg cursor-pointer ${
                  period === key ? 'bg-[#1D4ED8] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 text-[12.5px]">
          <input type="date" value={fromDate} onChange={(e) => { setPeriod('custom'); setFromDate(e.target.value); }} className="px-2.5 py-1.5 border border-slate-200 rounded-lg" />
          <span className="text-slate-400">to</span>
          <input type="date" value={toDate} onChange={(e) => { setPeriod('custom'); setToDate(e.target.value); }} className="px-2.5 py-1.5 border border-slate-200 rounded-lg" />
        </div>
      </div>

      {profile && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: 'Opening Balance', val: profile.summary.opening_balance, color: 'text-slate-900' },
              { label: 'Total Sales (Invoiced)', val: profile.summary.total_sales, color: 'text-[#1D4ED8]' },
              { label: 'Total Received', val: profile.summary.total_payments, color: 'text-emerald-700' },
              { label: 'Net Adjustments (Dr−Cr)', val: (profile.summary.total_debit_adjustments || 0) - (profile.summary.total_credit_adjustments || 0), color: 'text-slate-800' },
              { label: 'Outstanding Balance', val: profile.summary.pending_balance, color: profile.summary.pending_balance > 0 ? 'text-amber-700' : 'text-emerald-700' },
            ].map((card) => (
              <div key={card.label} className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-[12px] text-slate-500">{card.label}</div>
                <div className={`text-[17px] font-bold font-mono tabular-nums mt-1 ${card.color}`}>
                  {formatCurrency(card.val, currency)}
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {filteredLedger.length === 0 ? (
              <div className="py-10 px-4 text-center text-[13px] text-slate-500">No ledger entries in this date range.</div>
            ) : (
            <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Date</th>
                  <th className="py-2.5 px-4">Ref #</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Description</th>
                  <th className="py-2.5 px-4 text-right">Debit</th>
                  <th className="py-2.5 px-4 text-right">Credit</th>
                  <th className="py-2.5 px-5 text-right">Running Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filteredLedger.map((row) => (
                    <tr key={row.id} className={row.is_memo ? 'bg-slate-50/50 text-slate-500' : 'hover:bg-slate-50'}>
                      <td className="py-3 px-5 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(row.date, dateFormat)}</td>
                      <td className="py-3 px-4 font-mono text-[12px] text-[#1D4ED8] whitespace-nowrap">{row.ref_number}</td>
                      <td className="py-3 px-4 whitespace-nowrap">{row.entry_type}{row.is_memo ? ' (Memo)' : ''}</td>
                      <td className="py-3 px-4">{row.description}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{row.debit > 0 ? formatCurrency(row.debit, currency) : '—'}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">{row.credit > 0 ? formatCurrency(row.credit, currency) : '—'}</td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">{formatCurrency(row.balance, currency)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            </div>
            )}
          </div>
        </>
      )}

      {/* Debit/Credit Adjustment Dialog */}
      <Dialog open={adjOpen} onClose={() => setAdjOpen(false)} title="Post Ledger Adjustment" description="Debit increases what the customer owes; Credit reduces their balance." maxWidthClass="max-w-md">
        <form onSubmit={handleSaveAdjustment} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Adjustment Type</label>
              <SearchableSelect
                value={adjForm.type}
                onChange={(val) => setAdjForm({ ...adjForm, type: val as 'Debit' | 'Credit' })}
                ariaLabel="Adjustment type"
                placeholder="Select type"
                searchPlaceholder="Search type..."
                options={[
                  { value: 'Debit', label: 'Debit (Increases Balance)' },
                  { value: 'Credit', label: 'Credit (Reduces Balance)' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Date</label>
              <input type="date" value={adjForm.adjustment_date} onChange={(e) => setAdjForm({ ...adjForm, adjustment_date: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Amount ({currency}) *</label>
            <input required type="number" min={1} step="0.01" value={adjForm.amount} onChange={(e) => setAdjForm({ ...adjForm, amount: e.target.value })} className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg" />
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Reason / Reference *</label>
            <textarea required rows={2} value={adjForm.reason} onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })} placeholder="e.g. Discount settlement, plate charge, return credit" className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setAdjOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Post Adjustment</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
