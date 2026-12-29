import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  History,
  Plus,
  Printer,
  RotateCw,
  Search,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { OfficialLogo } from './BrandMark';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import {
  calculateJobOrderTotal,
  calculateOrderFinancials,
  formatCurrency,
  formatDisplayDate,
} from '../lib/erpMath';
import { exportDeliveryDocumentPDF, exportJobOrderPDF, exportMachineSlipPDF } from '../lib/exports';
import { printDocument } from '../lib/print';
import type {
  CompanySettings,
  Customer,
  CustomProductionField,
  CustomProductionFieldType,
  JobOrder,
  JobOrderItem,
  JobOrderStatus,
  MachineSlip,
  MasterDataRecord,
  Payment,
  ProductionHistoryEntry,
} from '../types/erp';

export const JOB_ORDER_STATUSES: JobOrderStatus[] = [
  'Pending',
  'Assigned',
  'In Production',
  'On Hold',
  'Completed',
  'Ready for Delivery',
  'Delivered',
  'Cancelled',
];

const PRINTING_SIDES_OPTIONS = ['Single Side', 'Double Side', 'Work & Turn', 'Work & Tumble'];

const STANDARD_PRODUCTION_FIELDS = new Set<string>([
  'Custom Width',
  'Custom Height',
  'Paper Type',
  'Paper GSM',
  'Paper Size',
  'Printing Colours',
  'Printing Sides',
  'Machine',
  'Finishing',
  'Special Instructions',
]);

const NUMERIC_EXTRA_FIELDS = new Set<string>([
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'Bundle Quantity',
]);

const CUSTOM_FIELD_TYPE_OPTIONS: Array<{ value: CustomProductionFieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'date', label: 'Date' },
  { value: 'textarea', label: 'Textarea' },
];

const CUSTOM_FIELD_TYPE_LABELS: Record<CustomProductionFieldType, string> = {
  text: 'Text',
  number: 'Number',
  dropdown: 'Dropdown',
  date: 'Date',
  textarea: 'Textarea',
};

