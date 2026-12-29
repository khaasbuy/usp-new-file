import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  BarChart3,
  ClipboardPlus,
  FilePlus2,
  ReceiptText,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { StatusText } from './ui/StatusText';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import type { CompanySettings, DashboardData, NavModuleId } from '../types/erp';

const STATUS_CHART_COLORS: Record<string, string> = {
  Delivered: '#1E3A8A',
  'In Production': '#1D4ED8',
  Assigned: '#3B82F6',
  'On Hold': '#EA580C',
  Completed: '#0D9488',
  'Ready for Delivery': '#059669',
  Pending: '#D97706',
  Cancelled: '#DC2626',
};

interface DashboardViewProps {
  data: DashboardData | null;
  loading: boolean;
  settings: Partial<CompanySettings>;
  onNavigate: (module: NavModuleId) => void;
  onQuickAction: (
    action:
      | 'add-customer'
      | 'new-order'
      | 'new-invoice'
      | 'record-payment'
      | 'add-expense'
      | 'add-employee'
  ) => void;
}

export function DashboardView({
  data,
  loading,
  settings,
  onNavigate,
  onQuickAction,
}: DashboardViewProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  if (loading && !data) {
    return (
      <div className="space-y-5 max-w-[1440px] mx-auto">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
          {Array.from({ length: 7 }).map((_, i) => (
            <div
              key={i}
              className={`${i === 6 ? 'sm:col-span-2 lg:col-span-2' : ''} h-[112px] bg-white border border-slate-200 rounded-xl animate-pulse`}
            />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="h-[290px] bg-white border border-slate-200 rounded-xl animate-pulse" />
          <div className="h-[290px] bg-white border border-slate-200 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="max-w-[1440px] mx-auto bg-white border border-slate-200 rounded-xl p-10 text-center text-slate-600">
        Unable to load dashboard metrics. Please refresh.
      </div>
    );
  }

  const { kpis, monthly_overview, job_status_breakdown, recent_orders } = data;
  const restricted = Boolean(data.financials_restricted);

  const kpiCards = [
    {
      label: 'Total Sales',
      value: restricted ? 'Restricted' : formatCurrency(kpis.total_sales, currency),
      hint: restricted
        ? 'Financial permission required'
        : `This month ${formatCurrency(kpis.current_month_sales, currency, true)}`,
      icon: TrendingUp,
      accent: restricted ? 'text-slate-400' : 'text-[#1D4ED8]',
      iconBg: restricted ? 'bg-slate-100 text-slate-400' : 'bg-blue-50 text-[#1D4ED8]',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('invoices')),
    },
    {
      label: 'Payments Received',
      value: restricted ? 'Restricted' : formatCurrency(kpis.payments_received, currency),
      hint: restricted
        ? 'Financial permission required'
        : kpis.total_sales > 0
          ? `${Math.min(100, Math.round((kpis.payments_received / kpis.total_sales) * 100))}% of invoiced sales`
          : 'No invoices yet',
      icon: Wallet,
      accent: restricted ? 'text-slate-400' : 'text-emerald-700',
      iconBg: restricted ? 'bg-slate-100 text-slate-400' : 'bg-emerald-50 text-emerald-700',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('payments')),
    },
    {
      label: 'Pending Receivables',
      value: restricted ? 'Restricted' : formatCurrency(kpis.pending_receivables, currency),
      hint: restricted ? 'Financial permission required' : 'Includes opening balances',
      icon: ReceiptText,
      accent: restricted
        ? 'text-slate-400'
        : kpis.pending_receivables > 0
          ? 'text-amber-700'
          : 'text-emerald-700',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : kpis.pending_receivables > 0
          ? 'bg-amber-50 text-amber-700'
          : 'bg-emerald-50 text-emerald-700',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('customer-ledger')),
    },
    {
      label: 'Total Expenses',
      value: restricted ? 'Restricted' : formatCurrency(kpis.total_expenses, currency),
      hint: restricted
        ? 'Financial permission required'
        : `This month ${formatCurrency(kpis.current_month_expenses, currency, true)}`,
      icon: FilePlus2,
      accent: restricted ? 'text-slate-400' : 'text-rose-700',
      iconBg: restricted ? 'bg-slate-100 text-slate-400' : 'bg-rose-50 text-rose-700',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('expenses')),
    },
    {
      label: 'Active Job Orders',
      value: String(kpis.active_job_orders),
      hint: 'In production pipeline',
      icon: ClipboardPlus,
      accent: 'text-[#1D4ED8]',
      iconBg: 'bg-blue-50 text-[#1D4ED8]',
      onClick: () => onNavigate('job-orders'),
    },
    {
      label: 'Total Customers',
      value: String(kpis.total_customers),
      hint: 'Active client accounts',
      icon: Users,
      accent: 'text-[#0B1F3A]',
      iconBg: 'bg-slate-100 text-[#0B1F3A]',
      onClick: () => onNavigate('customers'),
    },
    {
      label: 'Monthly Profit',
      value: restricted ? 'Restricted' : formatCurrency(kpis.monthly_profit, currency),
      hint: restricted
        ? 'Financial metrics are hidden for your role'
        : 'Current month invoiced sales minus operating expenses',
      icon: BarChart3,
      accent: restricted
        ? 'text-slate-400'
        : kpis.monthly_profit >= 0
          ? 'text-emerald-700'
          : 'text-rose-700',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : kpis.monthly_profit >= 0
          ? 'bg-emerald-50 text-emerald-700'
          : 'bg-rose-50 text-rose-700',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('reports')),
    },
  ];

  const quickActions: Array<{
    label: string;
    icon: typeof UserPlus;
    primary?: boolean;
    onClick: () => void;
  }> = [
    { label: 'Add Customer', icon: UserPlus, primary: true, onClick: () => onQuickAction('add-customer') },
    { label: 'New Job Order', icon: ClipboardPlus, onClick: () => onQuickAction('new-order') },
    { label: 'New Invoice', icon: ReceiptText, onClick: () => onQuickAction('new-invoice') },
    { label: 'Record Payment', icon: Wallet, onClick: () => onQuickAction('record-payment') },
    { label: 'Add Expense', icon: FilePlus2, onClick: () => onQuickAction('add-expense') },
    { label: 'Add Employee', icon: Users, onClick: () => onQuickAction('add-employee') },
    { label: 'View Reports', icon: BarChart3, onClick: () => onNavigate('reports') },
  ];

  return (
    <div className="space-y-5 sm:space-y-6 max-w-[1440px] mx-auto">
      {/* Page Heading & Quick Actions */}
      <div className="flex flex-col gap-3.5 sm:gap-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-[20px] sm:text-[23px] font-bold text-[#0F172A] tracking-tight">
              Business Overview
            </h2>
            <p className="text-[13px] sm:text-[13.5px] text-slate-500 mt-0.5">
              Live figures calculated from active SQLite ledger, job order, and expense records.
            </p>
          </div>
          <div className="text-[12px] sm:text-[12.5px] text-slate-500 font-mono whitespace-nowrap shrink-0">
            Currency: {currency} · {settings.company_name || 'US PRINTINGS'}
          </div>
        </div>

        {/* Responsive Quick Actions Strip */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0 sm:flex-wrap erp-scroll">
          {quickActions.map((qa) => {
            const Icon = qa.icon;
            return (
              <button
                key={qa.label}
                type="button"
                onClick={qa.onClick}
                className={`inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  qa.primary
                    ? 'bg-[#1D4ED8] hover:bg-[#1E40AF] text-white shadow-sm'
                    : 'bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-800 border border-slate-200'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {qa.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 7 KPI Metric Cards */}
      <section
        aria-label="Key business metrics"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4"
      >
        {kpiCards.map((card, idx) => {
          const Icon = card.icon;
          const spanClass = idx === 6 ? 'sm:col-span-2 lg:col-span-2' : '';
          return (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className={`${spanClass} text-left bg-white border border-slate-200/90 hover:border-[#1D4ED8]/50 hover:shadow-sm rounded-xl p-4 sm:p-5 transition-all cursor-pointer group flex flex-col justify-between`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-[12.5px] sm:text-[13px] font-medium text-slate-500 group-hover:text-slate-700 transition-colors">
                  {card.label}
                </span>
                <span
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${card.iconBg}`}
                >
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <div
                className={`text-[21px] sm:text-[23px] xl:text-[25px] font-bold tracking-tight mt-2.5 tabular-nums font-mono ${card.accent}`}
              >
                {card.value}
              </div>
              <div className="text-[12px] text-slate-500 mt-1.5 flex items-center justify-between gap-2">
                <span className="truncate">{card.hint}</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#1D4ED8] transition-colors shrink-0" />
              </div>
            </button>
          );
        })}
      </section>

      {/* 4 Interactive Business Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {restricted ? (
          <div className="bg-white border border-slate-200/90 rounded-xl p-6 flex items-center justify-center text-center">
            <div>
              <p className="text-[14px] font-semibold text-slate-800">Financial charts restricted</p>
              <p className="text-[12.5px] text-slate-500 mt-1">
                Sales, expense, and collection analytics require billing or reporting permissions.
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Monthly Sales Overview */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5">
          <div className="mb-4">
            <h3 className="text-[15px] font-semibold text-slate-900">Monthly Sales Overview</h3>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              Invoiced commercial printing revenue over the last 6 months
            </p>
          </div>
          <div className="h-[220px] sm:h-[245px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthly_overview} margin={{ top: 6, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="month"
                  tick={{ fill: '#64748B', fontSize: 11.5 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#64748B', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  domain={[0, (max: number) => (max > 0 ? Math.ceil(max * 1.1) : 1000)]}
                  tickFormatter={(v) => {
                    const n = Number(v);
                    return n === 0 ? '0' : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`;
                  }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(29, 78, 216, 0.06)' }}
                  formatter={(value) => formatCurrency(Number(value), currency)}
                  contentStyle={{
                    borderRadius: 10,
                    border: '1px solid #E2E8F0',
                    fontSize: 12,
                    boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
                  }}
                />
                <Bar dataKey="sales" name="Sales" fill="#1D4ED8" radius={[5, 5, 0, 0]} maxBarSize={38} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Monthly Expenses */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5">
          <div className="mb-4">
            <h3 className="text-[15px] font-semibold text-slate-900">Monthly Expenses</h3>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              Raw paper stock, utilities, payroll, and press maintenance
            </p>
          </div>
          <div className="h-[220px] sm:h-[245px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthly_overview} margin={{ top: 6, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="month"
                  tick={{ fill: '#64748B', fontSize: 11.5 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#64748B', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  domain={[0, (max: number) => (max > 0 ? Math.ceil(max * 1.1) : 1000)]}
                  tickFormatter={(v) => {
                    const n = Number(v);
                    return n === 0 ? '0' : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`;
                  }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(11, 31, 58, 0.06)' }}
                  formatter={(value) => formatCurrency(Number(value), currency)}
                  contentStyle={{
                    borderRadius: 10,
                    border: '1px solid #E2E8F0',
                    fontSize: 12,
                    boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
                  }}
                />
                <Bar
                  dataKey="expenses"
                  name="Expenses"
                  fill="#0B1F3A"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={38}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Payment Collection vs Sales */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5">
          <div className="mb-4">
            <h3 className="text-[15px] font-semibold text-slate-900">Payment Collection</h3>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              Monthly cash &amp; bank receipts compared against invoiced sales
            </p>
          </div>
          <div className="h-[220px] sm:h-[245px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={monthly_overview} margin={{ top: 6, right: 10, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="month"
                  tick={{ fill: '#64748B', fontSize: 11.5 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#64748B', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  domain={[0, (max: number) => (max > 0 ? Math.ceil(max * 1.1) : 1000)]}
                  tickFormatter={(v) => {
                    const n = Number(v);
                    return n === 0 ? '0' : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`;
                  }}
                />
                <Tooltip
                  formatter={(value) => formatCurrency(Number(value), currency)}
                  contentStyle={{
                    borderRadius: 10,
                    border: '1px solid #E2E8F0',
                    fontSize: 12,
                    boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line
                  type="monotone"
                  dataKey="sales"
                  name="Invoiced Sales"
                  stroke="#1D4ED8"
                  strokeWidth={2.2}
                  dot={{ r: 3 }}
                />
                <Line
                  type="monotone"
                  dataKey="payments"
                  name="Payments Collected"
                  stroke="#059669"
                  strokeWidth={2.2}
                  dot={{ r: 3 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
          </>
        )}

        {/* Job Order Status */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5">
          <div className="mb-4">
            <h3 className="text-[15px] font-semibold text-slate-900">Job Order Status</h3>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              Current distribution across production stages
            </p>
          </div>
          <div className="h-[220px] sm:h-[245px] w-full flex items-center justify-center">
            {job_status_breakdown.length === 0 ? (
              <div className="text-center space-y-2 py-6">
                <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                  <ClipboardPlus className="w-5 h-5" />
                </div>
                <p className="text-[13px] text-slate-500">No job orders recorded yet.</p>
                <button
                  type="button"
                  onClick={() => onQuickAction('new-order')}
                  className="text-[12.5px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                >
                  Create your first job order
                </button>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={job_status_breakdown}
                    dataKey="count"
                    nameKey="status"
                    cx="50%"
                    cy="46%"
                    innerRadius={48}
                    outerRadius={76}
                    paddingAngle={2}
                  >
                    {job_status_breakdown.map((entry) => (
                      <Cell
                        key={entry.status}
                        fill={STATUS_CHART_COLORS[entry.status] || '#64748B'}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(val, _name, item) => [
                      restricted
                        ? `${val} orders`
                        : `${val} orders (${formatCurrency(Number(item?.payload?.amount || 0), currency)})`,
                      String(item?.payload?.status || ''),
                    ]}
                    contentStyle={{
                      borderRadius: 10,
                      border: '1px solid #E2E8F0',
                      fontSize: 12,
                      boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
                    }}
                  />
                  <Legend verticalAlign="bottom" height={32} wrapperStyle={{ fontSize: 11.5 }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </section>

      {/* Recent Orders Table */}
      <section className="bg-white border border-slate-200/90 rounded-xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-slate-900">Recent Orders</h3>
            <p className="text-[12.5px] text-slate-500 truncate">
              Latest printing job orders from the production floor
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('job-orders')}
            className="text-[13px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap shrink-0"
          >
            View all
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/90 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Job Order #</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Customer</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Product</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Amount</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {recent_orders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-4 text-center">
                    <div className="space-y-2">
                      <p className="text-[13.5px] text-slate-500">
                        No job orders found yet. Start by adding a customer or creating a job order.
                      </p>
                      <button
                        type="button"
                        onClick={() => onQuickAction('new-order')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer transition-colors"
                      >
                        <ClipboardPlus className="w-4 h-4" />
                        New Job Order
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                recent_orders.map((order) => (
                  <tr key={order.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 sm:px-5 font-mono text-[13px] font-semibold text-[#1D4ED8] whitespace-nowrap">
                      {order.order_number}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{order.customer_name}</div>
                      {order.customer_company && (
                        <div className="text-[12px] text-slate-500 truncate max-w-[220px]">
                          {order.customer_company}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-700 max-w-[260px] truncate">
                      {order.product_name}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                      {restricted ? (
                        <span className="text-slate-400 text-[12px]">Restricted</span>
                      ) : (
                        formatCurrency(order.total_amount, currency)
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <StatusText status={order.status} />
                    </td>
                    <td className="py-3 px-4 sm:px-5 text-right text-slate-600 font-mono text-[12.5px] whitespace-nowrap">
                      {formatDisplayDate(order.order_date, dateFormat)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
