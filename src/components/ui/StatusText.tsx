// Clean unboxed typographic status indicator (no candy pills or pulsing dots)
const STATUS_COLOR_MAP: Record<string, string> = {
  // Customer & general
  Active: 'text-emerald-700',
  Inactive: 'text-slate-500',
  Operational: 'text-emerald-700',
  Maintenance: 'text-amber-700',
  Offline: 'text-rose-700',

  // Part 2 Job Order production statuses
  Pending: 'text-amber-700',
  Assigned: 'text-blue-700',
  'In Production': 'text-indigo-700',
  'On Hold': 'text-orange-700',
  Completed: 'text-teal-700',
  'Ready for Delivery': 'text-emerald-700',
  Delivered: 'text-slate-700',
  Cancelled: 'text-rose-700',

  // Legacy aliases
  'In Pre-Press': 'text-blue-700',
  Printing: 'text-indigo-700',
  Finishing: 'text-cyan-700',
  Ready: 'text-emerald-700',

  // Invoices & Payroll
  Paid: 'text-emerald-700',
  'Partially Paid': 'text-amber-700',
  Partial: 'text-amber-700',
  Unpaid: 'text-rose-700',
  Void: 'text-slate-500',

  // Purchases
  Received: 'text-emerald-700',
  Ordered: 'text-blue-700',

  // Priority
  Urgent: 'text-rose-700',
  High: 'text-amber-700',
  Normal: 'text-slate-600',
};

export function StatusText({ status }: { status: string }) {
  const colorClass = STATUS_COLOR_MAP[status] || 'text-slate-700';
  return (
    <span className={`text-[12.5px] font-semibold whitespace-nowrap ${colorClass}`}>
      {status}
    </span>
  );
}