const PREDEFINED_PRODUCTION_FIELDS: readonly string[] = [
  'Custom Width',
  'Custom Height',
  'Paper Type',
  'Paper GSM',
  'Paper Size',
  'Printing Colours',
  'Printing Sides',
  'Machine',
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

function getSavedProductionFieldsForItem(item: JobOrderItem): string[] {
  const fields: string[] = [];
  if (item.custom_width?.trim()) fields.push('Custom Width');
  if (item.custom_height?.trim()) fields.push('Custom Height');
  if (item.paper_type?.trim()) fields.push('Paper Type');
  if (item.gsm?.trim()) fields.push('Paper GSM');
  if (item.paper_size?.trim()) fields.push('Paper Size');
  if (item.printing_colours?.trim()) fields.push('Printing Colours');
  if (item.printing_sides?.trim()) fields.push('Printing Sides');
  if (item.machine_id != null && item.machine_id > 0) fields.push('Machine');
  if (item.finishing?.trim()) fields.push('Finishing');
  if (item.special_instructions?.trim()) fields.push('Special Instructions');
  for (const extra of item.extra_fields || []) {
    if (extra.label && !fields.includes(extra.label)) {
      fields.push(extra.label);
    }
  }
  return fields;
}

function buildSpecsFromProduct(product: MasterDataRecord): {
  specPatch: Pick<
    JobOrderItem,
    | 'custom_width'
    | 'custom_height'
    | 'paper_type'
    | 'gsm'
    | 'paper_size'
    | 'printing_colours'
    | 'printing_sides'
    | 'machine_id'
    | 'finishing'
    | 'special_instructions'
    | 'extra_fields'
  >;
  activeFields: string[];
} {
  const specPatch: Pick<
    JobOrderItem,
    | 'custom_width'
    | 'custom_height'
    | 'paper_type'
    | 'gsm'
    | 'paper_size'
    | 'printing_colours'
    | 'printing_sides'
    | 'machine_id'
    | 'finishing'
    | 'special_instructions'
    | 'extra_fields'
  > = {
    custom_width: '',
    custom_height: '',
    paper_type: (product.default_paper_type || '').trim(),
    gsm: (product.default_gsm || '').trim(),
    paper_size: (product.default_paper_size || '').trim(),
    printing_colours: (product.default_colour || '').trim(),
    printing_sides: (product.default_printing_sides || '').trim(),
    machine_id: null,
    finishing: (product.default_finishing || '').trim(),
    special_instructions: '',
    extra_fields: [],
  };

  const activeFields: string[] = [];
  const pushUniqueField = (label: string) => {
    if (!activeFields.includes(label)) {
      activeFields.push(label);
    }
  };

  if (specPatch.paper_type) pushUniqueField('Paper Type');
  if (specPatch.gsm) pushUniqueField('Paper GSM');
  if (specPatch.paper_size) pushUniqueField('Paper Size');
  if (specPatch.printing_colours) pushUniqueField('Printing Colours');
  if (specPatch.printing_sides) pushUniqueField('Printing Sides');
  if (specPatch.finishing) pushUniqueField('Finishing');

  const extraList = Array.isArray(product.extra_fields) ? product.extra_fields : [];
  for (const extra of extraList) {
    const label = String(extra?.label || '').trim();
    const rawValue = String(extra?.value ?? '');
    if (!label || !rawValue.trim()) continue;

    switch (label) {
      case 'Custom Width':
        specPatch.custom_width = rawValue.trim();
        pushUniqueField('Custom Width');
        break;
      case 'Custom Height':
        specPatch.custom_height = rawValue.trim();
        pushUniqueField('Custom Height');
        break;
      case 'Special Instructions':
        specPatch.special_instructions = rawValue.trim();
        pushUniqueField('Special Instructions');
        break;
      case 'Paper Type':
        if (!specPatch.paper_type) specPatch.paper_type = rawValue.trim();
        pushUniqueField('Paper Type');
        break;
      case 'Paper GSM':
        if (!specPatch.gsm) specPatch.gsm = rawValue.trim();
        pushUniqueField('Paper GSM');
        break;
      case 'Paper Size':
        if (!specPatch.paper_size) specPatch.paper_size = rawValue.trim();
        pushUniqueField('Paper Size');
        break;
      case 'Printing Colours':
        if (!specPatch.printing_colours) specPatch.printing_colours = rawValue.trim();
        pushUniqueField('Printing Colours');
        break;
      case 'Printing Sides':
        if (!specPatch.printing_sides) specPatch.printing_sides = rawValue.trim();
        pushUniqueField('Printing Sides');
        break;
      case 'Finishing':
        if (!specPatch.finishing) specPatch.finishing = rawValue.trim();
        pushUniqueField('Finishing');
        break;
      default:
        if (
          !STANDARD_PRODUCTION_FIELDS.has(label) &&
          !(specPatch.extra_fields || []).some((f) => f.label === label)
        ) {
          specPatch.extra_fields = [...(specPatch.extra_fields || []), { label, value: rawValue }];
          pushUniqueField(label);
        }
        break;
    }
  }

  return { specPatch, activeFields };
}

const UNIT_GROUPS: Array<{ label: string; units: string[] }> = [
  {
    label: 'Printing Units',
    units: ['Pcs', 'Copies', 'Sheets', 'Pages', 'Sets', 'Books', 'Cards', 'Invitations'],
  },
  {
    label: 'Paper & Material Units',
    units: ['Ream', 'Bundle', 'Kg', 'Gram', 'Roll', 'Meter', 'Feet', 'Inch'],
  },
  {
    label: 'Packaging Units',
    units: ['Boxes', 'Packets', 'Dozen', 'Plates', 'Other'],
  },
];

const STANDARD_UNITS_MAP = new Map<string, string>(
  UNIT_GROUPS.flatMap((g) => g.units)
    .filter((u) => u !== 'Other')
    .map((u) => [u.toLowerCase(), u])
);

function normalizeUnitDisplay(unit?: string): string {
  const trimmed = (unit || '').trim();
  if (!trimmed) return 'Pcs';
  return STANDARD_UNITS_MAP.get(trimmed.toLowerCase()) || trimmed;
}

interface PrintingUnitDropdownProps {
  id: string;
  value: string;
  onChange: (nextUnit: string) => void;
}

function PrintingUnitDropdown({ id, value, onChange }: PrintingUnitDropdownProps) {
  const customInputRef = useRef<HTMLInputElement>(null);

  const trimmedVal = (value || '').trim();
  const matchedStandard = STANDARD_UNITS_MAP.get(trimmedVal.toLowerCase()) || null;
  const isCustomValue = trimmedVal.length > 0 && matchedStandard === null;

  const [customMode, setCustomMode] = useState(isCustomValue);

  useEffect(() => {
    if (isCustomValue) {
      setCustomMode(true);
    } else if (matchedStandard) {
      setCustomMode(false);
    }
  }, [isCustomValue, matchedStandard]);

  const unitOptions = useMemo(
    () =>
      UNIT_GROUPS.flatMap((group) =>
        group.units.map((u) => ({
          value: u,
          label: u === 'Other' ? 'Other (Custom)' : u,
          group: group.label,
        }))
      ),
    []
  );

  function handleSelectUnit(val: string) {
    if (val === 'Other') {
      setCustomMode(true);
      if (matchedStandard) {
        onChange('');
      }
      requestAnimationFrame(() => {
        customInputRef.current?.focus();
      });
      return;
    }
    const matched = STANDARD_UNITS_MAP.get(val.toLowerCase());
    if (matched) {
      setCustomMode(false);
      onChange(matched);
      return;
    }
    setCustomMode(true);
    onChange(val);
  }

  return (
    <div className="w-full space-y-1.5">
      <SearchableSelect
        id={id}
        compact
        value={customMode ? 'Other' : matchedStandard || trimmedVal || 'Pcs'}
        onChange={handleSelectUnit}
        options={unitOptions}
        placeholder="Select unit"
        searchPlaceholder="Search unit..."
        emptyMessage="No units found"
        ariaLabel="Unit"
        allowCustom
        customLabel={(q) => `Use "${q}" as custom unit`}
      />
      {customMode && (
        <input
          ref={customInputRef}
          type="text"
          maxLength={30}
          aria-label="Custom unit name"
          placeholder="Enter custom unit..."
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full px-2.5 py-1 text-[12px] bg-white border border-blue-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
        />
      )}
    </div>
  );
}

function createEmptyItem(): JobOrderItem {
  return {
    product_id: null,
    product_category: '',
    product_name: '',
    quantity: 1000,
    custom_width: '',
    custom_height: '',
    unit: 'Pcs',
    paper_type: '',
    gsm: '',
    paper_size: '',
    printing_colours: '',
    printing_sides: '',
    machine_id: null,
    finishing: '',
    special_instructions: '',
    extra_fields: [],
    unit_rate: 0,
    line_total: 0,
  };
}

interface CategoryProductDropdownProps {
  rowIndex: number;
  selectedCategory: string;
  selectedProductId: number | null | undefined;
  products: MasterDataRecord[];
  currency: string;
  onSelectProduct: (product: MasterDataRecord | null) => void;
}

function CategoryProductDropdown({
  rowIndex,
  selectedCategory,
  selectedProductId,
  products,
  currency,
  onSelectProduct,
}: CategoryProductDropdownProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(-1);
  const [dropdownRect, setDropdownRect] = useState<{
    top: number;
    left: number;
    width: number;
    flipUp: boolean;
  } | null>(null);

  const selectedProduct = useMemo(
    () => (selectedProductId ? products.find((p) => p.id === selectedProductId) || null : null),
    [products, selectedProductId]
  );

  // Strict category filtering: only show products belonging to the selected category
  const filteredProducts = useMemo(() => {
    const cat = selectedCategory.trim().toLowerCase();
    if (!cat) return [];
    const q = query.trim().toLowerCase();
    return products
      .filter((p) => (p.category_name || '').trim().toLowerCase() === cat)
      .filter((p) => {
        if (!q) return true;
        const meta = [p.name, p.code, p.default_paper_type, p.default_gsm, p.default_finishing]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return meta.includes(q);
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [products, selectedCategory, query]);

  const listId = `jo-product-options-${rowIndex}`;
  const displayValue = open
    ? query
    : selectedProduct
      ? selectedProduct.name
      : selectedCategory
        ? ''
        : '';

  // Reset search query whenever category or selected product changes
  useEffect(() => {
    setQuery('');
    setActiveIdx(-1);
  }, [selectedCategory, selectedProductId]);

  useEffect(() => {
    if (!open) return;
    function updatePosition() {
      const el = inputRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const spaceBelow = window.innerHeight - r.bottom;
      const flipUp = spaceBelow < 240 && r.top > 240;
      setDropdownRect({
        top: flipUp ? r.top - 4 : r.bottom + 4,
        left: r.left,
        width: Math.max(r.width, 260),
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
  }, [open, query, filteredProducts.length]);

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

  // Options list: index 0..n-1 = matching products, index n = Custom Product
  const totalOptions = filteredProducts.length + 1;

  function chooseOption(idx: number) {
    if (idx >= 0 && idx < filteredProducts.length) {
      onSelectProduct(filteredProducts[idx]);
    } else {
      onSelectProduct(null);
    }
    setOpen(false);
    setQuery('');
    setActiveIdx(-1);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        setOpen(true);
        setActiveIdx(0);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((prev) => (prev + 1) % totalOptions);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) => (prev <= 0 ? totalOptions - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeIdx >= 0 && activeIdx < totalOptions) {
      e.preventDefault();
      chooseOption(activeIdx);
    }
  }

  return (
    <div className="relative w-full">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`Search product for item ${rowIndex + 1}`}
        autoComplete="off"
        placeholder={
          selectedCategory
            ? 'Search product...'
            : 'Select category first...'
        }
        value={displayValue}
        onFocus={() => {
          setOpen(true);
          setQuery('');
          setActiveIdx(-1);
        }}
        onClick={() => {
          if (!open) {
            setOpen(true);
            setQuery('');
            setActiveIdx(-1);
          }
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActiveIdx(-1);
        }}
        onBlur={() => {
          setOpen(false);
          setQuery('');
          setActiveIdx(-1);
        }}
        onKeyDown={handleKeyDown}
        className="w-full min-w-0 pl-2.5 pr-8 py-1.5 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
      />
      <Search
        className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2"
        aria-hidden="true"
      />
      {open && dropdownRect && createPortal(
        <div
          id={listId}
          role="listbox"
          aria-label={`Product options for item ${rowIndex + 1}`}
          style={{
            position: 'fixed',
            top: dropdownRect.flipUp ? undefined : dropdownRect.top,
            bottom: dropdownRect.flipUp ? window.innerHeight - dropdownRect.top : undefined,
            left: dropdownRect.left,
            width: dropdownRect.width,
          }}
          className="z-[70] max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl divide-y divide-slate-100"
        >
          {!selectedCategory ? (
            <div className="px-3 py-2 text-[12px] text-slate-500">
              Select a <span className="font-medium text-slate-700">Product Category</span> first to browse category products, or pick Custom Product below.
            </div>
          ) : filteredProducts.length > 0 ? (
            filteredProducts.map((p, sIdx) => {
              const meta = [p.default_paper_type, p.default_gsm, p.default_finishing]
                .filter(Boolean)
                .join(' · ');
              const isActive = sIdx === activeIdx;
              const isSelected = selectedProductId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected={isActive || isSelected}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    chooseOption(sIdx);
                  }}
                  onMouseEnter={() => setActiveIdx(sIdx)}
                  className={`w-full text-left px-3 py-2 flex items-start justify-between gap-2 transition-colors cursor-pointer ${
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
            <div className="px-3 py-2 text-[12px] text-slate-500">
              {query.trim()
                ? `No products in "${selectedCategory}" match "${query.trim()}".`
                : `No saved products in "${selectedCategory}" yet.`}
            </div>
          )}
          <button
            type="button"
            role="option"
            aria-selected={activeIdx === filteredProducts.length || !selectedProductId}
            onMouseDown={(e) => {
              e.preventDefault();
              chooseOption(filteredProducts.length);
            }}
            onMouseEnter={() => setActiveIdx(filteredProducts.length)}
            className={`w-full text-left px-3 py-2 text-[12.5px] font-medium text-[#1D4ED8] transition-colors cursor-pointer ${
              activeIdx === filteredProducts.length ? 'bg-blue-50' : 'hover:bg-slate-50'
            }`}
          >
            + Custom Product
          </button>
        </div>,
        document.body
      )}
    </div>
  );
}

const QUICK_CUSTOMER_TYPES: Array<Customer['customer_type']> = [
  'Corporate',
  'Commercial',
  'Agency',
  'Educational',
  'Government',
  'Walk-in',
];

function normalizePhoneDigits(val: string): string {
  return val.replace(/\D/g, '');
}

interface CustomerSearchDropdownProps {
  customers: Customer[];
  selectedCustomerId: string;
  onSelectCustomer: (customerId: string) => void;
}

function CustomerSearchDropdown({
  customers,
  selectedCustomerId,
  onSelectCustomer,
}: CustomerSearchDropdownProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(-1);
  const [rect, setRect] = useState<{
    top: number;
    left: number;
    width: number;
    flipUp: boolean;
  } | null>(null);

  const selectedCustomer = useMemo(
    () => (selectedCustomerId ? customers.find((c) => String(c.id) === selectedCustomerId) || null : null),
    [customers, selectedCustomerId]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const qDigits = normalizePhoneDigits(q);
    return [...customers]
      .filter((c) => {
        if (!q) return true;
        const phoneDigits = normalizePhoneDigits(c.mobile || '');
        const waDigits = normalizePhoneDigits(c.whatsapp || '');
        return (
          c.name.toLowerCase().includes(q) ||
          (c.company_name || '').toLowerCase().includes(q) ||
          (c.customer_code || '').toLowerCase().includes(q) ||
          (c.mobile || '').toLowerCase().includes(q) ||
          (c.whatsapp || '').toLowerCase().includes(q) ||
          (qDigits.length >= 2 && (phoneDigits.includes(qDigits) || waDigits.includes(qDigits)))
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [customers, query]);

  useEffect(() => {
    if (!open) return;
    function updatePos() {
      const el = inputRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const spaceBelow = window.innerHeight - r.bottom;
      const flipUp = spaceBelow < 260 && r.top > 260;
      setRect({
        top: flipUp ? r.top - 4 : r.bottom + 4,
        left: r.left,
        width: Math.max(r.width, 300),
        flipUp,
      });
    }
    updatePos();
    window.addEventListener('scroll', updatePos, true);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('scroll', updatePos, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [open, query, filtered.length]);

  useEffect(() => {
    if (!open) return;
    const el = inputRef.current;
    if (!el) return;
    function onNativeKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setQuery('');
        setActiveIdx(-1);
        el?.blur();
      }
    }
    el.addEventListener('keydown', onNativeKeyDown);
    return () => el.removeEventListener('keydown', onNativeKeyDown);
  }, [open]);

  function selectItem(customer: Customer) {
    onSelectCustomer(String(customer.id));
    setOpen(false);
    setQuery('');
    setActiveIdx(-1);
    inputRef.current?.blur();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        setOpen(true);
        setActiveIdx(0);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) setActiveIdx((prev) => (prev + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) setActiveIdx((prev) => (prev <= 0 ? filtered.length - 1 : prev - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = activeIdx >= 0 ? filtered[activeIdx] : filtered[0];
      if (target) selectItem(target);
    }
  }

  const displayValue = open
    ? query
    : selectedCustomer
      ? `${selectedCustomer.name} — ${selectedCustomer.mobile}`
      : '';

  return (
    <div className="relative">
      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Search existing customer"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        value={displayValue}
        placeholder="Search existing customer by name or phone..."
        onFocus={() => {
          setQuery('');
          setOpen(true);
          setActiveIdx(-1);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActiveIdx(0);
        }}
        onBlur={() => {
          setOpen(false);
          setQuery('');
          setActiveIdx(-1);
        }}
        onKeyDown={handleKeyDown}
        className="w-full pl-8 pr-14 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
      />
      <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
        {selectedCustomer && !open && (
          <button
            type="button"
            tabIndex={-1}
            title="Clear selected customer"
            aria-label="Clear selected customer"
            onMouseDown={(e) => {
              e.preventDefault();
              onSelectCustomer('');
              setQuery('');
            }}
            className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          tabIndex={-1}
          aria-label="Toggle customer list"
          onMouseDown={(e) => {
            e.preventDefault();
            if (open) {
              setOpen(false);
              inputRef.current?.blur();
            } else {
              inputRef.current?.focus();
            }
          }}
          className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
        >
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {open && rect && createPortal(
        <div
          role="listbox"
          aria-label="Existing customers"
          style={{
            position: 'fixed',
            left: rect.left,
            width: rect.width,
            top: rect.flipUp ? undefined : rect.top,
            bottom: rect.flipUp ? window.innerHeight - rect.top : undefined,
          }}
          className="z-[70] max-h-64 overflow-y-auto erp-scroll bg-white border border-slate-200 rounded-lg shadow-xl divide-y divide-slate-100"
        >
          {filtered.length > 0 ? (
            filtered.map((c, idx) => {
              const isSelected = String(c.id) === selectedCustomerId;
              const isActive = idx === activeIdx;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected || isActive}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectItem(c);
                  }}
                  onMouseEnter={() => setActiveIdx(idx)}
                  className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isActive ? 'bg-blue-50' : isSelected ? 'bg-slate-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[12.5px] font-semibold text-slate-900 truncate">
                        {c.name}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">
                        {c.customer_code}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-slate-500 truncate mt-0.5">
                      {[c.company_name, c.address].filter(Boolean).join(' · ') || 'No company/address'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11.5px] font-mono text-slate-700 whitespace-nowrap">
                      {c.mobile}
                    </span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-[#1D4ED8]" />}
                  </div>
                </button>
              );
            })
          ) : (
            <div className="px-3 py-3 text-[12px] text-slate-500 text-center">
              {customers.length === 0
                ? 'No customers saved yet. Click "Add New Customer" above.'
                : `No customer matches "${query.trim()}". Try another name or phone number.`}
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

interface JobOrdersViewProps {
  settings: Partial<CompanySettings>;
  onDataChanged: () => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  openAddTrigger?: number;
  initialOrderId?: number | null;
  initialSlipId?: number | null;
  onClearDeepLink?: () => void;
  onOpenInvoice?: (invoiceId: number) => void;
}

export function JobOrdersView({
  settings,
  onDataChanged,
  onToast,
  openAddTrigger = 0,
  initialOrderId = null,
  initialSlipId = null,
  onClearDeepLink,
  onOpenInvoice,
}: JobOrdersViewProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const [orders, setOrders] = useState<JobOrder[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [productCategories, setProductCategories] = useState<MasterDataRecord[]>([]);
  const [products, setProducts] = useState<MasterDataRecord[]>([]);
  const [machines, setMachines] = useState<MasterDataRecord[]>([]);
  const [paperTypes, setPaperTypes] = useState<MasterDataRecord[]>([]);
  const [gsmOptions, setGsmOptions] = useState<MasterDataRecord[]>([]);
  const [paperSizes, setPaperSizes] = useState<MasterDataRecord[]>([]);
  const [colours, setColours] = useState<MasterDataRecord[]>([]);
  const [finishings, setFinishings] = useState<MasterDataRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [machineFilter, setMachineFilter] = useState<string>('all');

  // Create / Edit Order Dialog
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [formCustomerId, setFormCustomerId] = useState('');
  const [quickCustOpen, setQuickCustOpen] = useState(false);
  const [quickCustSaving, setQuickCustSaving] = useState(false);
  const [quickCustError, setQuickCustError] = useState('');
  const [quickCustForm, setQuickCustForm] = useState({
    name: '',
    company_name: '',
    mobile: '',
    whatsapp: '',
    address: '',
    customer_type: 'Commercial' as Customer['customer_type'],
    opening_balance: '0',
    notes: '',
  });
  const [formOrderDate, setFormOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [formDueDate, setFormDueDate] = useState(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  const [formPriority, setFormPriority] = useState<'Normal' | 'High' | 'Urgent'>('Normal');
  const [formStatus, setFormStatus] = useState<JobOrderStatus>('Pending');
  const [formDiscount, setFormDiscount] = useState('0');
  const [formAdvance, setFormAdvance] = useState('0');
  const [formNotes, setFormNotes] = useState('');
  const [formItems, setFormItems] = useState<JobOrderItem[]>([createEmptyItem()]);
  const [activeProductionFields, setActiveProductionFields] = useState<Record<number, string[]>>({});
  const productFetchSeqRef = useRef<Record<number, number>>({});
  const [addFieldItemIdx, setAddFieldItemIdx] = useState<number | null>(null);
  const [addFieldQuery, setAddFieldQuery] = useState('');
  const [selectedPredefinedField, setSelectedPredefinedField] = useState('');
  const addFieldOpen = addFieldItemIdx !== null;
  const [customProductionFields, setCustomProductionFields] = useState<CustomProductionField[]>([]);
  const [customFieldDialogOpen, setCustomFieldDialogOpen] = useState(false);
  const [editingCustomField, setEditingCustomField] = useState<CustomProductionField | null>(null);
  const [customFieldForm, setCustomFieldForm] = useState<{
    label: string;
    field_type: CustomProductionFieldType;
    placeholder: string;
    options: string[];
  }>({
    label: '',
    field_type: 'text',
    placeholder: '',
    options: [],
  });
  const [customOptionInput, setCustomOptionInput] = useState('');
  const [customFieldError, setCustomFieldError] = useState('');
  const [savingCustomField, setSavingCustomField] = useState(false);
  const [deleteCustomFieldTarget, setDeleteCustomFieldTarget] = useState<CustomProductionField | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);

  // Order Detail Dialog
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<'items' | 'history' | 'slips'>('items');
  const [detailOrder, setDetailOrder] = useState<JobOrder | null>(null);
  const [detailItems, setDetailItems] = useState<JobOrderItem[]>([]);
  const [detailHistory, setDetailHistory] = useState<ProductionHistoryEntry[]>([]);
  const [detailSlips, setDetailSlips] = useState<MachineSlip[]>([]);
  const [detailPayments, setDetailPayments] = useState<Payment[]>([]);
  const [statusNote, setStatusNote] = useState('');
  const [statusTarget, setStatusTarget] = useState<JobOrderStatus>('Pending');

  // Send to Machine Dialog
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignOrder, setAssignOrder] = useState<JobOrder | null>(null);
  const [assignMachineId, setAssignMachineId] = useState('');
  const [assignOperator, setAssignOperator] = useState('');
  const [assignDate, setAssignDate] = useState(new Date().toISOString().slice(0, 10));
  const [assignStatus, setAssignStatus] = useState<JobOrderStatus>('Assigned');
  const [assignNotes, setAssignNotes] = useState('');
  const [assigning, setAssigning] = useState(false);

  // Strictly Production-Only Machine Slip Preview Dialog
  const [slipPreview, setSlipPreview] = useState<MachineSlip | null>(null);

  // Create Invoice from Job Order Dialog
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [invoiceSourceOrder, setInvoiceSourceOrder] = useState<JobOrder | null>(null);
  const [invDate, setInvDate] = useState(new Date().toISOString().slice(0, 10));
  const [invDueDate, setInvDueDate] = useState(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  const [invDiscount, setInvDiscount] = useState('0');
  const [invTax, setInvTax] = useState('0');
  const [invNotes, setInvNotes] = useState('');
  const [invItems, setInvItems] = useState<Array<{
    product_id: number | null;
    product_name: string;
    description: string;
    quantity: number;
    unit: string;
    unit_rate: number;
  }>>([]);
  const [creatingInvoice, setCreatingInvoice] = useState(false);

  async function loadLookups() {
    try {
      const [cRes, catRes, pRes, mRes, ptRes, gRes, psRes, colRes, finRes, cfRes] = await Promise.all([
        apiFetch<{ customers: Customer[] }>('/api/customers'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/product_categories'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/products'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/machines'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/paper_types'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/gsm_options'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/paper_sizes'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/printing_colours'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/finishing_options'),
        apiFetch<{ fields: CustomProductionField[] }>('/api/production-fields'),
      ]);
      setCustomers(cRes.customers);
      setProductCategories(catRes.items.filter((x) => x.is_active !== 0));
      setProducts(pRes.items.filter((x) => x.is_active !== 0));
      setMachines(mRes.items.filter((x) => x.is_active !== 0));
      setPaperTypes(ptRes.items);
      setGsmOptions(gRes.items);
      setPaperSizes(psRes.items);
      setColours(colRes.items);
      setFinishings(finRes.items);
      setCustomProductionFields(cfRes.fields || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load job order options', 'error');
    }
  }

  function openCreateCustomField() {
    setEditingCustomField(null);
    setCustomFieldForm({
      label: '',
      field_type: 'text',
      placeholder: '',
      options: [],
    });
    setCustomOptionInput('');
    setCustomFieldError('');
    setCustomFieldDialogOpen(true);
  }

  function openEditCustomField(field: CustomProductionField) {
    setEditingCustomField(field);
    setCustomFieldForm({
      label: field.label,
      field_type: field.field_type,
      placeholder: field.placeholder || '',
      options: [...(field.options || [])],
    });
    setCustomOptionInput('');
    setCustomFieldError('');
    setCustomFieldDialogOpen(true);
  }

  function handleAddCustomOption() {
    const opt = customOptionInput.trim();
    if (!opt) return;
    if (customFieldForm.options.some((o) => o.toLowerCase() === opt.toLowerCase())) {
      setCustomFieldError('This dropdown option has already been added.');
      return;
    }
    setCustomFieldError('');
    setCustomFieldForm((prev) => ({ ...prev, options: [...prev.options, opt] }));
    setCustomOptionInput('');
  }

  function handleRemoveCustomOption(opt: string) {
    setCustomFieldForm((prev) => ({
      ...prev,
      options: prev.options.filter((o) => o !== opt),
    }));
  }

  async function handleSaveCustomField(e: FormEvent) {
    e.preventDefault();
    const label = customFieldForm.label.trim();
    if (!label) {
      setCustomFieldError('Field name is required.');
      return;
    }
    const lowerLabel = label.toLowerCase();
    if (PREDEFINED_PRODUCTION_FIELDS.some((name) => name.toLowerCase() === lowerLabel)) {
      setCustomFieldError('A predefined field with this name already exists.');
      return;
    }
    if (
      customProductionFields.some(
        (cf) => cf.label.toLowerCase() === lowerLabel && cf.id !== editingCustomField?.id
      )
    ) {
      setCustomFieldError('A custom field with this name already exists.');
      return;
    }
    if (customFieldForm.field_type === 'dropdown' && customFieldForm.options.length === 0) {
      setCustomFieldError('Please add at least one option for a Dropdown field.');
      return;
    }

    setSavingCustomField(true);
    setCustomFieldError('');
    try {
      const payload = {
        label,
        field_type: customFieldForm.field_type,
        placeholder: customFieldForm.placeholder.trim(),
        options: customFieldForm.field_type === 'dropdown' ? customFieldForm.options : [],
      };
      if (editingCustomField) {
        const res = await apiFetch<{ field: CustomProductionField }>(
          `/api/production-fields/${editingCustomField.id}`,
          { method: 'PUT', body: JSON.stringify(payload) }
        );
        setCustomProductionFields((prev) =>
          prev
            .map((cf) => (cf.id === res.field.id ? res.field : cf))
            .sort((a, b) => a.label.localeCompare(b.label))
        );
        if (selectedPredefinedField.toLowerCase() === editingCustomField.label.toLowerCase()) {
          setSelectedPredefinedField(res.field.label);
        }
        setCustomFieldDialogOpen(false);
        setEditingCustomField(null);
        onToast(`Custom field "${res.field.label}" updated.`, 'success');
      } else {
        const res = await apiFetch<{ field: CustomProductionField }>('/api/production-fields', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setCustomProductionFields((prev) =>
          [...prev, res.field].sort((a, b) => a.label.localeCompare(b.label))
        );
        // Immediately add the newly created field to the current Job Order item
        if (addFieldItemIdx !== null) {
          const targetIdx = addFieldItemIdx;
          const targetItem = formItems[targetIdx];
          setActiveProductionFields((prev) => {
            const existing = prev[targetIdx] || [];
            if (existing.some((f) => f.toLowerCase() === res.field.label.toLowerCase())) {
              return prev;
            }
            return { ...prev, [targetIdx]: [...existing, res.field.label] };
          });
          if (targetItem) {
            const existingExtras = targetItem.extra_fields || [];
            if (!existingExtras.some((f) => f.label.toLowerCase() === res.field.label.toLowerCase())) {
              updateItemField(targetIdx, 'extra_fields', [
                ...existingExtras,
                { label: res.field.label, value: '' },
              ]);
            }
          }
          setAddFieldItemIdx(null);
          setAddFieldQuery('');
          setSelectedPredefinedField('');
        }
        setCustomFieldDialogOpen(false);
        setEditingCustomField(null);
        onToast(`Custom field "${res.field.label}" created and added.`, 'success');
      }
    } catch (err) {
      setCustomFieldError(err instanceof Error ? err.message : 'Failed to save custom field.');
    } finally {
      setSavingCustomField(false);
    }
  }

  async function handleConfirmDeleteCustomField() {
    if (!deleteCustomFieldTarget) return;
    const target = deleteCustomFieldTarget;
    try {
      await apiFetch(`/api/production-fields/${target.id}`, { method: 'DELETE' });
      setCustomProductionFields((prev) => prev.filter((cf) => cf.id !== target.id));
      if (selectedPredefinedField.toLowerCase() === target.label.toLowerCase()) {
        setSelectedPredefinedField('');
      }
      setDeleteCustomFieldTarget(null);
      onToast(
        `Removed "${target.label}" from field library. Existing Job Order values were kept.`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete custom field', 'error');
    }
  }

  async function loadOrders() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (machineFilter !== 'all') params.set('machine_id', machineFilter);
      const res = await apiFetch<{ job_orders: JobOrder[] }>(`/api/job-orders?${params.toString()}`);
      setOrders(res.job_orders);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load job orders', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadLookups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadOrders(), 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, statusFilter, machineFilter]);

  useEffect(() => {
    if (openAddTrigger > 0) openCreateDialog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAddTrigger]);

  useEffect(() => {
    if (initialOrderId) {
      void openOrderDetail(initialOrderId);
      onClearDeepLink?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrderId]);

  useEffect(() => {
    if (initialSlipId) {
      void apiFetch<{ slip: MachineSlip }>(`/api/machine-slips/${initialSlipId}`)
        .then((r) => setSlipPreview(r.slip))
        .catch((err) => onToast(err instanceof Error ? err.message : 'Slip not found', 'error'));
      onClearDeepLink?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSlipId]);

  const selectedCustomerObj = useMemo(
    () => customers.find((c) => String(c.id) === formCustomerId) || null,
    [customers, formCustomerId]
  );

  const duplicateCustomerMatch = useMemo(() => {
    const mobileDigits = normalizePhoneDigits(quickCustForm.mobile);
    const nameLower = quickCustForm.name.trim().toLowerCase();
    if (!nameLower && mobileDigits.length < 6) return null;
    return (
      customers.find((c) => {
        const cDigits = normalizePhoneDigits(c.mobile || '');
        const phoneMatch = mobileDigits.length >= 6 && cDigits === mobileDigits;
        const nameMatch = nameLower.length >= 2 && c.name.trim().toLowerCase() === nameLower;
        return phoneMatch || (nameMatch && !mobileDigits) || (phoneMatch && nameMatch);
      }) || null
    );
  }, [customers, quickCustForm.mobile, quickCustForm.name]);

  const editorTotals = useMemo(() => {
    return calculateOrderFinancials(
      formItems.map((it) => ({ quantity: Number(it.quantity) || 0, unit_rate: Number(it.unit_rate) || 0 })),
      Number(formDiscount) || 0,
      Number(formAdvance) || 0
    );
  }, [formItems, formDiscount, formAdvance]);

  function openQuickCustomerModal() {
    setQuickCustError('');
    setQuickCustForm({
      name: '',
      company_name: '',
      mobile: '',
      whatsapp: '',
      address: '',
      customer_type: 'Commercial',
      opening_balance: '0',
      notes: '',
    });
    setQuickCustOpen(true);
  }

  function handleUseExistingCustomer(customer: Customer) {
    setFormCustomerId(String(customer.id));
    setQuickCustOpen(false);
    setQuickCustError('');
    onToast(`Selected existing customer "${customer.name}".`, 'success');
  }

  async function handleSaveQuickCustomer(e: FormEvent) {
    e.preventDefault();
    setQuickCustError('');

    const nameTrim = quickCustForm.name.trim();
    const mobileTrim = quickCustForm.mobile.trim();
    if (nameTrim.length < 2) {
      setQuickCustError('Customer name is required.');
      return;
    }
    if (normalizePhoneDigits(mobileTrim).length < 6) {
      setQuickCustError('Please enter a valid phone/mobile number.');
      return;
    }

    // Prevent accidental exact duplicate creation
    if (duplicateCustomerMatch) {
      const samePhone =
        normalizePhoneDigits(duplicateCustomerMatch.mobile || '') === normalizePhoneDigits(mobileTrim);
      const sameName = duplicateCustomerMatch.name.trim().toLowerCase() === nameTrim.toLowerCase();
      if (samePhone && sameName) {
        setQuickCustError(
          `A customer with the same name and phone already exists (${duplicateCustomerMatch.customer_code} — ${duplicateCustomerMatch.name}). Click "Use Existing Customer" below instead.`
        );
        return;
      }
    }

    setQuickCustSaving(true);
    try {
      const res = await apiFetch<{ customer: Customer }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          name: nameTrim,
          company_name: quickCustForm.company_name.trim(),
          mobile: mobileTrim,
          whatsapp: quickCustForm.whatsapp.trim() || mobileTrim,
          address: quickCustForm.address.trim(),
          customer_type: quickCustForm.customer_type,
          opening_balance: Number(quickCustForm.opening_balance) || 0,
          notes: quickCustForm.notes.trim(),
          registration_date: new Date().toISOString().slice(0, 10),
          is_active: 1,
        }),
      });
      const created = res.customer;
      setCustomers((prev) =>
        [...prev.filter((c) => c.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name))
      );
      setFormCustomerId(String(created.id));
      setQuickCustOpen(false);
      onDataChanged();
      onToast(`Added and selected "${created.name}".`, 'success');
    } catch (err) {
      setQuickCustError(err instanceof Error ? err.message : 'Unable to save customer.');
    } finally {
      setQuickCustSaving(false);
    }
  }

  function openCreateDialog() {
    setEditingOrderId(null);
    setFormCustomerId('');
    setFormOrderDate(new Date().toISOString().slice(0, 10));
    setFormDueDate(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    setFormPriority('Normal');
    setFormStatus('Pending');
    setFormDiscount('0');
    setFormAdvance('0');
    setFormNotes('');
    setFormItems([createEmptyItem()]);
    setActiveProductionFields({});
    productFetchSeqRef.current = {};
    setEditorOpen(true);
  }

  async function openEditDialog(orderId: number) {
    try {
      const res = await apiFetch<{ job_order: JobOrder; items: JobOrderItem[] }>(`/api/job-orders/${orderId}`);
      const jo = res.job_order;
      setEditingOrderId(jo.id);
      setFormCustomerId(String(jo.customer_id));
      setFormOrderDate(jo.order_date);
      setFormDueDate(jo.due_date);
      setFormPriority(jo.priority);
      setFormStatus(jo.status);
      setFormDiscount(String(jo.discount_amount ?? 0));
      setFormAdvance(String(jo.advance_received ?? 0));
      setFormNotes(jo.notes || '');
      const loadedItems: JobOrderItem[] =
        res.items.length > 0
          ? res.items.map((it) => ({
              ...it,
              extra_fields: Array.isArray(it.extra_fields) ? it.extra_fields : [],
            }))
          : [
              {
                ...createEmptyItem(),
                product_id: jo.product_id,
                product_category: jo.product_category || '',
                product_name: jo.product_name,
                quantity: jo.quantity,
                custom_width: jo.custom_width || '',
                custom_height: jo.custom_height || '',
                unit: jo.unit || 'pcs',
                paper_type: jo.paper_type,
                gsm: jo.gsm,
                paper_size: jo.paper_size,
                printing_colours: jo.colour,
                printing_sides: jo.printing_sides || '',
                machine_id: jo.machine_id ?? null,
                finishing: jo.finishing,
                unit_rate: jo.unit_price,
                line_total: jo.total_amount,
              },
            ];
      const nextActiveFields: Record<number, string[]> = {};
      loadedItems.forEach((it, i) => {
        const saved = getSavedProductionFieldsForItem(it);
        if (saved.length > 0) {
          nextActiveFields[i] = saved;
        }
      });
      setFormItems(loadedItems);
      setActiveProductionFields(nextActiveFields);
      productFetchSeqRef.current = {};
      setEditorOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load order for editing', 'error');
    }
  }

  async function openOrderDetail(orderId: number, tab: 'items' | 'history' | 'slips' = 'items') {
    try {
      const res = await apiFetch<{
        job_order: JobOrder;
        items: JobOrderItem[];
        history: ProductionHistoryEntry[];
        slips: MachineSlip[];
        payments?: Payment[];
      }>(`/api/job-orders/${orderId}`);
      setDetailOrder(res.job_order);
      setDetailItems(res.items);
      setDetailHistory(res.history);
      setDetailSlips(res.slips);
      setDetailPayments(res.payments || []);
      setStatusTarget(res.job_order.status);
      setStatusNote('');
      setDetailTab(tab);
      setDetailOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load job order details', 'error');
    }
  }

  function handleSelectCategory(idx: number, categoryName: string) {
    productFetchSeqRef.current[idx] = (productFetchSeqRef.current[idx] || 0) + 1;
    let didReset = false;
    setFormItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        if (row.product_category === categoryName) return row;
        didReset = true;
        return {
          ...row,
          product_category: categoryName,
          product_id: null,
          product_name: '',
          custom_width: '',
          custom_height: '',
          paper_type: '',
          gsm: '',
          paper_size: '',
          printing_colours: '',
          printing_sides: '',
          machine_id: null,
          finishing: '',
          special_instructions: '',
          extra_fields: [],
          unit_rate: 0,
          line_total: 0,
        };
      })
    );
    if (didReset) {
      setActiveProductionFields((prev) => ({ ...prev, [idx]: [] }));
    }
  }

  function applyProductToItem(idx: number, prod: MasterDataRecord) {
    const { specPatch, activeFields } = buildSpecsFromProduct(prod);
    setFormItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const rate = Number(prod.base_rate ?? row.unit_rate ?? 0);
        return {
          ...row,
          ...specPatch,
          product_id: prod.id,
          product_category: prod.category_name || row.product_category,
          product_name: prod.name,
          unit: prod.unit || 'pcs',
          unit_rate: rate,
          line_total: calculateJobOrderTotal(row.quantity, rate),
        };
      })
    );
    setActiveProductionFields((prev) => ({
      ...prev,
      [idx]: activeFields,
    }));
  }

  function handleSelectProduct(idx: number, prod: MasterDataRecord | null) {
    const reqSeq = (productFetchSeqRef.current[idx] || 0) + 1;
    productFetchSeqRef.current[idx] = reqSeq;

    if (!prod) {
      setFormItems((prev) =>
        prev.map((row, i) => {
          if (i !== idx) return row;
          return {
            ...row,
            product_id: null,
            custom_width: '',
            custom_height: '',
            paper_type: '',
            gsm: '',
            paper_size: '',
            printing_colours: '',
            printing_sides: '',
            machine_id: null,
            finishing: '',
            special_instructions: '',
            extra_fields: [],
          };
        })
      );
      setActiveProductionFields((prev) => ({
        ...prev,
        [idx]: [],
      }));
      return;
    }

    // Apply immediately from loaded product data for snappy feedback
    applyProductToItem(idx, prod);

    // Fetch latest saved product specifications directly from the database by ID
    void apiFetch<{ product: MasterDataRecord }>(`/api/products/${prod.id}`)
      .then((res) => {
        if (productFetchSeqRef.current[idx] !== reqSeq) return;
        if (!res?.product || res.product.id !== prod.id) return;
        applyProductToItem(idx, res.product);
        setProducts((prev) =>
          prev.map((p) => (p.id === res.product.id ? { ...p, ...res.product } : p))
        );
      })
      .catch(() => {
        // Keep the already-applied cached product specs if the refresh request fails transiently
      });
  }

  function updateItemField<K extends keyof JobOrderItem>(idx: number, key: K, val: JobOrderItem[K]) {
    setFormItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, [key]: val };
        if (key === 'quantity' || key === 'unit_rate') {
          next.line_total = calculateJobOrderTotal(Number(next.quantity) || 0, Number(next.unit_rate) || 0);
        }
        return next;
      })
    );
  }

  function removeProductionField(idx: number, fieldLabel: string) {
    setActiveProductionFields((prev) => ({
      ...prev,
      [idx]: (prev[idx] || []).filter((f) => f !== fieldLabel),
    }));
    setFormItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        switch (fieldLabel) {
          case 'Custom Width':
            return { ...row, custom_width: '' };
          case 'Custom Height':
            return { ...row, custom_height: '' };
          case 'Paper Type':
            return { ...row, paper_type: '' };
          case 'Paper GSM':
            return { ...row, gsm: '' };
          case 'Paper Size':
            return { ...row, paper_size: '' };
          case 'Printing Colours':
            return { ...row, printing_colours: '' };
          case 'Printing Sides':
            return { ...row, printing_sides: '' };
          case 'Machine':
            return { ...row, machine_id: null };
          case 'Finishing':
            return { ...row, finishing: '' };
          case 'Special Instructions':
            return { ...row, special_instructions: '' };
          default:
            return {
              ...row,
              extra_fields: (row.extra_fields || []).filter((f) => f.label !== fieldLabel),
            };
        }
      })
    );
  }

  async function handleSaveOrder(e: FormEvent) {
    e.preventDefault();
    if (!formCustomerId) {
      onToast('Please select a customer.', 'error');
      return;
    }
    const validItems = formItems.map((it) => ({
      product_id: it.product_id || null,
      product_category: it.product_category || '',
      product_name: it.product_name.trim(),
      quantity: Number(it.quantity) || 1,
      custom_width: it.custom_width || '',
      custom_height: it.custom_height || '',
      unit: it.unit || 'pcs',
      paper_type: it.paper_type || '',
      gsm: it.gsm || '',
      paper_size: it.paper_size || '',
      printing_colours: it.printing_colours || '',
      printing_sides: it.printing_sides || '',
      machine_id: it.machine_id || null,
      finishing: it.finishing || '',
      special_instructions: it.special_instructions || '',
      extra_fields: (it.extra_fields || []).map((f) => ({ label: f.label, value: f.value || '' })),
      unit_rate: Number(it.unit_rate) || 0,
    }));
    if (validItems.some((it) => it.product_name.length < 2)) {
      onToast('Every job item must have a product name.', 'error');
      return;
    }

    setSavingOrder(true);
    try {
      const payload = {
        customer_id: Number(formCustomerId),
        order_date: formOrderDate,
        due_date: formDueDate,
        status: formStatus,
        priority: formPriority,
        discount_amount: Number(formDiscount) || 0,
        advance_received: Number(formAdvance) || 0,
        notes: formNotes.trim(),
        items: validItems,
      };
      if (editingOrderId) {
        await apiFetch(`/api/job-orders/${editingOrderId}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Job order updated successfully.', 'success');
      } else {
        await apiFetch('/api/job-orders', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Job order created successfully.', 'success');
      }
      setEditorOpen(false);
      await loadOrders();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save job order', 'error');
    } finally {
      setSavingOrder(false);
    }
  }

  async function handleQuickStatus(id: number, status: JobOrderStatus, notes = '') {
    try {
      await apiFetch(`/api/job-orders/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, notes }),
      });
      await loadOrders();
      onDataChanged();
      if (detailOpen && detailOrder?.id === id) {
        await openOrderDetail(id, detailTab);
      }
      onToast(`Order status updated to ${status}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update status', 'error');
    }
  }

  function openAssignMachine(order: JobOrder) {
    setAssignOrder(order);
    const defaultMachine = order.machine_id
      ? machines.find((m) => m.id === order.machine_id)
      : machines[0];
    setAssignMachineId(defaultMachine ? String(defaultMachine.id) : '');
    setAssignOperator(order.assigned_operator || defaultMachine?.assigned_operator || '');
    setAssignDate(new Date().toISOString().slice(0, 10));
    setAssignStatus(order.status === 'Pending' ? 'Assigned' : order.status);
    setAssignNotes(order.notes || '');
    setAssignOpen(true);
  }

  async function handleAssignMachineSubmit(e: FormEvent) {
    e.preventDefault();
    if (!assignOrder || !assignMachineId) {
      onToast('Please choose a machine.', 'error');
      return;
    }
    setAssigning(true);
    try {
      const res = await apiFetch<{ slip: MachineSlip }>(`/api/job-orders/${assignOrder.id}/assign-machine`, {
        method: 'POST',
        body: JSON.stringify({
          machine_id: Number(assignMachineId),
          operator_name: assignOperator.trim(),
          production_notes: assignNotes.trim(),
          new_status: assignStatus,
          slip_date: assignDate,
        }),
      });
      setAssignOpen(false);
      await loadOrders();
      onDataChanged();
      setSlipPreview(res.slip);
      onToast(`Sent to machine. Production slip ${res.slip.slip_number} generated.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to assign machine', 'error');
    } finally {
      setAssigning(false);
    }
  }

  async function handlePrintLatestSlip(order: JobOrder) {
    try {
      const res = await apiFetch<{ slips: MachineSlip[] }>(`/api/job-orders/${order.id}`);
      if (res.slips.length === 0) {
        openAssignMachine(order);
        onToast('Assign a machine first to generate a production slip.', 'success');
        return;
      }
      setSlipPreview(res.slips[0]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load production slip', 'error');
    }
  }

  async function handleReprintSlip(slip: MachineSlip) {
    try {
      const res = await apiFetch<{ slip: MachineSlip }>(`/api/machine-slips/${slip.id}/reprint`, { method: 'POST' });
      setSlipPreview(res.slip);
      printDocument({ kind: 'machine-slip', slip: res.slip, settings });
      onToast(`Reprinted ${res.slip.slip_number} (count: ${res.slip.reprint_count}).`, 'success');
      if (detailOpen && detailOrder) {
        await openOrderDetail(detailOrder.id, 'slips');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to reprint slip', 'error');
    }
  }

  async function openCreateInvoiceModal(order: JobOrder) {
    if (order.invoice_number) {
      onToast(`Invoice ${order.invoice_number} already exists for ${order.order_number}.`, 'error');
      return;
    }
    try {
      const res = await apiFetch<{ job_order: JobOrder; items: JobOrderItem[] }>(`/api/job-orders/${order.id}`);
      setInvoiceSourceOrder(res.job_order);
      setInvDate(new Date().toISOString().slice(0, 10));
      setInvDueDate(new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
      setInvDiscount(String(res.job_order.discount_amount ?? 0));
      setInvTax('0');
      setInvNotes(`Billed from Job Order ${res.job_order.order_number}`);
      setInvItems(
        res.items.map((it) => ({
          product_id: it.product_id || null,
          product_name: it.product_name,
          description: [it.paper_type, it.gsm, it.paper_size, it.finishing].filter(Boolean).join(' · '),
          quantity: it.quantity,
          unit: it.unit || 'pcs',
          unit_rate: it.unit_rate,
        }))
      );
      setInvoiceModalOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to prepare invoice data', 'error');
    }
  }

  async function handleCreateInvoiceSubmit(e: FormEvent) {
    e.preventDefault();
    if (!invoiceSourceOrder) return;
    setCreatingInvoice(true);
    try {
      const res = await apiFetch<{ invoice: { id: number; invoice_number: string } }>(
        `/api/job-orders/${invoiceSourceOrder.id}/create-invoice`,
        {
          method: 'POST',
          body: JSON.stringify({
            invoice_date: invDate,
            due_date: invDueDate,
            discount_amount: Number(invDiscount) || 0,
            tax_amount: Number(invTax) || 0,
            notes: invNotes.trim(),
            items: invItems,
          }),
        }
      );
      setInvoiceModalOpen(false);
      await loadOrders();
      onDataChanged();
      onToast(`Invoice ${res.invoice.invoice_number} created and posted to ledger.`, 'success');
      if (onOpenInvoice) onOpenInvoice(res.invoice.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create invoice', 'error');
    } finally {
      setCreatingInvoice(false);
    }
  }

  const invSubtotal = invItems.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0);
  const invGrandTotal = Math.max(0, invSubtotal + (Number(invTax) || 0) - (Number(invDiscount) || 0));

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Job Orders</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            {orders.length} orders · Customer → Job Order → Machine Production → Invoice → Payment → Ledger
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateDialog}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit"
        >
          <Plus className="w-4 h-4" /> New Job Order
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col md:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by JO#, customer, product, paper, or machine..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap sm:flex-nowrap gap-2">
          <SearchableSelect
            value={statusFilter}
            onChange={setStatusFilter}
            ariaLabel="Filter by status"
            placeholder="All Statuses"
            searchPlaceholder="Search status..."
            clearable
            clearValue="all"
            className="w-full sm:w-[170px] shrink-0"
            options={[
              { value: 'all', label: 'All Statuses' },
              ...JOB_ORDER_STATUSES.map((s) => ({ value: s, label: s })),
            ]}
          />
          <SearchableSelect
            value={machineFilter}
            onChange={setMachineFilter}
            ariaLabel="Filter by machine"
            placeholder="All Machines"
            searchPlaceholder="Search machines..."
            clearable
            clearValue="all"
            className="w-full sm:w-[180px] shrink-0"
            options={[
              { value: 'all', label: 'All Machines' },
              ...machines.map((m) => ({
                value: String(m.id),
                label: m.name,
                sublabel: m.category_name || undefined,
              })),
            ]}
          />
        </div>
      </div>

      {/* Orders Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="py-12 px-4 text-center text-[13px] text-slate-500">Loading job orders...</div>
        ) : orders.length === 0 ? (
          <div className="py-12 px-4 text-center text-[13px] text-slate-500">
            <p>
              No job orders matched your filters. Click{' '}
              <span className="font-semibold text-slate-700">New Job Order</span> to create one.
            </p>
          </div>
        ) : (
        <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
              <th className="py-2.5 pl-3.5 pr-2 whitespace-nowrap">JO #</th>
              <th className="py-2.5 px-2">Customer</th>
              <th className="py-2.5 px-2">Product &amp; Specs</th>
              <th className="py-2.5 px-2 text-right whitespace-nowrap">Qty</th>
              <th className="py-2.5 px-2 text-right whitespace-nowrap">Total / Balance</th>
              <th className="py-2.5 px-2">Machine / Inv</th>
              <th className="py-2.5 px-2 whitespace-nowrap">Delivery</th>
              <th className="py-2.5 px-2">Status</th>
              <th className="py-2.5 pl-2 pr-3.5 text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[12.5px]">
            {(
              orders.map((o) => {
                const total = Number(o.total_amount || 0);
                const adv = Number(o.advance_received || 0);
                const bal = Number(o.remaining_balance ?? Math.max(0, total - adv));
                return (
                  <tr key={o.id} className="hover:bg-slate-50/80 align-top">
                    <td className="py-2.5 pl-3.5 pr-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void openOrderDetail(o.id)}
                        className="font-mono font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        {o.order_number}
                      </button>
                      <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        {formatDisplayDate(o.order_date, dateFormat)}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 max-w-[138px]">
                      <div className="font-medium text-slate-900 truncate" title={o.customer_name}>{o.customer_name}</div>
                      {o.customer_company && (
                        <div className="text-[11px] text-slate-500 truncate" title={o.customer_company}>{o.customer_company}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 max-w-[168px]">
                      <div className="text-slate-900 font-medium truncate" title={o.product_name}>{o.product_name}</div>
                      <div className="text-[11px] text-slate-500 line-clamp-2 leading-snug mt-0.5">
                        {[o.paper_type, o.gsm, o.paper_size, o.finishing].filter(Boolean).join(' · ') || 'Custom spec'}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                      {o.quantity.toLocaleString()} {normalizeUnitDisplay(o.unit)}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      {o.financials_restricted ? (
                        <span className="text-[11.5px] text-slate-400 italic">Restricted</span>
                      ) : (
                        <>
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatCurrency(total, currency)}
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-500">
                            Bal: {formatCurrency(bal, currency)}
                          </div>
                        </>
                      )}
                    </td>
                    <td className="py-2.5 px-2 max-w-[132px]">
                      <div className="text-[11.5px] text-slate-700 truncate" title={o.machine_name || 'Unassigned'}>
                        {o.machine_name || 'Unassigned'}
                        {(o.slip_count ?? 0) > 0 && (
                          <span className="text-slate-400 ml-1">({o.slip_count} slip{o.slip_count === 1 ? '' : 's'})</span>
                        )}
                      </div>
                      <div className="text-[11px] mt-0.5 truncate">
                        {o.invoice_number ? (
                          <button
                            type="button"
                            onClick={() => o.invoice_id && onOpenInvoice?.(o.invoice_id)}
                            className="font-mono text-emerald-700 hover:underline cursor-pointer"
                          >
                            {o.invoice_number}
                          </button>
                        ) : (
                          <span className="text-slate-400">Not invoiced</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 font-mono text-[11.5px] text-slate-600 whitespace-nowrap">
                      {formatDisplayDate(o.due_date, dateFormat)}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <SearchableSelect
                        compact
                        value={o.status}
                        onChange={(val) => void handleQuickStatus(o.id, val as JobOrderStatus)}
                        ariaLabel={`Status for ${o.order_number}`}
                        placeholder="Select status"
                        searchPlaceholder="Search status..."
                        className="w-[150px]"
                        options={JOB_ORDER_STATUSES.map((s) => ({ value: s, label: s }))}
                      />
                    </td>
                    <td className="py-2.5 pl-2 pr-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => void openOrderDetail(o.id)}
                          title="View Details & History"
                          aria-label={`View details for job order ${o.order_number}`}
                          className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void openEditDialog(o.id)}
                          title="Edit Job Order"
                          aria-label={`Edit job order ${o.order_number}`}
                          className="p-1.5 rounded-md text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openAssignMachine(o)}
                          title="Send to Machine & generate thermal slip"
                          aria-label={`Send job order ${o.order_number} to machine`}
                          className="p-1.5 rounded-md text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void openCreateInvoiceModal(o)}
                          disabled={Boolean(o.invoice_number)}
                          title={o.invoice_number ? `Already billed (${o.invoice_number})` : 'Create Invoice from this job order'}
                          aria-label={o.invoice_number ? `Job order ${o.order_number} already billed (${o.invoice_number})` : `Create invoice for job order ${o.order_number}`}
                          className="p-1.5 rounded-md text-emerald-700 hover:bg-emerald-50 disabled:text-slate-300 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                        >
                          <FilePlus2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePrintLatestSlip(o)}
                          title="Print compact thermal Machine Slip"
                          aria-label={`Print machine slip for job order ${o.order_number}`}
                          className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        </div>
        )}
      </div>

      {/* Create / Edit Multi-Item Job Order Dialog */}
      <Dialog
        open={editorOpen}
        onClose={() => {
          if (!quickCustOpen && !addFieldOpen) setEditorOpen(false);
        }}
        title={editingOrderId ? 'Edit Job Order' : 'New Job Order'}
        description="Complete production specifications and multi-item commercial pricing."
        maxWidthClass="max-w-5xl"
      >
        <form onSubmit={handleSaveOrder} className="space-y-5">
          {/* General Information */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <h3 className="text-[13px] font-semibold text-slate-900">General Information</h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-[12px] font-semibold text-slate-700">
                    Customer Selection *
                  </label>
                  <button
                    type="button"
                    onClick={openQuickCustomerModal}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-md cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Add New Customer
                  </button>
                </div>

                <CustomerSearchDropdown
                  customers={customers}
                  selectedCustomerId={formCustomerId}
                  onSelectCustomer={(id) => setFormCustomerId(id)}
                />

                {selectedCustomerObj ? (
                  <div className="px-3 py-2 rounded-lg bg-white border border-slate-200 text-[12px] text-slate-600 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono font-semibold text-[#1D4ED8]">
                        {selectedCustomerObj.customer_code}
                      </span>
                      <span className="font-semibold text-slate-900">{selectedCustomerObj.name}</span>
                      {selectedCustomerObj.company_name && (
                        <span className="text-slate-500">({selectedCustomerObj.company_name})</span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span>
                        Phone: <span className="font-mono text-slate-700">{selectedCustomerObj.mobile}</span>
                      </span>
                      {selectedCustomerObj.address && <span>{selectedCustomerObj.address}</span>}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11.5px] text-slate-500">
                    {customers.length === 0
                      ? 'No customers yet. Click "Add New Customer" to register one.'
                      : `Search ${customers.length} existing customer(s) by name or phone number, or add a new customer.`}
                  </p>
                )}
              </div>
              <div>
                <label className="block text-[12px] font-medium text-slate-600 mb-1">Order Date *</label>
                <input
                  required
                  type="date"
                  value={formOrderDate}
                  onChange={(e) => setFormOrderDate(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg"
                />
                <label className="block text-[12px] font-medium text-slate-600 mb-1 mt-2">Priority</label>
                <SearchableSelect
                  value={formPriority}
                  onChange={(val) => setFormPriority(val as 'Normal' | 'High' | 'Urgent')}
                  ariaLabel="Priority"
                  placeholder="Select priority"
                  searchPlaceholder="Search priority..."
                  options={[
                    { value: 'Normal', label: 'Normal' },
                    { value: 'High', label: 'High' },
                    { value: 'Urgent', label: 'Urgent' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-slate-600 mb-1">Delivery Date *</label>
                <input
                  required
                  type="date"
                  value={formDueDate}
                  onChange={(e) => setFormDueDate(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg"
                />
                <label className="block text-[12px] font-medium text-slate-600 mb-1 mt-2">Order Status</label>
                <SearchableSelect
                  value={formStatus}
                  onChange={(val) => setFormStatus(val as JobOrderStatus)}
                  ariaLabel="Order status"
                  placeholder="Select status"
                  searchPlaceholder="Search status..."
                  options={JOB_ORDER_STATUSES.map((s) => ({ value: s, label: s }))}
                />
              </div>
            </div>
          </div>

          {/* Product Items */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-slate-900">
                Product &amp; Production Items ({formItems.length})
              </h3>
              <button
                type="button"
                onClick={() => setFormItems((prev) => [...prev, createEmptyItem()])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Another Product
              </button>
            </div>

            {formItems.map((it, idx) => {
              const selectedFields = activeProductionFields[idx] || [];
              return (
                <div key={idx} className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="text-[12.5px] font-semibold text-slate-700">Item #{idx + 1}</span>
                    {formItems.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          Object.keys(productFetchSeqRef.current).forEach((k) => {
                            const ki = Number(k);
                            if (ki >= idx) productFetchSeqRef.current[ki] = (productFetchSeqRef.current[ki] || 0) + 1;
                          });
                          setFormItems((prev) => prev.filter((_, i) => i !== idx));
                          setActiveProductionFields((prev) => {
                            const next: Record<number, string[]> = {};
                            Object.entries(prev).forEach(([k, v]) => {
                              const ki = Number(k);
                              if (ki < idx) next[ki] = v;
                              else if (ki > idx) next[ki - 1] = v;
                            });
                            return next;
                          });
                        }}
                        className="inline-flex items-center gap-1 text-[12px] text-rose-600 hover:text-rose-800 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Remove
                      </button>
                    )}
                  </div>

                  {/* Default Visible Fields */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Product Category</label>
                      <SearchableSelect
                        compact
                        value={it.product_category}
                        onChange={(val) => handleSelectCategory(idx, val)}
                        ariaLabel={`Product category for item ${idx + 1}`}
                        placeholder="Select Category"
                        searchPlaceholder="Search categories..."
                        clearable
                        options={[
                          ...productCategories
                            .filter((c, cIdx, arr) => arr.findIndex((x) => x.name.toLowerCase() === c.name.toLowerCase()) === cIdx)
                            .map((c) => ({ value: c.name, label: c.name })),
                          ...(it.product_category &&
                          !productCategories.some((c) => c.name.toLowerCase() === it.product_category.toLowerCase())
                            ? [{ value: it.product_category, label: it.product_category }]
                            : []),
                        ]}
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Select Product</label>
                      <CategoryProductDropdown
                        rowIndex={idx}
                        selectedCategory={it.product_category}
                        selectedProductId={it.product_id}
                        products={products}
                        currency={currency}
                        onSelectProduct={(prod) => handleSelectProduct(idx, prod)}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Product Name *</label>
                      <input
                        required
                        type="text"
                        value={it.product_name}
                        onChange={(e) => updateItemField(idx, 'product_name', e.target.value)}
                        placeholder="e.g. A4 Gloss Brochures"
                        className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg"
                      />
                    </div>

                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Quantity *</label>
                      <input
                        required
                        type="number"
                        min={1}
                        value={it.quantity}
                        onChange={(e) => updateItemField(idx, 'quantity', Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor={`job-order-unit-${idx}`} className="block text-[11.5px] font-medium text-slate-600 mb-1">Unit</label>
                      <PrintingUnitDropdown
                        id={`job-order-unit-${idx}`}
                        value={it.unit}
                        onChange={(nextUnit) => updateItemField(idx, 'unit', nextUnit)}
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Unit Rate ({currency}) *</label>
                      <input
                        required
                        type="number"
                        min={0}
                        step="0.01"
                        value={it.unit_rate}
                        onChange={(e) => updateItemField(idx, 'unit_rate', Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="flex flex-col justify-end text-right">
                      <span className="text-[11px] text-slate-500">Line Total</span>
                      <span className="font-mono font-bold text-[15px] text-slate-900">
                        {formatCurrency(calculateJobOrderTotal(it.quantity, it.unit_rate), currency)}
                      </span>
                    </div>
                  </div>

                  {/* Dynamic Production Details Section */}
                  <div className="pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setAddFieldItemIdx(idx);
                          setAddFieldQuery('');
                          setSelectedPredefinedField('');
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        Add Field
                      </button>
                    </div>

                    {selectedFields.length > 0 && (
                      <div
                        id={`production-details-${idx}`}
                        className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
                      >
                        {selectedFields.map((fieldLabel) => {
                          const fieldId = `prod-field-${idx}-${fieldLabel.replace(/\s+/g, '-').toLowerCase()}`;
                          const colSpanClass =
                            fieldLabel === 'Special Instructions' ? 'sm:col-span-2 lg:col-span-2' : '';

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
                                onClick={() => removeProductionField(idx, fieldLabel)}
                                className="p-0.5 text-slate-400 hover:text-rose-600 rounded cursor-pointer shrink-0"
                              >
                                <X className="w-3 h-3" aria-hidden="true" />
                              </button>
                            </div>
                          );

                          if (fieldLabel === 'Custom Width') {
                            return (
                              <div key={fieldLabel} className={colSpanClass}>
                                {renderHeader()}
                                <input
                                  id={fieldId}
                                  type="text"
                                  value={it.custom_width}
                                  onChange={(e) => updateItemField(idx, 'custom_width', e.target.value)}
                                  placeholder="e.g. 8.5 in"
                                  className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg"
                                />
                              </div>
                            );
                          }
                          if (fieldLabel === 'Custom Height') {
                            return (
                              <div key={fieldLabel} className={colSpanClass}>
                                {renderHeader()}
                                <input
                                  id={fieldId}
                                  type="text"
                                  value={it.custom_height}
                                  onChange={(e) => updateItemField(idx, 'custom_height', e.target.value)}
                                  placeholder="e.g. 11 in"
                                  className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg"
                                />
                              </div>
                            );
                          }
                          if (fieldLabel === 'Paper Type') {
                            return (
                              <div key={fieldLabel} className={colSpanClass}>
                                {renderHeader()}
                                <SearchableSelect
                                  id={fieldId}
                                  compact
                                  allowCustom
                                  clearable
                                  value={it.paper_type}
                                  onChange={(val) => updateItemField(idx, 'paper_type', val)}
                                  ariaLabel={`Paper type for item ${idx + 1}`}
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
                                  value={it.gsm}
                                  onChange={(val) => updateItemField(idx, 'gsm', val)}
                                  ariaLabel={`Paper GSM for item ${idx + 1}`}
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
                                  value={it.paper_size}
                                  onChange={(val) => updateItemField(idx, 'paper_size', val)}
                                  ariaLabel={`Paper size for item ${idx + 1}`}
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
                                  value={it.printing_colours}
                                  onChange={(val) => updateItemField(idx, 'printing_colours', val)}
                                  ariaLabel={`Printing colours for item ${idx + 1}`}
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
                                  value={it.printing_sides}
                                  onChange={(val) => updateItemField(idx, 'printing_sides', val)}
                                  ariaLabel={`Printing sides for item ${idx + 1}`}
                                  placeholder="Select sides"
                                  searchPlaceholder="Search sides..."
                                  options={PRINTING_SIDES_OPTIONS.map((s) => ({ value: s, label: s }))}
                                />
                              </div>
                            );
                          }
                          if (fieldLabel === 'Machine') {
                            return (
                              <div key={fieldLabel} className={colSpanClass}>
                                {renderHeader()}
                                <SearchableSelect
                                  id={fieldId}
                                  compact
                                  clearable
                                  value={it.machine_id ? String(it.machine_id) : ''}
                                  onChange={(val) => updateItemField(idx, 'machine_id', val ? Number(val) : null)}
                                  ariaLabel={`Machine for item ${idx + 1}`}
                                  placeholder="Assign later"
                                  searchPlaceholder="Search machines..."
                                  options={[
                                    { value: '', label: 'Assign later' },
                                    ...machines.map((m) => ({
                                      value: String(m.id),
                                      label: m.name,
                                      sublabel: m.category_name || undefined,
                                    })),
                                  ]}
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
                                  value={it.finishing}
                                  onChange={(val) => updateItemField(idx, 'finishing', val)}
                                  ariaLabel={`Finishing for item ${idx + 1}`}
                                  placeholder="Select finishing..."
                                  searchPlaceholder="Search or type finishing..."
                                  options={finishings.map((x) => ({ value: x.name, label: x.name }))}
                                />
                              </div>
                            );
                          }
                          if (fieldLabel === 'Special Instructions') {
                            return (
                              <div key={fieldLabel} className={colSpanClass}>
                                {renderHeader()}
                                <input
                                  id={fieldId}
                                  type="text"
                                  value={it.special_instructions}
                                  onChange={(e) => updateItemField(idx, 'special_instructions', e.target.value)}
                                  placeholder="Cutting margin, Pantone match, packing count..."
                                  className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg"
                                />
                              </div>
                            );
                          }

                          const extraEntry = (it.extra_fields || []).find((f) => f.label === fieldLabel);
                          const extraVal = extraEntry?.value || '';
                          const customDef = customProductionFields.find(
                            (cf) => cf.label.toLowerCase() === fieldLabel.toLowerCase()
                          );
                          const updateExtraValue = (nextVal: string) => {
                            const existing = it.extra_fields || [];
                            const found = existing.some((f) => f.label === fieldLabel);
                            updateItemField(
                              idx,
                              'extra_fields',
                              found
                                ? existing.map((f) =>
                                    f.label === fieldLabel ? { ...f, value: nextVal } : f
                                  )
                                : [...existing, { label: fieldLabel, value: nextVal }]
                            );
                          };

                          if (customDef?.field_type === 'textarea') {
                            return (
                              <div key={fieldLabel} className="sm:col-span-2 lg:col-span-2">
                                {renderHeader()}
                                <textarea
                                  id={fieldId}
                                  rows={2}
                                  maxLength={1000}
                                  value={extraVal}
                                  onChange={(e) => updateExtraValue(e.target.value)}
                                  placeholder={customDef.placeholder || `Enter ${fieldLabel.toLowerCase()}...`}
                                  className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg resize-y"
                                />
                              </div>
                            );
                          }

                          if (customDef?.field_type === 'dropdown') {
                            const baseOptions = (customDef.options || []).map((opt) => ({
                              value: opt,
                              label: opt,
                            }));
                            const mergedOptions =
                              extraVal &&
                              !baseOptions.some((o) => o.value.toLowerCase() === extraVal.toLowerCase())
                                ? [{ value: extraVal, label: extraVal }, ...baseOptions]
                                : baseOptions;
                            return (
                              <div key={fieldLabel}>
                                {renderHeader()}
                                <SearchableSelect
                                  id={fieldId}
                                  compact
                                  clearable
                                  value={extraVal}
                                  onChange={updateExtraValue}
                                  ariaLabel={`${fieldLabel} for item ${idx + 1}`}
                                  placeholder={customDef.placeholder || `Select ${fieldLabel.toLowerCase()}...`}
                                  searchPlaceholder={`Search ${fieldLabel.toLowerCase()}...`}
                                  options={mergedOptions}
                                />
                              </div>
                            );
                          }

                          if (customDef?.field_type === 'date') {
                            return (
                              <div key={fieldLabel}>
                                {renderHeader()}
                                <input
                                  id={fieldId}
                                  type="date"
                                  value={extraVal}
                                  onChange={(e) => updateExtraValue(e.target.value)}
                                  placeholder={customDef.placeholder || undefined}
                                  className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg"
                                />
                              </div>
                            );
                          }

                          const isNumeric =
                            customDef?.field_type === 'number' || NUMERIC_EXTRA_FIELDS.has(fieldLabel);
                          return (
                            <div key={fieldLabel}>
                              {renderHeader()}
                              <input
                                id={fieldId}
                                type={isNumeric ? 'number' : 'text'}
                                min={NUMERIC_EXTRA_FIELDS.has(fieldLabel) ? 0 : undefined}
                                step={customDef?.field_type === 'number' ? 'any' : isNumeric ? 1 : undefined}
                                maxLength={isNumeric ? undefined : 1000}
                                value={extraVal}
                                onChange={(e) => updateExtraValue(e.target.value)}
                                placeholder={
                                  customDef?.placeholder ||
                                  (isNumeric ? '0' : `Enter ${fieldLabel.toLowerCase()}...`)
                                }
                                className={`w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg ${isNumeric ? 'font-mono' : ''}`}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Financial Summary & Notes */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Order Notes</label>
              <textarea
                rows={3}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="Delivery preferences, contact person, or artwork notes..."
                className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div className="space-y-2.5 text-[13px]">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Subtotal</span>
                <span className="font-mono font-semibold text-slate-900">{formatCurrency(editorTotals.subtotal, currency)}</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <label className="text-slate-600">Discount ({currency})</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={formDiscount}
                  onChange={(e) => setFormDiscount(e.target.value)}
                  className="w-36 px-2.5 py-1 text-right font-mono bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex items-center justify-between pt-1.5 border-t border-slate-200">
                <span className="font-semibold text-slate-900">Total Amount</span>
                <span className="font-mono font-bold text-[16px] text-[#1D4ED8]">{formatCurrency(editorTotals.total, currency)}</span>
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-4">
                  <label className="text-slate-600">Advance Received ({currency})</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={formAdvance}
                    onChange={(e) => setFormAdvance(e.target.value)}
                    className="w-36 px-2.5 py-1 text-right font-mono bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <p className="text-[11px] text-slate-500">Upfront payment deducted from the remaining balance.</p>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-700">Remaining Balance</span>
                <span className="font-mono font-bold text-amber-700">{formatCurrency(editorTotals.remaining, currency)}</span>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingOrder}
              className="px-5 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer"
            >
              {savingOrder ? 'Saving...' : editingOrderId ? 'Update Job Order' : 'Save Job Order'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Predefined Production Field Selection Popup */}
      <Dialog
        open={addFieldOpen}
        onClose={() => {
          setAddFieldItemIdx(null);
          setAddFieldQuery('');
          setSelectedPredefinedField('');
        }}
        title="Add Production Field"
        description="Select a predefined or custom production field, or create a new reusable field."
        maxWidthClass="max-w-md"
      >
        {(() => {
          const activeItem = addFieldItemIdx !== null ? formItems[addFieldItemIdx] : null;
          const addedSetLower = new Set(
            (addFieldItemIdx !== null ? activeProductionFields[addFieldItemIdx] || [] : []).map((s) =>
              s.toLowerCase()
            )
          );
          const allLibraryEntries: Array<{
            label: string;
            isCustom: boolean;
            custom?: CustomProductionField;
          }> = [
            ...PREDEFINED_PRODUCTION_FIELDS.map((label) => ({ label, isCustom: false })),
            ...customProductionFields.map((cf) => ({ label: cf.label, isCustom: true, custom: cf })),
          ];
          const availableEntries = allLibraryEntries.filter(
            (entry) => !addedSetLower.has(entry.label.toLowerCase())
          );
          const q = addFieldQuery.trim().toLowerCase();
          const filteredEntries = q
            ? availableEntries.filter(
                (entry) =>
                  entry.label.toLowerCase().includes(q) ||
                  (entry.custom
                    ? CUSTOM_FIELD_TYPE_LABELS[entry.custom.field_type].toLowerCase().includes(q)
                    : false)
              )
            : availableEntries;

          function handleConfirmAdd(fieldToAdd?: string) {
            const label = fieldToAdd || selectedPredefinedField;
            if (!label || addFieldItemIdx === null || !activeItem) return;
            if (addedSetLower.has(label.toLowerCase())) return;
            setActiveProductionFields((prev) => ({
              ...prev,
              [addFieldItemIdx]: [...(prev[addFieldItemIdx] || []), label],
            }));
            if (!STANDARD_PRODUCTION_FIELDS.has(label)) {
              const existing = activeItem.extra_fields || [];
              if (!existing.some((f) => f.label.toLowerCase() === label.toLowerCase())) {
                updateItemField(addFieldItemIdx, 'extra_fields', [
                  ...existing,
                  { label, value: '' },
                ]);
              }
            }
            setAddFieldItemIdx(null);
            setAddFieldQuery('');
            setSelectedPredefinedField('');
          }

          return (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-slate-500">
                  {availableEntries.length} available field{availableEntries.length === 1 ? '' : 's'}
                </span>
                <button
                  type="button"
                  onClick={openCreateCustomField}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Create New Field
                </button>
              </div>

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
                      } else if (filteredEntries.length === 1) {
                        handleConfirmAdd(filteredEntries[0].label);
                      }
                    }
                  }}
                  placeholder="Search production fields..."
                  aria-label="Search production fields"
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
                aria-label="Available production fields"
                className="max-h-64 overflow-y-auto erp-scroll border border-slate-200 rounded-lg divide-y divide-slate-100 bg-white"
              >
                {availableEntries.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[13px] text-slate-500">
                    All available fields have been added. Click <strong>Create New Field</strong> to add another.
                  </div>
                ) : filteredEntries.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[13px] text-slate-500">
                    No matching fields found.
                  </div>
                ) : (
                  filteredEntries.map((entry) => {
                    const isSelected = selectedPredefinedField === entry.label;
                    return (
                      <div
                        key={entry.isCustom ? `custom-${entry.custom!.id}` : `pre-${entry.label}`}
                        className={`flex items-center justify-between gap-1 px-2 py-1 transition-colors ${
                          isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => setSelectedPredefinedField(entry.label)}
                          onDoubleClick={() => handleConfirmAdd(entry.label)}
                          className={`flex-1 min-w-0 text-left px-1.5 py-1.5 text-[13px] flex items-center justify-between gap-2 cursor-pointer ${
                            isSelected ? 'text-[#1D4ED8] font-medium' : 'text-slate-700'
                          }`}
                        >
                          <span className="truncate">{entry.label}</span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {entry.isCustom && entry.custom && (
                              <span className="text-[11px] font-normal text-slate-400">
                                {CUSTOM_FIELD_TYPE_LABELS[entry.custom.field_type]} · Custom
                              </span>
                            )}
                            {isSelected && <Check className="w-4 h-4 text-[#1D4ED8] shrink-0" aria-hidden="true" />}
                          </span>
                        </button>
                        {entry.isCustom && entry.custom && (
                          <div className="flex items-center gap-0.5 shrink-0 pr-0.5">
                            <button
                              type="button"
                              title={`Edit ${entry.label}`}
                              aria-label={`Edit custom field ${entry.label}`}
                              onClick={() => openEditCustomField(entry.custom!)}
                              className="p-1.5 text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-100/70 rounded cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title={`Delete ${entry.label}`}
                              aria-label={`Delete custom field ${entry.label}`}
                              onClick={() => setDeleteCustomFieldTarget(entry.custom!)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setAddFieldItemIdx(null);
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

      {/* Create / Edit Reusable Custom Production Field Dialog */}
      <Dialog
        open={customFieldDialogOpen}
        onClose={() => {
          setCustomFieldDialogOpen(false);
          setEditingCustomField(null);
          setCustomFieldError('');
        }}
        title={editingCustomField ? 'Edit Custom Field' : 'Create New Field'}
        description={
          editingCustomField
            ? 'Update this custom field definition in the reusable Production Fields library.'
            : 'Save a new reusable field to the Production Fields library and add it to this item.'
        }
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSaveCustomField} className="space-y-3.5">
          {customFieldError && (
            <div className="px-3 py-2 text-[12.5px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
              {customFieldError}
            </div>
          )}

          <div>
            <label htmlFor="custom-field-label" className="block text-[12.5px] font-medium text-slate-700 mb-1">
              Field Name / Label *
            </label>
            <input
              id="custom-field-label"
              type="text"
              autoFocus
              required
              maxLength={80}
              value={customFieldForm.label}
              onChange={(e) => {
                setCustomFieldError('');
                setCustomFieldForm((prev) => ({ ...prev, label: e.target.value }));
              }}
              placeholder="e.g. Artwork Reference, Corner Radius..."
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
          </div>

          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">
              Field Type *
            </label>
            <SearchableSelect
              value={customFieldForm.field_type}
              onChange={(val) => {
                setCustomFieldError('');
                setCustomFieldForm((prev) => ({
                  ...prev,
                  field_type: (val || 'text') as CustomProductionFieldType,
                }));
              }}
              ariaLabel="Custom field type"
              searchPlaceholder="Search field types..."
              options={CUSTOM_FIELD_TYPE_OPTIONS}
            />
          </div>

          <div>
            <label htmlFor="custom-field-placeholder" className="block text-[12.5px] font-medium text-slate-700 mb-1">
              Placeholder <span className="text-slate-400 font-normal">(optional)</span>
            </label>
            <input
              id="custom-field-placeholder"
              type="text"
              maxLength={160}
              value={customFieldForm.placeholder}
              onChange={(e) => setCustomFieldForm((prev) => ({ ...prev, placeholder: e.target.value }))}
              placeholder="e.g. Enter value..."
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
          </div>

          {customFieldForm.field_type === 'dropdown' && (
            <div className="space-y-2 pt-1 border-t border-slate-100">
              <label htmlFor="custom-field-option-input" className="block text-[12.5px] font-medium text-slate-700">
                Dropdown Options *
              </label>
              <div className="flex gap-2">
                <input
                  id="custom-field-option-input"
                  type="text"
                  maxLength={120}
                  value={customOptionInput}
                  onChange={(e) => {
                    setCustomFieldError('');
                    setCustomOptionInput(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomOption();
                    }
                  }}
                  placeholder="Type an option and press Add..."
                  className="flex-1 px-3 py-1.5 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
                <button
                  type="button"
                  onClick={handleAddCustomOption}
                  className="px-3 py-1.5 text-[12.5px] font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer shrink-0"
                >
                  Add Option
                </button>
              </div>
              {customFieldForm.options.length > 0 ? (
                <div className="max-h-36 overflow-y-auto erp-scroll border border-slate-200 rounded-lg divide-y divide-slate-100 bg-white">
                  {customFieldForm.options.map((opt) => (
                    <div
                      key={opt}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 text-[12.5px] text-slate-700"
                    >
                      <span className="truncate">{opt}</span>
                      <button
                        type="button"
                        aria-label={`Remove option ${opt}`}
                        onClick={() => handleRemoveCustomOption(opt)}
                        className="p-0.5 text-slate-400 hover:text-rose-600 rounded cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11.5px] text-slate-500">No options added yet.</p>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                setCustomFieldDialogOpen(false);
                setEditingCustomField(null);
                setCustomFieldError('');
              }}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingCustomField}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-300 text-white rounded-lg cursor-pointer disabled:cursor-not-allowed"
            >
              {savingCustomField
                ? 'Saving...'
                : editingCustomField
                  ? 'Save Changes'
                  : 'Create & Add'}
            </button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={deleteCustomFieldTarget !== null}
        title="Delete Custom Field"
        message={
          deleteCustomFieldTarget
            ? `Remove "${deleteCustomFieldTarget.label}" from the reusable Production Fields library? Values already saved on existing Job Orders will remain intact.`
            : ''
        }
        confirmLabel="Delete Field"
        tone="danger"
        onConfirm={() => void handleConfirmDeleteCustomField()}
        onClose={() => setDeleteCustomFieldTarget(null)}
      />

      {/* Quick Add New Customer Dialog (sibling so form never nests) */}
      <Dialog
        open={quickCustOpen}
        onClose={() => setQuickCustOpen(false)}
        title="Add New Customer"
        description="Save a new customer and select them automatically in this Job Order."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSaveQuickCustomer} className="space-y-3.5">
          {quickCustError && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[12.5px]"
            >
              {quickCustError}
            </div>
          )}

          {duplicateCustomerMatch && (
            <div className="px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[12.5px] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold">Possible existing customer found</div>
                <div className="text-[11.5px] text-amber-800 truncate">
                  {duplicateCustomerMatch.customer_code} — {duplicateCustomerMatch.name} ({duplicateCustomerMatch.mobile})
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleUseExistingCustomer(duplicateCustomerMatch)}
                className="px-2.5 py-1.5 text-[12px] font-semibold bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-md cursor-pointer whitespace-nowrap shrink-0"
              >
                Use Existing
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="jo-quick-cust-name" className="block text-[12px] font-medium text-slate-700 mb-1">
                Customer Name *
              </label>
              <input
                id="jo-quick-cust-name"
                type="text"
                required
                value={quickCustForm.name}
                onChange={(e) => setQuickCustForm({ ...quickCustForm, name: e.target.value })}
                placeholder="e.g. Tariq Mahmood"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="jo-quick-cust-company" className="block text-[12px] font-medium text-slate-700 mb-1">
                Company Name
              </label>
              <input
                id="jo-quick-cust-company"
                type="text"
                value={quickCustForm.company_name}
                onChange={(e) => setQuickCustForm({ ...quickCustForm, company_name: e.target.value })}
                placeholder="e.g. Metro Packaging"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="jo-quick-cust-mobile" className="block text-[12px] font-medium text-slate-700 mb-1">
                Phone / Mobile *
              </label>
              <input
                id="jo-quick-cust-mobile"
                type="text"
                required
                value={quickCustForm.mobile}
                onChange={(e) => setQuickCustForm({ ...quickCustForm, mobile: e.target.value })}
                placeholder="0300-0000000"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="jo-quick-cust-wa" className="block text-[12px] font-medium text-slate-700 mb-1">
                WhatsApp Number
              </label>
              <input
                id="jo-quick-cust-wa"
                type="text"
                value={quickCustForm.whatsapp}
                onChange={(e) => setQuickCustForm({ ...quickCustForm, whatsapp: e.target.value })}
                placeholder="Leave blank to copy phone"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label htmlFor="jo-quick-cust-type" className="block text-[12px] font-medium text-slate-700 mb-1">
                Customer Type
              </label>
              <SearchableSelect
                id="jo-quick-cust-type"
                value={quickCustForm.customer_type}
                onChange={(val) =>
                  setQuickCustForm({
                    ...quickCustForm,
                    customer_type: val as Customer['customer_type'],
                  })
                }
                ariaLabel="Customer type"
                placeholder="Select type"
                searchPlaceholder="Search customer type..."
                options={QUICK_CUSTOMER_TYPES.map((t) => ({ value: t, label: t }))}
              />
            </div>

            <div>
              <label htmlFor="jo-quick-cust-opening" className="block text-[12px] font-medium text-slate-700 mb-1">
                Opening Balance ({currency})
              </label>
              <input
                id="jo-quick-cust-opening"
                type="number"
                step="0.01"
                value={quickCustForm.opening_balance}
                onChange={(e) => setQuickCustForm({ ...quickCustForm, opening_balance: e.target.value })}
                className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="jo-quick-cust-address" className="block text-[12px] font-medium text-slate-700 mb-1">
              Address
            </label>
            <input
              id="jo-quick-cust-address"
              type="text"
              value={quickCustForm.address}
              onChange={(e) => setQuickCustForm({ ...quickCustForm, address: e.target.value })}
              placeholder="Street, area, city"
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div>
            <label htmlFor="jo-quick-cust-notes" className="block text-[12px] font-medium text-slate-700 mb-1">
              Notes
            </label>
            <textarea
              id="jo-quick-cust-notes"
              rows={2}
              value={quickCustForm.notes}
              onChange={(e) => setQuickCustForm({ ...quickCustForm, notes: e.target.value })}
              placeholder="Optional billing terms or print preferences..."
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setQuickCustOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={quickCustSaving}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg cursor-pointer"
            >
              {quickCustSaving ? 'Saving...' : 'Save & Select Customer'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Order Detail / History / Slips Dialog */}
      <Dialog
        open={detailOpen && Boolean(detailOrder)}
        onClose={() => setDetailOpen(false)}
        title={detailOrder ? `${detailOrder.order_number} — ${detailOrder.customer_name}` : 'Job Order'}
        description={detailOrder ? `Due ${formatDisplayDate(detailOrder.due_date, dateFormat)} · ${detailOrder.machine_name || 'No machine assigned'}` : ''}
        maxWidthClass="max-w-4xl"
      >
        {detailOrder && (
          <div className="space-y-4">
            {/* Three Core Actions Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-3">
                <StatusText status={detailOrder.status} />
                {detailOrder.invoice_number && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetailOpen(false);
                      if (detailOrder.invoice_id) onOpenInvoice?.(detailOrder.invoice_id);
                    }}
                    className="font-mono text-[12.5px] font-medium text-emerald-700 hover:underline cursor-pointer"
                  >
                    Invoice: {detailOrder.invoice_number}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => openAssignMachine(detailOrder)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-semibold rounded-lg cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" /> Send to Machine
                </button>
                <button
                  type="button"
                  disabled={Boolean(detailOrder.invoice_number)}
                  onClick={() => void openCreateInvoiceModal(detailOrder)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white text-[12.5px] font-semibold rounded-lg cursor-pointer disabled:cursor-not-allowed"
                >
                  <FilePlus2 className="w-3.5 h-3.5" /> Create Invoice
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (detailSlips.length > 0) setSlipPreview(detailSlips[0]);
                    else openAssignMachine(detailOrder);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-semibold rounded-lg cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print Slip
                </button>
                <button
                  type="button"
                  onClick={() => printDocument({ kind: 'job-order', order: detailOrder, items: detailItems, settings })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print Job Order
                </button>
                <button
                  type="button"
                  onClick={() => exportJobOrderPDF(detailOrder, detailItems, settings, 'download')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Job Order PDF
                </button>
                <button
                  type="button"
                  onClick={() => printDocument({ kind: 'delivery-doc', order: detailOrder, items: detailItems, settings })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print Delivery
                </button>
                <button
                  type="button"
                  onClick={() => exportDeliveryDocumentPDF(detailOrder, detailItems, settings, 'download')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Delivery Doc PDF
                </button>
              </div>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-1 border-b border-slate-200">
              {([
                { id: 'items', label: `Items & Financials (${detailItems.length})` },
                { id: 'history', label: `Production History (${detailHistory.length})` },
                { id: 'slips', label: `Machine Slips (${detailSlips.length})` },
              ] as const).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDetailTab(t.id)}
                  className={`px-3.5 py-2 text-[13px] font-medium border-b-2 cursor-pointer ${
                    detailTab === t.id ? 'border-[#1D4ED8] text-[#1D4ED8]' : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {detailTab === 'items' && (
              <div className="space-y-4">
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
                        <th className="py-2 px-3">Product</th>
                        <th className="py-2 px-3">Specs</th>
                        <th className="py-2 px-3 text-right">Qty</th>
                        <th className="py-2 px-3 text-right">Unit Rate</th>
                        <th className="py-2 px-3 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailItems.map((it, idx) => (
                        <tr key={it.id ?? idx}>
                          <td className="py-2.5 px-3 font-medium text-slate-900">
                            {it.product_name}
                            {it.special_instructions && (
                              <div className="text-[11.5px] text-amber-800 mt-0.5">Note: {it.special_instructions}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-[12px] text-slate-600">
                            {[
                              it.custom_width && it.custom_height
                                ? `${it.custom_width} × ${it.custom_height}`
                                : it.custom_width
                                  ? `W: ${it.custom_width}`
                                  : it.custom_height
                                    ? `H: ${it.custom_height}`
                                    : '',
                              it.paper_type,
                              it.gsm,
                              it.paper_size,
                              it.printing_colours,
                              it.printing_sides,
                              it.finishing,
                              ...(it.extra_fields || [])
                                .filter((f) => f.value && f.value.trim())
                                .map((f) => `${f.label}: ${f.value}`),
                            ].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono">{it.quantity.toLocaleString()} {it.unit}</td>
                          <td className="py-2.5 px-3 text-right font-mono">{formatCurrency(it.unit_rate, currency)}</td>
                          <td className="py-2.5 px-3 text-right font-mono font-semibold">{formatCurrency(it.line_total, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap justify-end gap-6 text-[13px] pt-1">
                  <div>Discount: <span className="font-mono font-medium">{formatCurrency(detailOrder.discount_amount || 0, currency)}</span></div>
                  <div>Total: <span className="font-mono font-bold text-[#1D4ED8]">{formatCurrency(detailOrder.total_amount, currency)}</span></div>
                  <div>Advance: <span className="font-mono font-medium text-emerald-700">{formatCurrency(detailOrder.advance_received || 0, currency)}</span></div>
                  {(detailOrder.total_paid ?? 0) > (detailOrder.advance_received || 0) && (
                    <div>Total Received: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(detailOrder.total_paid ?? 0, currency)}</span></div>
                  )}
                  <div>Balance: <span className="font-mono font-bold text-amber-700">{formatCurrency(detailOrder.remaining_balance ?? Math.max(0, detailOrder.total_amount - (detailOrder.total_paid ?? detailOrder.advance_received ?? 0)), currency)}</span></div>
                </div>
                {detailPayments.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <h4 className="text-[12.5px] font-semibold text-slate-700">Payment History ({detailPayments.length})</h4>
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left border-collapse text-[12px]">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                            <th className="py-1.5 px-3">Date</th>
                            <th className="py-1.5 px-3">Receipt #</th>
                            <th className="py-1.5 px-3">Type</th>
                            <th className="py-1.5 px-3">Method</th>
                            <th className="py-1.5 px-3 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {detailPayments.map((p) => (
                            <tr key={p.id}>
                              <td className="py-1.5 px-3 font-mono whitespace-nowrap">{formatDisplayDate(p.payment_date, dateFormat)}</td>
                              <td className="py-1.5 px-3 font-mono text-[#1D4ED8] whitespace-nowrap">{p.receipt_number}</td>
                              <td className="py-1.5 px-3 whitespace-nowrap">{p.payment_type || 'Payment'}</td>
                              <td className="py-1.5 px-3 whitespace-nowrap">{p.method}</td>
                              <td className="py-1.5 px-3 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">{formatCurrency(p.amount, currency)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {detailTab === 'history' && (
              <div className="space-y-4">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
                  <div className="sm:w-48">
                    <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Update Status</label>
                    <SearchableSelect
                      compact
                      value={statusTarget}
                      onChange={(val) => setStatusTarget(val as JobOrderStatus)}
                      ariaLabel="Update status"
                      placeholder="Select status"
                      searchPlaceholder="Search status..."
                      options={JOB_ORDER_STATUSES.map((s) => ({ value: s, label: s }))}
                    />
                  </div>
                  <div className="flex-1">
                    <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Production Note</label>
                    <input
                      type="text"
                      value={statusNote}
                      onChange={(e) => setStatusNote(e.target.value)}
                      placeholder="Optional note about press stage, hold reason, or QC..."
                      className="w-full px-2.5 py-1.5 text-[13px] bg-white border border-slate-300 rounded-lg"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleQuickStatus(detailOrder.id, statusTarget, statusNote)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Log Update
                  </button>
                </div>

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {detailHistory.length === 0 ? (
                    <div className="py-8 text-center text-[13px] text-slate-500">No production history recorded yet.</div>
                  ) : (
                    detailHistory.map((h) => (
                      <div key={h.id} className="px-4 py-3 flex items-start gap-3 text-[13px]">
                        <History className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            {h.previous_status && <span className="text-slate-500">{h.previous_status} →</span>}
                            <StatusText status={h.new_status} />
                            {h.machine_name && <span className="text-slate-500 text-[12px]">· {h.machine_name}</span>}
                          </div>
                          {h.notes && <p className="text-slate-700 text-[12.5px] mt-0.5">{h.notes}</p>}
                        </div>
                        <div className="text-right text-[11.5px] text-slate-500 shrink-0 font-mono">
                          <div>{h.created_at.slice(0, 16).replace('T', ' ')}</div>
                          <div className="font-sans">{h.changed_by}</div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {detailTab === 'slips' && (
              <div className="space-y-3">
                {detailSlips.length === 0 ? (
                  <div className="py-8 text-center text-[13px] text-slate-500 border border-dashed border-slate-300 rounded-lg">
                    No machine production slips issued yet. Click <span className="font-semibold text-slate-700">Send to Machine</span> to generate one.
                  </div>
                ) : (
                  detailSlips.map((s) => (
                    <div key={s.id} className="p-4 rounded-lg border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="font-mono font-semibold text-[#1D4ED8] text-[13.5px]">
                          {s.slip_number} <span className="text-slate-400 font-sans text-[12px]">· Production Only (No Pricing)</span>
                        </div>
                        <div className="text-[12.5px] text-slate-600 mt-0.5">
                          {s.machine_name} · Operator: {s.operator_name || 'Unassigned'} · Date: {formatDisplayDate(s.slip_date, dateFormat)}
                          {s.reprint_count > 0 && ` · Reprinted ${s.reprint_count}x`}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSlipPreview(s)}
                          className="px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => printDocument({ kind: 'machine-slip', slip: s, settings })}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" /> Print
                        </button>
                        <button
                          type="button"
                          onClick={() => exportMachineSlipPDF(s, settings, false)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[12.5px] font-medium bg-[#0B1F3A] text-white rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" /> PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleReprintSlip(s)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                        >
                          <RotateCw className="w-3.5 h-3.5" /> Reprint
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </Dialog>

      {/* Send to Machine Dialog */}
      <Dialog
        open={assignOpen && Boolean(assignOrder)}
        onClose={() => setAssignOpen(false)}
        title="Send to Machine & Issue Production Slip"
        description="Generates a shop-floor slip strictly excluding all prices, totals, balances, and payment info."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleAssignMachineSubmit} className="space-y-4">
          {assignOrder && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[13px]">
              <div className="font-mono font-semibold text-[#1D4ED8]">{assignOrder.order_number}</div>
              <div className="text-slate-800 font-medium">{assignOrder.product_name} ({assignOrder.quantity.toLocaleString()} {normalizeUnitDisplay(assignOrder.unit)})</div>
              <div className="text-slate-500 text-[12px]">Customer: {assignOrder.customer_name}</div>
            </div>
          )}
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Select Press / Machine *</label>
            <SearchableSelect
              required
              value={assignMachineId}
              onChange={(val) => {
                setAssignMachineId(val);
                const m = machines.find((x) => String(x.id) === val);
                if (m?.assigned_operator) setAssignOperator(m.assigned_operator);
              }}
              ariaLabel="Select press or machine"
              placeholder="Choose machine..."
              searchPlaceholder="Search machine name or category..."
              emptyMessage="No machines found"
              options={machines.map((m) => ({
                value: String(m.id),
                label: m.category_name ? `${m.name} (${m.category_name})` : m.name,
                sublabel: m.assigned_operator ? `Operator: ${m.assigned_operator}` : undefined,
                keywords: `${m.name} ${m.category_name || ''} ${m.assigned_operator || ''}`,
              }))}
            />
            {machines.length === 0 && (
              <p className="text-[11.5px] text-amber-700 mt-1">
                No machines yet — add one first in <strong>Machine Management</strong>.
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Operator Name</label>
              <input
                type="text"
                value={assignOperator}
                onChange={(e) => setAssignOperator(e.target.value)}
                placeholder="Assigned pressman"
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Slip Date</label>
              <input
                type="date"
                value={assignDate}
                onChange={(e) => setAssignDate(e.target.value)}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">New Production Status</label>
            <SearchableSelect
              value={assignStatus}
              onChange={(val) => setAssignStatus(val as JobOrderStatus)}
              ariaLabel="New production status"
              placeholder="Select status"
              searchPlaceholder="Search status..."
              options={(['Assigned', 'In Production', 'On Hold', 'Completed', 'Ready for Delivery'] as JobOrderStatus[]).map((s) => ({
                value: s,
                label: s,
              }))}
            />
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Production Notes (for Operator)</label>
            <textarea
              rows={3}
              value={assignNotes}
              onChange={(e) => setAssignNotes(e.target.value)}
              placeholder="Colour proofing instructions, ink order, waste allowance, packing..."
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setAssignOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">
              Cancel
            </button>
            <button
              type="submit"
              disabled={assigning}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer"
            >
              <ClipboardCheck className="w-4 h-4" />
              {assigning ? 'Generating...' : 'Assign & Generate Slip'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* STRICTLY PRODUCTION-ONLY COMPACT THERMAL MACHINE SLIP PREVIEW (ZERO FINANCIAL DATA) */}
      <Dialog
        open={Boolean(slipPreview)}
        onClose={() => setSlipPreview(null)}
        title={slipPreview ? `Production Slip — ${slipPreview.slip_number}` : 'Production Slip'}
        description="Compact 80mm thermal press-floor copy. Financial details are strictly excluded."
        maxWidthClass="max-w-md"
      >
        {slipPreview && (
          <div className="space-y-4">
            <div className="thermal-slip-print max-w-[330px] mx-auto bg-white border border-slate-300 rounded-md px-3.5 py-3 text-slate-900 font-mono text-[11px] leading-[1.4] shadow-sm">
              <div className="text-center border-b-2 border-[#1D4ED8] pb-2 mb-2">
                <OfficialLogo className="h-9 w-auto mx-auto mb-1" />
                <div className="text-[10px] font-bold tracking-[0.08em] uppercase text-slate-800">
                  Machine Production Slip
                </div>
                {slipPreview.reprint_count > 0 && (
                  <div className="text-[9.5px] font-bold uppercase text-slate-900 mt-0.5">
                    Reprint Copy #{slipPreview.reprint_count}
                  </div>
                )}
              </div>

              <div className="space-y-0.5 text-[10.5px]">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Slip #</span>
                  <span className="font-bold text-right break-all">{slipPreview.slip_number}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Job Order</span>
                  <span className="font-bold text-right">{slipPreview.order_number}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Date</span>
                  <span className="font-bold text-right">{formatDisplayDate(slipPreview.slip_date, dateFormat)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Delivery</span>
                  <span className="font-bold text-right">{formatDisplayDate(slipPreview.delivery_date, dateFormat)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Customer</span>
                  <span className="font-bold text-right">{slipPreview.customer_name || '—'}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Machine</span>
                  <span className="font-bold text-right">{slipPreview.machine_name || 'Unassigned'}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-600 shrink-0">Operator</span>
                  <span className="font-bold text-right">{slipPreview.operator_name || '—'}</span>
                </div>
              </div>

              <div className="border-t border-dashed border-slate-500 my-2 pt-1.5">
                <div className="flex justify-between text-[9.5px] font-bold uppercase tracking-wider text-slate-800 mb-1">
                  <span>Production Items</span>
                  <span>Qty</span>
                </div>
                <div className="divide-y divide-slate-200">
                  {slipPreview.items.map((it, idx) => {
                    const paperLine = [it.product_size || 'Standard', it.paper_type, it.gsm, it.paper_size]
                      .filter(Boolean)
                      .join(' · ');
                    const finishLine = [it.printing_colours, it.printing_sides, it.finishing]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <div key={idx} className="py-1.5">
                        <div className="flex items-start justify-between gap-2 font-bold text-slate-950">
                          <span className="leading-tight">{it.product_name}</span>
                          <span className="shrink-0 whitespace-nowrap">{it.quantity.toLocaleString()} {it.unit}</span>
                        </div>
                        {paperLine && (
                          <div className="text-[9.5px] text-slate-700 mt-0.5 leading-tight">{paperLine}</div>
                        )}
                        {finishLine && (
                          <div className="text-[9.5px] text-slate-700 mt-0.5 leading-tight">{finishLine}</div>
                        )}
                        {it.special_instructions && (
                          <div className="text-[9.5px] italic text-slate-900 mt-0.5 leading-tight">
                            Note: {it.special_instructions}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {slipPreview.production_notes && (
                <div className="border-t border-dashed border-slate-500 pt-1.5 mt-1.5 text-[10px]">
                  <div className="font-bold uppercase text-[9.5px]">Press Notes:</div>
                  <div className="text-slate-800 leading-tight mt-0.5">{slipPreview.production_notes}</div>
                </div>
              )}

              <div className="border-t border-dashed border-slate-500 mt-2 pt-2 text-[9.5px] space-y-2.5">
                <div className="text-center tracking-tight text-slate-800">
                  [ ] Proof &nbsp; [ ] Paper/GSM &nbsp; [ ] Colour &nbsp; [ ] Finish
                </div>
                <div className="flex items-end gap-1.5 text-[9.5px]">
                  <span className="shrink-0 text-slate-700">Wastage / Remarks:</span>
                  <span className="flex-1 border-b border-slate-500 h-3" />
                </div>
                <div className="grid grid-cols-2 gap-4 pt-4 text-center text-[9.5px] text-slate-700">
                  <div className="border-t border-slate-700 pt-0.5">Operator Sign</div>
                  <div className="border-t border-slate-700 pt-0.5">QC Check</div>
                </div>
              </div>

              <div className="border-t-2 border-slate-900 mt-2.5 pt-1.5 text-center text-[9px] font-bold tracking-wider uppercase text-slate-900">
                Shop Floor Copy — Internal Only
              </div>
            </div>

            <div className="no-print flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleReprintSlip(slipPreview)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors"
              >
                <RotateCw className="w-3.5 h-3.5" /> Reprint &amp; Print
              </button>
              <button
                type="button"
                onClick={() => printDocument({ kind: 'machine-slip', slip: slipPreview, settings })}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors"
              >
                <Printer className="w-3.5 h-3.5" /> Print Slip
              </button>
              <button
                type="button"
                onClick={() => exportMachineSlipPDF(slipPreview, settings, false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer transition-colors"
              >
                <Download className="w-3.5 h-3.5" /> Thermal PDF
              </button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Create Invoice from Job Order Dialog */}
      <Dialog
        open={invoiceModalOpen && Boolean(invoiceSourceOrder)}
        onClose={() => setInvoiceModalOpen(false)}
        title={invoiceSourceOrder ? `Create Invoice from ${invoiceSourceOrder.order_number}` : 'Create Invoice'}
        description="Customer, items, quantities, and rates are pre-filled. Adjust discounts/tax if authorized."
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleCreateInvoiceSubmit} className="space-y-4">
          {invoiceSourceOrder && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[13px]">
              <span className="font-semibold text-slate-900">{invoiceSourceOrder.customer_name}</span>
              <span className="text-slate-400 mx-2">·</span>
              <span className="font-mono text-[#1D4ED8]">{invoiceSourceOrder.order_number}</span>
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Invoice Date</label>
              <input type="date" value={invDate} onChange={(e) => setInvDate(e.target.value)} className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Due Date</label>
              <input type="date" value={invDueDate} onChange={(e) => setInvDueDate(e.target.value)} className="w-full px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Discount ({currency})</label>
              <input type="number" min={0} step="0.01" value={invDiscount} onChange={(e) => setInvDiscount(e.target.value)} className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-slate-600 mb-1">Tax ({currency})</label>
              <input type="number" min={0} step="0.01" value={invTax} onChange={(e) => setInvTax(e.target.value)} className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-[12.5px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                  <th className="py-2 px-3">Product Name</th>
                  <th className="py-2 px-3 w-28 text-right">Quantity</th>
                  <th className="py-2 px-3 w-28 text-right">Rate</th>
                  <th className="py-2 px-3 w-36 text-right">Total Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invItems.map((it, idx) => (
                  <tr key={idx}>
                    <td className="py-2 px-3">
                      <input
                        type="text"
                        value={it.product_name}
                        onChange={(e) => setInvItems((prev) => prev.map((r, i) => (i === idx ? { ...r, product_name: e.target.value } : r)))}
                        className="w-full px-2 py-1 border border-slate-200 rounded"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={1}
                          value={it.quantity}
                          onChange={(e) => setInvItems((prev) => prev.map((r, i) => (i === idx ? { ...r, quantity: Number(e.target.value) } : r)))}
                          className="w-full px-2 py-1 text-right font-mono border border-slate-200 rounded"
                        />
                        <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {normalizeUnitDisplay(it.unit)}
                        </span>
                      </div>
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={it.unit_rate}
                        onChange={(e) => setInvItems((prev) => prev.map((r, i) => (i === idx ? { ...r, unit_rate: Number(e.target.value) } : r)))}
                        className="w-full px-2 py-1 text-right font-mono border border-slate-200 rounded"
                      />
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-semibold">
                      {formatCurrency(calculateJobOrderTotal(it.quantity, it.unit_rate), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-slate-600 mb-1">Invoice Notes</label>
            <input type="text" value={invNotes} onChange={(e) => setInvNotes(e.target.value)} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-200">
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
              <div>
                Invoice Total: <span className="font-mono font-bold text-[#1D4ED8]">{formatCurrency(invGrandTotal, currency)}</span>
              </div>
              <div>
                Advance Payment: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(invoiceSourceOrder?.total_paid ?? invoiceSourceOrder?.advance_received ?? 0, currency)}</span>
              </div>
              <div>
                Remaining Balance: <span className="font-mono font-bold text-amber-700">{formatCurrency(Math.max(0, invGrandTotal - (invoiceSourceOrder?.total_paid ?? invoiceSourceOrder?.advance_received ?? 0)), currency)}</span>
              </div>
            </div>
            <div className="flex gap-2 shrink-0">
              <button type="button" onClick={() => setInvoiceModalOpen(false)} className="px-4 py-2 text-[13px] text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingInvoice}
                className="px-4 py-2 text-[13px] font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer"
              >
                {creatingInvoice ? 'Issuing...' : 'Issue Invoice'}
              </button>
            </div>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
