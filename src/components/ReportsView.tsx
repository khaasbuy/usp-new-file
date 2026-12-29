import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Printer,
  RefreshCw,
  Search,
  User,
  X,
} from 'lucide-react';
import { StatusText } from './ui/StatusText';
import { SearchableSelect } from './ui/SearchableSelect';
import { apiFetch } from '../lib/api';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import {
  exportAnalyticsExcel,
  exportAnalyticsReportPDF,
  exportBusinessSummaryPDF,
  exportPendingPaymentsExcel,
  type AnalyticsPdfKind,
} from '../lib/exports';
import { printDocument } from '../lib/print';
import type { AnalyticsReportData, CompanySettings, DashboardData } from '../types/erp';

const PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'this_week', label: 'This Week' },
  { id: 'this_month', label: 'This Month' },
  { id: 'last_month', label: 'Last Month' },
  { id: 'this_year', label: 'This Year' },
  { id: 'custom', label: 'Custom Range' },
] as const;

type ReportTab = AnalyticsPdfKind;

const REPORT_OPTIONS: Array<{ id: ReportTab; label: string }> = [
  { id: 'overview', label: 'Overview & P&L' },
  { id: 'customers', label: 'Customer Sales' },
  { id: 'products', label: 'Product Sales' },
  { id: 'production', label: 'Machines & Jobs' },
  { id: 'pending', label: 'Pending Payments' },
  { id: 'expenses', label: 'Expenses' },
  { id: 'salaries', label: 'Salaries' },
  { id: 'suppliers', label: 'Suppliers' },
  { id: 'methods', label: 'Payment Methods' },
];

const CHART_COLORS = ['#1D4ED8', '#0B1F3A', '#0D9488', '#2563EB', '#D97706', '#64748B', '#0284C7'];

interface ReportsViewProps {
  dashboard: DashboardData | null;
  settings: CompanySettings;
  onToast: (message: string, tone?: 'success' | 'error') => void;
  onOpenInvoice?: (invoiceId: number) => void;
  onOpenCustomer?: (customerId: number) => void;
}

export function ReportsView({
  dashboard,
  settings,
  onToast,
  onOpenInvoice,
  onOpenCustomer,
}: ReportsViewProps) {
  const [preset, setPreset] = useState<string>('this_year');
  const [customFrom, setCustomFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-01-01`;
  });
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [tab, setTab] = useState<ReportTab>('overview');
  const [data, setData] = useState<AnalyticsReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const requestSeqRef = useRef(0);

  // Pending Payments report filters
  const [pendingSearch, setPendingSearch] = useState('');
  const [pendingCustomerId, setPendingCustomerId] = useState('');
  const [pendingStatusFilter, setPendingStatusFilter] = useState<'all' | 'Unpaid' | 'Partially Paid' | 'Overdue'>('all');
  const [pendingFromDate, setPendingFromDate] = useState('');
  const [pendingToDate, setPendingToDate] = useState('');

  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const isInvalidCustomRange = preset === 'custom' && Boolean(customFrom && customTo && customFrom > customTo);

  const loadAnalytics = useCallback(async () => {
    if (isInvalidCustomRange) {
      setLoading(false);
      setError('Start date cannot be after end date. Please choose a valid custom date range.');
      return;
    }
    const reqId = ++requestSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ preset });
      if (preset === 'custom') {
        params.set('from', customFrom);
        params.set('to', customTo);
      }
      const res = await apiFetch<AnalyticsReportData>(`/api/reports/analytics?${params.toString()}`);
      if (reqId !== requestSeqRef.current) return;
      setData(res);
    } catch (err) {
      if (reqId !== requestSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Unable to load reports';
      setError(msg);
      onToast(msg, 'error');
    } finally {
      if (reqId === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [preset, customFrom, customTo, isInvalidCustomRange, onToast]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const pendingCustomerOptions = useMemo(() => {
    const map = new Map<string, { value: string; label: string; sublabel?: string; keywords: string }>();
    for (const inv of data?.pending_invoices || []) {
      const key = String(inv.customer_id);
      if (!map.has(key)) {
        map.set(key, {
          value: key,
          label: `${inv.customer_name} (${inv.customer_code})`,
          sublabel: inv.customer_mobile || undefined,
          keywords: `${inv.customer_name} ${inv.customer_code} ${inv.customer_mobile || ''} ${inv.customer_company || ''}`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [data?.pending_invoices]);

  const hasOverduePending = useMemo(
    () => (data?.pending_invoices || []).some((inv) => Boolean(inv.is_overdue)),
    [data?.pending_invoices]
  );

  const filteredPendingInvoices = useMemo(() => {
    const q = pendingSearch.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return (data?.pending_invoices || []).filter((inv) => {
      if (pendingCustomerId && String(inv.customer_id) !== pendingCustomerId) return false;
      if (pendingStatusFilter === 'Unpaid' && inv.status !== 'Unpaid') return false;
      if (pendingStatusFilter === 'Partially Paid' && inv.status !== 'Partially Paid') return false;
      if (pendingStatusFilter === 'Overdue' && !inv.is_overdue) return false;
      if (pendingFromDate && inv.invoice_date < pendingFromDate) return false;
      if (pendingToDate && inv.invoice_date > pendingToDate) return false;
      if (q) {
        const hay = `${inv.invoice_number} ${inv.customer_name} ${inv.customer_code} ${inv.customer_company || ''} ${inv.customer_mobile || ''}`.toLowerCase();
        const digits = (inv.customer_mobile || '').replace(/\D/g, '');
        if (!hay.includes(q) && !(qDigits.length >= 2 && digits.includes(qDigits))) {
          return false;
        }
      }
      return true;
    });
  }, [data?.pending_invoices, pendingSearch, pendingCustomerId, pendingStatusFilter, pendingFromDate, pendingToDate]);

  const pendingSummary = useMemo(() => {
    const totalPending = filteredPendingInvoices.reduce((s, inv) => s + Number(inv.balance || 0), 0);
    const totalInvoiced = filteredPendingInvoices.reduce((s, inv) => s + Number(inv.total_amount || 0), 0);
    const totalPaid = filteredPendingInvoices.reduce((s, inv) => s + Number(inv.paid_amount || 0), 0);
    const uniqueCustomers = new Set(filteredPendingInvoices.map((inv) => inv.customer_id)).size;
    const partiallyPaidCount = filteredPendingInvoices.filter((inv) => inv.status === 'Partially Paid').length;
    const overdueCount = filteredPendingInvoices.filter((inv) => Boolean(inv.is_overdue)).length;
    return {
      totalPending: Math.round(totalPending * 100) / 100,
      totalInvoiced: Math.round(totalInvoiced * 100) / 100,
      totalPaid: Math.round(totalPaid * 100) / 100,
      totalInvoices: filteredPendingInvoices.length,
      uniqueCustomers,
      partiallyPaidCount,
      overdueCount,
    };
  }, [filteredPendingInvoices]);

  const hasPendingFilters = Boolean(
    pendingSearch.trim() || pendingCustomerId || pendingStatusFilter !== 'all' || pendingFromDate || pendingToDate
  );

  function clearPendingFilters() {
    setPendingSearch('');
    setPendingCustomerId('');
    setPendingStatusFilter('all');
    setPendingFromDate('');
    setPendingToDate('');
  }

  function getExportData(): AnalyticsReportData | null {
    if (!data) return null;
    if (tab !== 'pending') return data;
    return {
      ...data,
      pending_invoices: filteredPendingInvoices,
    };
  }

  function handleDownloadSelectedPdf() {
    const exportData = getExportData();
    if (!exportData || downloadingPdf || isInvalidCustomRange) return;
    setDownloadingPdf(true);
    try {
      exportAnalyticsReportPDF(exportData, tab, settings, 'download');
      const reportName = REPORT_OPTIONS.find((opt) => opt.id === tab)?.label ?? 'Report';
      onToast(`${reportName} PDF downloaded.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate PDF report.';
      onToast(msg, 'error');
    } finally {
      setDownloadingPdf(false);
    }
  }

  function handlePrintSelectedReport() {
    const exportData = getExportData();
    if (!exportData || isInvalidCustomRange) return;
    printDocument({ kind: 'analytics-report', data: exportData, tab, settings });
  }

  function handleDownloadExcel() {
    if (!data || isInvalidCustomRange) return;
    try {
      if (tab === 'pending') {
        exportPendingPaymentsExcel(filteredPendingInvoices, currency, dateFormat);
        onToast('Pending Payments Excel report downloaded.', 'success');
      } else {
        exportAnalyticsExcel(data, currency);
        onToast('Analytics Excel workbook downloaded.', 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to export Excel report.';
      onToast(msg, 'error');
    }
  }

  function handleDownloadSummaryPdf() {
    if (!dashboard) return;
    try {
      exportBusinessSummaryPDF(dashboard, settings);
      onToast('Executive summary PDF downloaded.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate summary PDF.';
      onToast(msg, 'error');
    }
  }

  const tabs: Array<{ id: ReportTab; label: string }> = REPORT_OPTIONS.map((opt) => ({
    id: opt.id,
    label: opt.id === 'pending' ? `Pending Payments (${data?.pending_invoices.length ?? 0})` : opt.label,
  }));

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header & Exports */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[22px] font-bold text-[#0F172A] tracking-tight">Reports &amp; Analytics</h2>
          <p className="text-[13px] text-slate-500 mt-0.5 truncate">
            Live SQL business intelligence across sales, cash flow, receivables, expenses, payroll, and production.
          </p>
        </div>
        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-2 shrink-0">
            <label htmlFor="report-pdf-select" className="text-[12px] font-medium text-slate-500 whitespace-nowrap">
              Report
            </label>
            <SearchableSelect
              id="report-pdf-select"
              value={tab}
              onChange={(val) => setTab(val as ReportTab)}
              ariaLabel="Select Report"
              compact
              className="w-48 sm:w-52"
              searchPlaceholder="Search report..."
              options={REPORT_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label }))}
            />
          </div>
          <button
            type="button"
            disabled={!data || loading || isInvalidCustomRange}
            onClick={handlePrintSelectedReport}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
          <button
            type="button"
            disabled={!data || loading || downloadingPdf || isInvalidCustomRange}
            onClick={handleDownloadSelectedPdf}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingPdf ? 'Generating...' : 'Download PDF'}
          </button>
          <button
            type="button"
            disabled={!data || loading || isInvalidCustomRange}
            onClick={handleDownloadExcel}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Excel
          </button>
          {dashboard && (
            <button
              type="button"
              onClick={handleDownloadSummaryPdf}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-[#0B1F3A] hover:bg-[#112C52] text-white rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Summary
            </button>
          )}
        </div>
      </div>

      {/* Period Preset Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                preset === p.id
                  ? 'bg-[#0B1F3A] text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {preset === 'custom' && (
            <>
              <input
                type="date"
                aria-label="Start date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="px-2.5 py-1.5 text-[12.5px] border border-slate-300 rounded-lg"
              />
              <span className="text-[12px] text-slate-500">to</span>
              <input
                type="date"
                aria-label="End date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="px-2.5 py-1.5 text-[12.5px] border border-slate-300 rounded-lg"
              />
            </>
          )}
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[13px]">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <KpiBox label="Total Invoiced Sales" value={formatCurrency(data.summary.total_sales, currency)} sub={`${data.summary.invoice_count} issued invoices`} accent="blue" />
            <KpiBox label="Cash Payments Received" value={formatCurrency(data.summary.total_payments, currency)} sub={`${data.summary.payment_count} receipts`} accent="emerald" />
            <KpiBox label="Outstanding Receivables" value={formatCurrency(data.summary.outstanding_receivables, currency)} sub="All-time customer net balance" accent="amber" />
            <KpiBox label="Operating Expenses" value={formatCurrency(data.summary.total_expenses, currency)} sub={`Purchases: ${formatCurrency(data.summary.total_purchases, currency)}`} accent="rose" />
            <KpiBox label="Supplier Purchases" value={formatCurrency(data.summary.total_purchases, currency)} sub={`Paid: ${formatCurrency(data.summary.supplier_paid_in_period, currency)}`} accent="slate" />
            <KpiBox label="Employee Salaries Paid" value={formatCurrency(data.summary.total_salaries, currency)} sub="Disbursed in period" accent="slate" />
            <KpiBox label="Net Profit (Accrual)" value={formatCurrency(data.summary.net_profit, currency)} sub="Sales − Purchases − Expenses" accent={data.summary.net_profit >= 0 ? 'emerald' : 'rose'} />
            <KpiBox label="Net Cash Flow" value={formatCurrency(data.summary.net_cash_flow, currency)} sub="Cash In − Expenses − Supplier Paid" accent={data.summary.net_cash_flow >= 0 ? 'blue' : 'rose'} />
          </div>

          <div className="bg-blue-50/70 border border-blue-200 rounded-xl px-4 py-3 flex items-start gap-2.5 text-[12.5px] text-slate-700 leading-relaxed">
            <Info className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-slate-900">Accounting Basis ({data.period.label}: {data.period.from} → {data.period.to}): </span>
              {data.accounting_note}
            </div>
          </div>

          {/* Sub-report Tabs */}
          <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-2.5 py-2.5 text-[12.5px] font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  tab === t.id
                    ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Overview & Charts */}
          {tab === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h3 className="text-[14.5px] font-semibold text-slate-900 mb-3">Sales Trend ({data.period.label})</h3>
                {data.daily_sales.length === 0 ? (
                  <EmptyChart label="No issued invoices in this period." />
                ) : (
                  <div className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={data.daily_sales}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                        <Tooltip formatter={(val) => formatCurrency(Number(val ?? 0), currency)} />
                        <Bar dataKey="sales" name="Invoiced Sales" fill="#1D4ED8" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h3 className="text-[14.5px] font-semibold text-slate-900 mb-3">Payment Methods Share</h3>
                {data.payment_methods.length === 0 ? (
                  <EmptyChart label="No payments recorded in this period." />
                ) : (
                  <div className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={data.payment_methods}
                          dataKey="total"
                          nameKey="method"
                          cx="50%"
                          cy="50%"
                          outerRadius={70}
                          label={({ name }) => String(name)}
                        >
                          {data.payment_methods.map((_, i) => (
                            <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(val) => formatCurrency(Number(val ?? 0), currency)} />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h3 className="text-[14.5px] font-semibold text-slate-900 mb-3">Top Customers by Invoiced Sales</h3>
                {data.customer_sales.length === 0 ? (
                  <EmptyChart label="No customer invoices in this period." />
                ) : (
                  <div className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={data.customer_sales.slice(0, 6)} layout="vertical" margin={{ left: 16 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis type="number" tick={{ fontSize: 11, fill: '#64748B' }} />
                        <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11, fill: '#334155' }} />
                        <Tooltip formatter={(val) => formatCurrency(Number(val ?? 0), currency)} />
                        <Bar dataKey="sales" name="Sales" fill="#0B1F3A" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h3 className="text-[14.5px] font-semibold text-slate-900 mb-3">Job Order Status Distribution</h3>
                {data.job_status_breakdown.length === 0 ? (
                  <EmptyChart label="No job orders created in this period." />
                ) : (
                  <div className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={data.job_status_breakdown}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="status" tick={{ fontSize: 10.5, fill: '#64748B' }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Orders" fill="#0D9488" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'customers' && (
            <DataTableCard
              title="Customer-wise Sales Report"
              headers={['Code', 'Customer', 'Company', 'Invoices', 'Total Sales', 'Paid', 'Unpaid']}
              alignRight={[3, 4, 5, 6]}
              rows={data.customer_sales.map((r) => [
                r.customer_code, r.name, r.company_name || '—', String(r.invoice_count),
                formatCurrency(r.sales, currency), formatCurrency(r.paid, currency), formatCurrency(r.unpaid, currency),
              ])}
            />
          )}

          {tab === 'products' && (
            <DataTableCard
              title="Product-wise Sales Report"
              headers={['Product / Print Item', 'Invoices', 'Total Quantity', 'Revenue']}
              alignRight={[1, 2, 3]}
              rows={data.product_sales.map((p) => [
                p.product_name, String(p.invoice_count), Number(p.total_qty).toLocaleString(),
                formatCurrency(p.revenue, currency),
              ])}
            />
          )}

          {tab === 'production' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <DataTableCard
                title="Machine-wise Job Orders"
                headers={['Machine', 'Total Orders', 'Active Jobs', 'Total Qty']}
                alignRight={[1, 2, 3]}
                rows={data.machine_orders.map((m) => [
                  m.machine_name, String(m.order_count), String(m.active_count), Number(m.total_qty).toLocaleString(),
                ])}
              />
              <DataTableCard
                title="Job Order Status Summary"
                headers={['Status', 'Order Count', 'Order Value']}
                alignRight={[1, 2]}
                rows={data.job_status_breakdown.map((s) => [
                  s.status, String(s.count), formatCurrency(s.value, currency),
                ])}
              />
            </div>
          )}

          {tab === 'pending' && (
            <div className="space-y-4">
              {/* Summary Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                <KpiBox
                  label="Total Pending Amount"
                  value={formatCurrency(pendingSummary.totalPending, currency)}
                  sub={`Out of ${formatCurrency(pendingSummary.totalInvoiced, currency)} invoiced`}
                  accent="rose"
                />
                <KpiBox
                  label="Total Pending Invoices"
                  value={String(pendingSummary.totalInvoices)}
                  sub={pendingSummary.overdueCount > 0 ? `${pendingSummary.overdueCount} overdue` : 'No overdue invoices'}
                  accent="blue"
                />
                <KpiBox
                  label="Customers with Pending Payments"
                  value={String(pendingSummary.uniqueCustomers)}
                  sub="Unique accounts with balances"
                  accent="slate"
                />
                <KpiBox
                  label="Partially Paid Invoices"
                  value={String(pendingSummary.partiallyPaidCount)}
                  sub={`${formatCurrency(pendingSummary.totalPaid, currency)} received so far`}
                  accent="amber"
                />
              </div>

              {/* Search, Filters & Quick Actions */}
              <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_220px_170px] gap-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={pendingSearch}
                      onChange={(e) => setPendingSearch(e.target.value)}
                      placeholder="Search by customer name, invoice #, code, or phone..."
                      aria-label="Search pending payments"
                      className="w-full pl-9 pr-3 py-2 text-[13px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
                    />
                  </div>
                  <SearchableSelect
                    value={pendingCustomerId}
                    onChange={setPendingCustomerId}
                    ariaLabel="Filter by customer"
                    placeholder="All Customers"
                    searchPlaceholder="Search customer..."
                    emptyMessage="No customers found"
                    clearable
                    options={[
                      { value: '', label: 'All Customers' },
                      ...pendingCustomerOptions,
                    ]}
                  />
                  <SearchableSelect
                    value={pendingStatusFilter}
                    onChange={(val) =>
                      setPendingStatusFilter((val || 'all') as 'all' | 'Unpaid' | 'Partially Paid' | 'Overdue')
                    }
                    ariaLabel="Filter by payment status"
                    placeholder="All Statuses"
                    searchPlaceholder="Search status..."
                    clearable
                    clearValue="all"
                    options={[
                      { value: 'all', label: 'All Statuses' },
                      { value: 'Unpaid', label: 'Unpaid' },
                      { value: 'Partially Paid', label: 'Partially Paid' },
                      ...(hasOverduePending || pendingStatusFilter === 'Overdue'
                        ? [{ value: 'Overdue', label: 'Overdue' }]
                        : []),
                    ]}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-slate-100">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-medium text-slate-500">Invoice Date:</span>
                    <input
                      type="date"
                      value={pendingFromDate}
                      onChange={(e) => setPendingFromDate(e.target.value)}
                      aria-label="Filter from invoice date"
                      className="px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-200 rounded-lg"
                    />
                    <span className="text-[12px] text-slate-400">to</span>
                    <input
                      type="date"
                      value={pendingToDate}
                      onChange={(e) => setPendingToDate(e.target.value)}
                      aria-label="Filter to invoice date"
                      className="px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-200 rounded-lg"
                    />
                    {hasPendingFilters && (
                      <button
                        type="button"
                        onClick={clearPendingFilters}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        Clear Filters
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={loading || filteredPendingInvoices.length === 0}
                      onClick={handlePrintSelectedReport}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Report
                    </button>
                    <button
                      type="button"
                      disabled={loading || filteredPendingInvoices.length === 0}
                      onClick={handleDownloadExcel}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      Export Excel
                    </button>
                    <button
                      type="button"
                      disabled={loading || downloadingPdf || filteredPendingInvoices.length === 0}
                      onClick={handleDownloadSelectedPdf}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Export PDF
                    </button>
                  </div>
                </div>
              </div>

              {/* Pending Invoices Table */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[14.5px] text-slate-900">
                    Pending Payments ({filteredPendingInvoices.length} {filteredPendingInvoices.length === 1 ? 'Invoice' : 'Invoices'})
                  </div>
                  <div className="text-[12px] text-slate-500">
                    Live balance calculated from recorded invoices &amp; payments (fully paid invoices excluded).
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[920px] text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                        <th className="py-2.5 px-4">Invoice #</th>
                        <th className="py-2.5 px-3">Invoice Date</th>
                        <th className="py-2.5 px-3">Customer</th>
                        <th className="py-2.5 px-3">Phone</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                        <th className="py-2.5 px-3 text-right">Paid</th>
                        <th className="py-2.5 px-3 text-right">Pending</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3">Due Date</th>
                        <th className="py-2.5 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-[13px]">
                      {filteredPendingInvoices.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="py-10 px-4 text-center text-slate-500">
                            {hasPendingFilters
                              ? 'No pending invoices match your search or filters.'
                              : 'All invoices are fully settled. No pending payments found.'}
                          </td>
                        </tr>
                      ) : (
                        filteredPendingInvoices.map((inv) => (
                          <tr key={inv.id ?? inv.invoice_number} className="hover:bg-slate-50">
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              {onOpenInvoice ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenInvoice(inv.id)}
                                  className="font-mono font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                                >
                                  {inv.invoice_number}
                                </button>
                              ) : (
                                <span className="font-mono font-medium text-[#1D4ED8]">{inv.invoice_number}</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[12px] text-slate-600 whitespace-nowrap">
                              {formatDisplayDate(inv.invoice_date, dateFormat)}
                            </td>
                            <td className="py-2.5 px-3">
                              {onOpenCustomer ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenCustomer(inv.customer_id)}
                                  className="text-left font-medium text-slate-900 hover:text-[#1D4ED8] hover:underline cursor-pointer"
                                >
                                  {inv.customer_name}
                                </button>
                              ) : (
                                <span className="font-medium text-slate-900">{inv.customer_name}</span>
                              )}
                              <div className="text-[11px] font-mono text-slate-400">{inv.customer_code}</div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[12px] text-slate-600 whitespace-nowrap">
                              {inv.customer_mobile || '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                              {formatCurrency(inv.total_amount, currency)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-emerald-700">
                              {formatCurrency(inv.paid_amount, currency)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap font-semibold text-rose-700">
                              {formatCurrency(inv.balance, currency)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div>
                                <StatusText status={inv.status} />
                                {inv.is_overdue && (
                                  <div className="text-[11px] font-semibold text-rose-700">
                                    Overdue ({inv.days_overdue}d)
                                  </div>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[12px] whitespace-nowrap">
                              {inv.due_date ? (
                                <span className={inv.is_overdue ? 'text-rose-700 font-medium' : 'text-slate-600'}>
                                  {formatDisplayDate(inv.due_date, dateFormat)}
                                </span>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {onOpenInvoice && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenInvoice(inv.id)}
                                    title="View Invoice"
                                    aria-label={`View invoice ${inv.invoice_number}`}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                                  >
                                    <FileText className="w-4 h-4" />
                                  </button>
                                )}
                                {onOpenCustomer && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenCustomer(inv.customer_id)}
                                    title="View Customer"
                                    aria-label={`View customer ${inv.customer_name}`}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                                  >
                                    <User className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {filteredPendingInvoices.length > 0 && (
                      <tfoot>
                        <tr className="bg-slate-50 border-t border-slate-200 text-[12.5px] font-semibold text-slate-900">
                          <td className="py-2.5 px-4">Total</td>
                          <td className="py-2.5 px-3 text-slate-500">{pendingSummary.totalInvoices} invoice(s)</td>
                          <td className="py-2.5 px-3 text-slate-500">{pendingSummary.uniqueCustomers} customer(s)</td>
                          <td className="py-2.5 px-3" />
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatCurrency(pendingSummary.totalInvoiced, currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-emerald-700">
                            {formatCurrency(pendingSummary.totalPaid, currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-rose-700">
                            {formatCurrency(pendingSummary.totalPending, currency)}
                          </td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'expenses' && (
            <div className="space-y-4">
              <DataTableCard
                title="Expenses by Category"
                headers={['Category', 'Vouchers', 'Total Amount']}
                alignRight={[1, 2]}
                rows={data.expense_by_category.map((e) => [e.category, String(e.count), formatCurrency(e.total, currency)])}
              />
              <DataTableCard
                title="Detailed Operating Expenses"
                headers={['Voucher #', 'Date', 'Category', 'Title', 'Vendor', 'Method', 'Amount']}
                alignRight={[6]}
                rows={data.expenses_list.map((e) => [
                  e.expense_number, formatDisplayDate(e.expense_date, dateFormat), e.category,
                  e.title, e.vendor || '—', e.payment_method, formatCurrency(e.amount, currency),
                ])}
              />
            </div>
          )}

          {tab === 'salaries' && (
            <DataTableCard
              title="Employee Salary Disbursement Report"
              headers={['Code', 'Employee', 'Designation', 'Month', 'Base', 'Bonus', 'Advance', 'Deductions', 'Paid', 'Remaining', 'Status']}
              alignRight={[4, 5, 6, 7, 8, 9]}
              rows={data.salary_breakdown.map((s) => [
                s.employee_code, s.full_name, s.designation, s.month_label,
                formatCurrency(s.base_salary, currency), formatCurrency(s.bonus, currency),
                formatCurrency(s.advance_amount, currency), formatCurrency(s.deductions, currency),
                formatCurrency(s.paid_amount, currency), formatCurrency(s.remaining_salary, currency), s.status,
              ])}
            />
          )}

          {tab === 'suppliers' && (
            <div className="space-y-4">
              <DataTableCard
                title="Supplier Purchases Summary"
                headers={['Code', 'Supplier', 'Orders', 'Purchased', 'Paid', 'Pending Payable']}
                alignRight={[2, 3, 4, 5]}
                rows={data.supplier_purchases.map((s) => [
                  s.supplier_code, s.company_name || s.name, String(s.purchase_count),
                  formatCurrency(s.total_purchased, currency), formatCurrency(s.total_paid, currency),
                  formatCurrency(s.pending, currency),
                ])}
              />
              <DataTableCard
                title="Purchase Order Log"
                headers={['PO #', 'Date', 'Supplier', 'Item', 'Qty', 'Total', 'Paid', 'Remaining', 'Status']}
                alignRight={[4, 5, 6, 7]}
                rows={data.purchases_list.map((p) => [
                  p.purchase_number, formatDisplayDate(p.purchase_date, dateFormat),
                  p.company_name || p.supplier_name, p.item_description, String(p.quantity),
                  formatCurrency(p.total_amount, currency), formatCurrency(p.paid_amount, currency),
                  formatCurrency(p.remaining_amount, currency), p.status,
                ])}
              />
            </div>
          )}

          {tab === 'methods' && (
            <DataTableCard
              title="Collections by Payment Method"
              headers={['Payment Method', 'Receipt Count', 'Total Collected']}
              alignRight={[1, 2]}
              rows={data.payment_methods.map((m) => [
                m.method, String(m.count), formatCurrency(m.total, currency),
              ])}
            />
          )}
        </>
      )}

      {!data && loading && (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-[13.5px] text-slate-500">
          Calculating analytics from live database...
        </div>
      )}

    </div>
  );
}

function KpiBox({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub: string;
  accent: 'blue' | 'emerald' | 'amber' | 'rose' | 'slate';
}) {
  const valueTone = {
    blue: 'text-[#1D4ED8]',
    emerald: 'text-emerald-700',
    amber: 'text-amber-700',
    rose: 'text-rose-700',
    slate: 'text-slate-900',
  }[accent];

  return (
    <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
      <div className="text-[12px] font-medium text-slate-500">{label}</div>
      <div className={`text-[18px] font-bold font-mono tabular-nums mt-1 ${valueTone}`}>{value}</div>
      <div className="text-[11.5px] text-slate-400 mt-0.5 truncate">{sub}</div>
    </div>
  );
}

function EmptyChart({ label }: { label: string }) {
  return (
    <div className="h-[260px] flex items-center justify-center text-[13px] text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-200">
      {label}
    </div>
  );
}

function DataTableCard({
  title,
  headers,
  rows,
  alignRight = [],
}: {
  title: string;
  headers: string[];
  rows: string[][];
  alignRight?: number[];
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-[14.5px] text-slate-900">
        {title}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              {headers.map((h, i) => (
                <th key={h} className={`py-2.5 px-4 whitespace-nowrap ${alignRight.includes(i) ? 'text-right' : ''}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={headers.length} className="py-8 text-center text-slate-500">
                  No records match the selected date range.
                </td>
              </tr>
            ) : (
              rows.map((r, idx) => (
                <tr key={idx} className="hover:bg-slate-50">
                  {r.map((cell, ci) => (
                    <td
                      key={ci}
                      className={`py-2.5 px-4 whitespace-nowrap ${
                        alignRight.includes(ci) ? 'text-right font-mono tabular-nums' : 'text-slate-700'
                      }`}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
