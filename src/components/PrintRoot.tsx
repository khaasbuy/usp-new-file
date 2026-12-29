import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { OfficialLogo } from './BrandMark';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import {
  clearPrintDocument,
  subscribePrintDocument,
  type AnalyticsPrintTab,
  type PrintableDocument,
} from '../lib/print';
import type {
  AnalyticsReportData,
  CompanySettings,
  CustomerProfileData,
  DashboardData,
  Expense,
  Invoice,
  JobOrder,
  JobOrderItem,
  MachineSlip,
  Payment,
  Purchase,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
} from '../types/erp';

const REPORT_LABELS: Record<AnalyticsPrintTab, string> = {
  overview: 'Overview & P&L Report',
  customers: 'Customer Sales Report',
  products: 'Product Sales Report',
  production: 'Machines & Jobs Report',
  pending: 'Pending Payments Report',
  expenses: 'Expenses Report',
  salaries: 'Salaries Report',
  suppliers: 'Suppliers & Purchases Report',
  methods: 'Payment Methods Report',
};

function PrintHeader({
  title,
  settings,
  docRef,
  docDate,
  subtitle,
}: {
  title: string;
  settings: Partial<CompanySettings>;
  docRef?: string;
  docDate?: string;
  subtitle?: string;
}) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const contactLine1 = settings.address || settings.tagline || 'Customized Printing Solutions';
  const contactLine2 = [
    settings.phone ? `Tel: ${settings.phone}` : '',
    settings.whatsapp && settings.whatsapp !== settings.phone ? `WA: ${settings.whatsapp}` : '',
    settings.email || '',
    settings.ntn_number ? `NTN: ${settings.ntn_number}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <header className="flex items-start justify-between gap-4 pb-3 mb-4 border-b-2 border-[#1D4ED8]">
      <div className="min-w-0">
        <OfficialLogo className="h-10 w-auto mb-1.5" />
        <p className="text-[10.5px] text-slate-600 leading-snug">{contactLine1}</p>
        {contactLine2 && <p className="text-[10px] text-slate-500 leading-snug mt-0.5">{contactLine2}</p>}
      </div>
      <div className="text-right shrink-0">
        <h1 className="text-[17px] font-bold tracking-tight text-[#0B1F3A] uppercase">{title}</h1>
        {docRef && <p className="text-[12px] font-mono font-semibold text-[#1D4ED8] mt-0.5">{docRef}</p>}
        {subtitle && <p className="text-[10.5px] text-slate-600 mt-0.5">{subtitle}</p>}
        <p className="text-[10px] text-slate-500 font-mono mt-0.5">
          {docDate ? formatDisplayDate(docDate, dateFormat) : `Printed: ${formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat)}`}
        </p>
      </div>
    </header>
  );
}

function PrintFooter({ settings }: { settings: Partial<CompanySettings> }) {
  const footerText =
    settings.invoice_footer ||
    'Thank you for your business. This is a computer-generated document from US Printings.';
  return (
    <footer className="mt-6 pt-2.5 border-t border-slate-300 text-[9.5px] text-slate-500 flex items-center justify-between gap-4">
      <span>{footerText}</span>
      <span className="font-mono shrink-0">{settings.company_name || 'US Printings'}</span>
    </footer>
  );
}

function InfoGrid({ items }: { items: Array<{ label: string; value: string; mono?: boolean }> }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4 p-3 rounded-lg bg-slate-50 border border-slate-200">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider font-semibold text-slate-500">{it.label}</div>
          <div className={`text-[11.5px] font-semibold text-slate-900 mt-0.5 break-words ${it.mono ? 'font-mono tabular-nums' : ''}`}>
            {it.value || '—'}
          </div>
        </div>
      ))}
    </div>
  );
}

function SimpleTable({
  headers,
  rows,
  alignRight = [],
  emptyText = 'No records available.',
  footerRow,
}: {
  headers: string[];
  rows: Array<Array<ReactNode>>;
  alignRight?: number[];
  emptyText?: string;
  footerRow?: Array<ReactNode>;
}) {
  return (
    <table className="print-table w-full text-left border-collapse border border-slate-300 text-[10.5px]">
      <thead>
        <tr className="bg-[#0B1F3A] text-white">
          {headers.map((h, i) => (
            <th
              key={h}
              className={`py-2 px-2.5 font-semibold border border-slate-300 whitespace-nowrap ${
                alignRight.includes(i) ? 'text-right' : 'text-left'
              }`}
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={headers.length} className="py-6 px-3 text-center text-slate-500 border border-slate-300">
              {emptyText}
            </td>
          </tr>
        ) : (
          rows.map((row, ri) => (
            <tr key={ri} className={ri % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
              {row.map((cell, ci) => (
                <td
                  key={ci}
                  className={`py-1.5 px-2.5 border border-slate-300 align-top ${
                    alignRight.includes(ci) ? 'text-right font-mono tabular-nums whitespace-nowrap' : ''
                  }`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
      {footerRow && rows.length > 0 && (
        <tfoot>
          <tr className="bg-slate-100 font-bold text-slate-900">
            {footerRow.map((cell, ci) => (
              <td
                key={ci}
                className={`py-2 px-2.5 border border-slate-300 ${
                  alignRight.includes(ci) ? 'text-right font-mono tabular-nums whitespace-nowrap' : ''
                }`}
              >
                {cell}
              </td>
            ))}
          </tr>
        </tfoot>
      )}
    </table>
  );
}

function ThermalMachineSlipView({ slip, settings }: { slip: MachineSlip; settings: Partial<CompanySettings> }) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-thermal-page mx-auto bg-white text-black font-mono text-[10.5px] leading-[1.35]">
      <div className="text-center border-b-2 border-[#1D4ED8] pb-2 mb-2">
        <OfficialLogo className="h-9 w-auto mx-auto mb-1" />
        <div className="text-[10px] font-bold tracking-[0.08em] uppercase text-black">
          Machine Production Slip
        </div>
        {slip.reprint_count > 0 && (
          <div className="text-[9.5px] font-bold uppercase text-black mt-0.5">
            Reprint Copy #{slip.reprint_count}
          </div>
        )}
      </div>

      <div className="space-y-0.5 text-[10px]">
        <div className="flex justify-between gap-2"><span className="shrink-0">Slip #</span><span className="font-bold text-right break-all">{slip.slip_number}</span></div>
        <div className="flex justify-between gap-2"><span className="shrink-0">Job Order</span><span className="font-bold text-right">{slip.order_number}</span></div>
        <div className="flex justify-between gap-2"><span className="shrink-0">Date</span><span className="font-bold text-right">{formatDisplayDate(slip.slip_date, dateFormat)}</span></div>
        <div className="flex justify-between gap-2"><span className="shrink-0">Delivery</span><span className="font-bold text-right">{formatDisplayDate(slip.delivery_date, dateFormat)}</span></div>
        <div className="flex justify-between gap-2"><span className="shrink-0">Customer</span><span className="font-bold text-right">{slip.customer_name || '—'}</span></div>
        <div className="flex justify-between gap-2"><span className="shrink-0">Machine</span><span className="font-bold text-right">{slip.machine_name || 'Unassigned'}</span></div>
        <div className="flex justify-between gap-2"><span className="shrink-0">Operator</span><span className="font-bold text-right">{slip.operator_name || '—'}</span></div>
      </div>

      <div className="border-t border-dashed border-black my-2 pt-1.5">
        <div className="flex justify-between text-[9.5px] font-bold uppercase tracking-wider mb-1">
          <span>Production Items</span>
          <span>Qty</span>
        </div>
        <div className="divide-y divide-slate-400">
          {slip.items.map((it, idx) => {
            const paperLine = [it.product_size || 'Standard', it.paper_type, it.gsm, it.paper_size].filter(Boolean).join(' · ');
            const finishLine = [it.printing_colours, it.printing_sides, it.finishing].filter(Boolean).join(' · ');
            return (
              <div key={idx} className="py-1.5">
                <div className="flex items-start justify-between gap-2 font-bold">
                  <span className="leading-tight">{it.product_name}</span>
                  <span className="shrink-0 whitespace-nowrap">{it.quantity.toLocaleString()} {it.unit}</span>
                </div>
                {paperLine && <div className="text-[9.5px] mt-0.5 leading-tight">{paperLine}</div>}
                {finishLine && <div className="text-[9.5px] mt-0.5 leading-tight">{finishLine}</div>}
                {it.special_instructions && (
                  <div className="text-[9.5px] italic mt-0.5 leading-tight">Note: {it.special_instructions}</div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {slip.production_notes && (
        <div className="border-t border-dashed border-black pt-1.5 mt-1.5 text-[9.5px]">
          <div className="font-bold uppercase">Press Notes:</div>
          <div className="leading-tight mt-0.5">{slip.production_notes}</div>
        </div>
      )}

      <div className="border-t border-dashed border-black mt-2 pt-2 text-[9.5px] space-y-2.5">
        <div className="text-center">[ ] Proof &nbsp; [ ] Paper/GSM &nbsp; [ ] Colour &nbsp; [ ] Finish</div>
        <div className="flex items-end gap-1.5">
          <span className="shrink-0">Wastage / Remarks:</span>
          <span className="flex-1 border-b border-black h-3" />
        </div>
        <div className="grid grid-cols-2 gap-4 pt-4 text-center">
          <div className="border-t border-black pt-0.5">Operator Sign</div>
          <div className="border-t border-black pt-0.5">QC Check</div>
        </div>
      </div>

      <div className="border-t-2 border-black mt-2.5 pt-1.5 text-center text-[9px] font-bold tracking-wider uppercase">
        Shop Floor Copy — Internal Only
      </div>
    </div>
  );
}

function JobOrderPrintView({ order, items, settings }: { order: JobOrder; items: JobOrderItem[]; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const subtotal = Number(order.subtotal ?? items.reduce((s, it) => s + Number(it.line_total || it.quantity * it.unit_rate), 0));
  const discount = Number(order.discount_amount ?? 0);
  const total = Number(order.total_amount ?? subtotal - discount);
  const advance = Number(order.advance_received ?? 0);
  const paid = Number(order.total_paid ?? advance);
  const remaining = Math.max(0, Number(order.remaining_balance ?? total - paid));

  return (
    <div className="print-standard-page">
      <PrintHeader title="Job Order" settings={settings} docRef={order.order_number} docDate={order.order_date} subtitle={`Status: ${order.status} · Priority: ${order.priority}`} />
      <InfoGrid
        items={[
          { label: 'Customer', value: order.customer_company ? `${order.customer_company} (${order.customer_name || ''})` : order.customer_name || '—' },
          { label: 'Mobile', value: order.customer_mobile || '—', mono: true },
          { label: 'Order Date', value: formatDisplayDate(order.order_date, dateFormat), mono: true },
          { label: 'Due Date', value: formatDisplayDate(order.due_date, dateFormat), mono: true },
          { label: 'Assigned Machine', value: order.machine_name || 'Unassigned' },
          { label: 'Operator', value: order.assigned_operator || '—' },
          { label: 'Linked Invoice', value: order.invoice_number || 'Not Invoiced', mono: true },
          { label: 'Address', value: order.customer_address || '—' },
        ]}
      />
      <SimpleTable
        headers={['#', 'Product & Specifications', 'Qty', 'Unit Rate', 'Amount']}
        alignRight={[2, 3, 4]}
        rows={items.map((it, idx) => {
          const specs = [
            it.custom_width || it.custom_height ? `Size: ${it.custom_width || '?'}×${it.custom_height || '?'}` : '',
            it.paper_type,
            it.gsm,
            it.paper_size,
            it.printing_colours,
            it.printing_sides,
            it.finishing,
          ].filter(Boolean).join(' · ');
          return [
            String(idx + 1),
            <div>
              <div className="font-semibold text-slate-900">{it.product_name}</div>
              {specs && <div className="text-[9.5px] text-slate-600 mt-0.5">{specs}</div>}
              {it.special_instructions && <div className="text-[9.5px] italic text-slate-700 mt-0.5">Note: {it.special_instructions}</div>}
            </div>,
            `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
            order.financials_restricted ? '—' : formatCurrency(it.unit_rate, currency),
            order.financials_restricted ? '—' : formatCurrency(it.line_total ?? it.quantity * it.unit_rate, currency),
          ];
        })}
      />
      {!order.financials_restricted && (
        <div className="flex justify-end mt-4">
          <div className="w-[260px] border border-slate-300 rounded-md overflow-hidden text-[11px]">
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Subtotal</span><span className="font-mono">{formatCurrency(subtotal, currency)}</span></div>
            {discount > 0 && <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Discount</span><span className="font-mono">-{formatCurrency(discount, currency)}</span></div>}
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-300 bg-slate-100 font-bold"><span>Order Total</span><span className="font-mono text-[#1D4ED8]">{formatCurrency(total, currency)}</span></div>
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Paid / Advance</span><span className="font-mono text-emerald-700">{formatCurrency(paid, currency)}</span></div>
            <div className="flex justify-between px-3 py-1.5 font-bold bg-amber-50"><span>Remaining Balance</span><span className="font-mono text-amber-800">{formatCurrency(remaining, currency)}</span></div>
          </div>
        </div>
      )}
      {order.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold text-slate-800">Notes: </span>{order.notes}
        </div>
      )}
      <div className="grid grid-cols-3 gap-8 mt-10 text-center text-[10px] text-slate-600">
        <div className="border-t border-slate-400 pt-1">Prepared By</div>
        <div className="border-t border-slate-400 pt-1">Production Manager</div>
        <div className="border-t border-slate-400 pt-1">Customer Approval</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function DeliveryDocPrintView({ order, items, settings }: { order: JobOrder; items: JobOrderItem[]; settings: Partial<CompanySettings> }) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-standard-page">
      <PrintHeader title="Delivery Challan" settings={settings} docRef={order.order_number} docDate={new Date().toISOString().slice(0, 10)} subtitle={`Due Date: ${formatDisplayDate(order.due_date, dateFormat)}`} />
      <InfoGrid
        items={[
          { label: 'Deliver To', value: order.customer_company ? `${order.customer_company} (${order.customer_name || ''})` : order.customer_name || '—' },
          { label: 'Contact', value: order.customer_mobile || '—', mono: true },
          { label: 'Address', value: order.customer_address || '—' },
          { label: 'Order Ref', value: order.order_number, mono: true },
        ]}
      />
      <SimpleTable
        headers={['#', 'Item / Print Description', 'Paper / Finishing Specs', 'Dispatched Qty', 'Received OK']}
        alignRight={[3]}
        rows={items.map((it, idx) => [
          String(idx + 1),
          <span className="font-semibold">{it.product_name}</span>,
          [it.paper_type, it.gsm, it.paper_size, it.printing_colours, it.finishing].filter(Boolean).join(' · ') || '—',
          `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
          '[  ] Yes',
        ])}
      />
      {order.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold">Delivery Notes: </span>{order.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-14 text-center text-[10.5px] text-slate-700">
        <div className="border-t border-slate-500 pt-1">Dispatched By (US Printings)</div>
        <div className="border-t border-slate-500 pt-1">Received By (Name, Sign &amp; Stamp)</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function InvoicePrintView({ invoice, settings }: { invoice: Invoice; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const items = invoice.items || [];
  const payments = invoice.payments || [];
  const balance = Math.max(0, Math.round((invoice.total_amount - invoice.paid_amount) * 100) / 100);

  return (
    <div className="print-standard-page">
      <PrintHeader title="Invoice" settings={settings} docRef={invoice.invoice_number} docDate={invoice.invoice_date} subtitle={`Status: ${invoice.status}`} />
      <InfoGrid
        items={[
          { label: 'Bill To', value: invoice.customer_company ? `${invoice.customer_company} (${invoice.customer_name || ''})` : invoice.customer_name || '—' },
          { label: 'Phone', value: invoice.customer_mobile || '—', mono: true },
          { label: 'Invoice Date', value: formatDisplayDate(invoice.invoice_date, dateFormat), mono: true },
          { label: 'Due Date', value: formatDisplayDate(invoice.due_date, dateFormat), mono: true },
          { label: 'Job Order Ref', value: invoice.order_number || 'Direct Invoice', mono: true },
          { label: 'Address', value: invoice.customer_address || '—' },
        ]}
      />
      <SimpleTable
        headers={['#', 'Item / Description', 'Qty', 'Rate', 'Line Total']}
        alignRight={[2, 3, 4]}
        rows={items.map((it, idx) => [
          String(idx + 1),
          <div>
            <div className="font-semibold text-slate-900">{it.product_name}</div>
            {it.description && <div className="text-[9.5px] text-slate-600">{it.description}</div>}
          </div>,
          `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
          formatCurrency(it.unit_rate, currency),
          formatCurrency(it.line_total ?? it.quantity * it.unit_rate, currency),
        ])}
      />
      <div className="flex justify-end mt-4">
        <div className="w-[270px] border border-slate-300 rounded-md overflow-hidden text-[11px]">
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Subtotal</span><span className="font-mono">{formatCurrency(invoice.subtotal, currency)}</span></div>
          {invoice.discount_amount > 0 && <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Discount</span><span className="font-mono">-{formatCurrency(invoice.discount_amount, currency)}</span></div>}
          {invoice.tax_amount > 0 && <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Tax</span><span className="font-mono">{formatCurrency(invoice.tax_amount, currency)}</span></div>}
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-300 bg-slate-100 font-bold"><span>Total Amount</span><span className="font-mono text-[#1D4ED8]">{formatCurrency(invoice.total_amount, currency)}</span></div>
          {Number(invoice.advance_amount || 0) > 0 && (
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Advance Included</span><span className="font-mono">{formatCurrency(invoice.advance_amount || 0, currency)}</span></div>
          )}
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Total Paid</span><span className="font-mono text-emerald-700">{formatCurrency(invoice.paid_amount, currency)}</span></div>
          <div className="flex justify-between px-3 py-1.5 font-bold bg-amber-50"><span>Balance Due</span><span className="font-mono text-amber-800">{formatCurrency(balance, currency)}</span></div>
        </div>
      </div>
      {payments.length > 0 && (
        <div className="mt-5">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">Payment History</h3>
          <SimpleTable
            headers={['Receipt #', 'Date', 'Type', 'Method', 'Reference', 'Amount']}
            alignRight={[5]}
            rows={payments.map((p) => [
              p.receipt_number,
              formatDisplayDate(p.payment_date, dateFormat),
              p.payment_type || 'Payment',
              p.method,
              p.reference_no || '—',
              formatCurrency(p.amount, currency),
            ])}
          />
        </div>
      )}
      {invoice.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold">Notes: </span>{invoice.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-12 text-center text-[10px] text-slate-600">
        <div className="border-t border-slate-400 pt-1">Authorized Signature</div>
        <div className="border-t border-slate-400 pt-1">Customer Signature</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function PaymentReceiptPrintView({ payment, settings }: { payment: Payment; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-standard-page">
      <PrintHeader title="Payment Receipt" settings={settings} docRef={payment.receipt_number} docDate={payment.payment_date} subtitle={payment.payment_type || 'Payment'} />
      <div className="mb-4 p-4 rounded-lg border-2 border-emerald-600 bg-emerald-50 flex items-center justify-between gap-4">
        <div>
          <div className="text-[10.5px] uppercase tracking-wider font-semibold text-emerald-800">Amount Received</div>
          <div className="text-[11px] text-emerald-700 mt-0.5">Via {payment.method}{payment.reference_no ? ` · Ref: ${payment.reference_no}` : ''}</div>
        </div>
        <div className="text-[24px] font-bold font-mono tabular-nums text-emerald-800">
          {formatCurrency(payment.amount, currency)}
        </div>
      </div>
      <InfoGrid
        items={[
          { label: 'Received From', value: payment.customer_company ? `${payment.customer_company} (${payment.customer_name || ''})` : payment.customer_name || '—' },
          { label: 'Phone', value: payment.customer_mobile || '—', mono: true },
          { label: 'Payment Date', value: formatDisplayDate(payment.payment_date, dateFormat), mono: true },
          { label: 'Linked Invoice', value: payment.invoice_number || (payment.order_number ? `${payment.payment_type || 'Advance'} · ${payment.order_number}` : 'Advance / On Account'), mono: true },
          { label: 'Method', value: payment.method },
          { label: 'Reference #', value: payment.reference_no || '—', mono: true },
        ]}
      />
      {payment.notes && (
        <div className="p-3 rounded border border-slate-200 bg-slate-50 text-[11px] mb-4">
          <span className="font-semibold">Notes: </span>{payment.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-14 text-center text-[10.5px] text-slate-700">
        <div className="border-t border-slate-500 pt-1">Received By (US Printings)</div>
        <div className="border-t border-slate-500 pt-1">Payer / Customer Signature</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function CustomerLedgerPrintView({ profile, settings }: { profile: CustomerProfileData; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-standard-page">
      <PrintHeader
        title="Customer Account Ledger"
        settings={settings}
        docRef={profile.customer.customer_code}
        subtitle={profile.customer.company_name || profile.customer.name}
      />
      <InfoGrid
        items={[
          { label: 'Customer', value: profile.customer.name },
          { label: 'Company', value: profile.customer.company_name || '—' },
          { label: 'Mobile', value: profile.customer.mobile || '—', mono: true },
          { label: 'Opening Balance', value: formatCurrency(profile.summary.opening_balance, currency), mono: true },
          { label: 'Total Sales', value: formatCurrency(profile.summary.total_sales, currency), mono: true },
          { label: 'Total Received', value: formatCurrency(profile.summary.total_payments, currency), mono: true },
          { label: 'Net Adjustments', value: formatCurrency((profile.summary.total_debit_adjustments || 0) - (profile.summary.total_credit_adjustments || 0), currency), mono: true },
          { label: 'Outstanding Balance', value: formatCurrency(profile.summary.pending_balance, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Date', 'Ref #', 'Type', 'Description', 'Debit', 'Credit', 'Balance']}
        alignRight={[4, 5, 6]}
        emptyText="No ledger entries in the selected period."
        rows={profile.ledger.map((row) => [
          formatDisplayDate(row.date, dateFormat),
          row.ref_number,
          `${row.entry_type}${row.is_memo ? ' (Memo)' : ''}`,
          row.description,
          row.debit > 0 ? formatCurrency(row.debit, currency) : '—',
          row.credit > 0 ? formatCurrency(row.credit, currency) : '—',
          formatCurrency(row.balance, currency),
        ])}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function ExpensesPrintView({ expenses, settings }: { expenses: Expense[]; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  return (
    <div className="print-standard-page">
      <PrintHeader title="Expenses Report" settings={settings} subtitle={`${expenses.length} Voucher(s)`} />
      <InfoGrid
        items={[
          { label: 'Total Vouchers', value: String(expenses.length), mono: true },
          { label: 'Total Expenses', value: formatCurrency(total, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Voucher #', 'Date', 'Category', 'Description', 'Vendor', 'Method', 'Amount']}
        alignRight={[6]}
        emptyText="No expenses recorded."
        rows={expenses.map((ex) => [
          ex.expense_number,
          formatDisplayDate(ex.expense_date, dateFormat),
          ex.category,
          ex.title,
          ex.vendor || '—',
          ex.payment_method,
          formatCurrency(ex.amount, currency),
        ])}
        footerRow={['Total', '', '', `${expenses.length} voucher(s)`, '', '', formatCurrency(total, currency)]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function PurchasesPrintView({ purchases, settings }: { purchases: Purchase[]; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const active = purchases.filter((p) => p.status !== 'Cancelled');
  const totalAmt = active.reduce((s, p) => s + Number(p.total_amount || 0), 0);
  const totalPaid = active.reduce((s, p) => s + Number(p.paid_amount || 0), 0);
  const totalRem = active.reduce((s, p) => s + Number(p.remaining_amount ?? Math.max(0, p.total_amount - (p.paid_amount || 0))), 0);
  return (
    <div className="print-standard-page">
      <PrintHeader title="Purchases Report" settings={settings} subtitle={`${purchases.length} Purchase Order(s)`} />
      <InfoGrid
        items={[
          { label: 'Purchase Orders', value: String(purchases.length), mono: true },
          { label: 'Total Purchased', value: formatCurrency(totalAmt, currency), mono: true },
          { label: 'Total Paid', value: formatCurrency(totalPaid, currency), mono: true },
          { label: 'Total Remaining', value: formatCurrency(totalRem, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['PO #', 'Date', 'Supplier', 'Material', 'Qty × Rate', 'Total', 'Paid', 'Remaining', 'Status']}
        alignRight={[4, 5, 6, 7]}
        emptyText="No purchases recorded."
        rows={purchases.map((pu) => [
          pu.purchase_number,
          formatDisplayDate(pu.purchase_date, dateFormat),
          pu.supplier_name || '—',
          pu.item_description,
          `${pu.quantity} × ${formatCurrency(pu.unit_cost, currency)}`,
          formatCurrency(pu.total_amount, currency),
          formatCurrency(pu.paid_amount || 0, currency),
          formatCurrency(pu.remaining_amount ?? Math.max(0, pu.total_amount - (pu.paid_amount || 0)), currency),
          pu.status,
        ])}
        footerRow={['Total', '', '', `${active.length} active PO(s)`, '', formatCurrency(totalAmt, currency), formatCurrency(totalPaid, currency), formatCurrency(totalRem, currency), '']}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function SupplierLedgerPrintView({
  supplier,
  ledger,
  pendingPayable,
  settings,
}: {
  supplier: Supplier;
  ledger: SupplierLedgerEntry[];
  pendingPayable: number;
  settings: Partial<CompanySettings>;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalDr = ledger.reduce((s, r) => s + Number(r.debit || 0), 0);
  const totalCr = ledger.reduce((s, r) => s + Number(r.credit || 0), 0);
  return (
    <div className="print-standard-page">
      <PrintHeader title="Supplier Ledger" settings={settings} docRef={supplier.supplier_code} subtitle={supplier.company_name || supplier.name} />
      <InfoGrid
        items={[
          { label: 'Supplier', value: supplier.company_name || supplier.name },
          { label: 'Contact', value: supplier.name },
          { label: 'Phone', value: supplier.phone || '—', mono: true },
          { label: 'Pending Payable', value: formatCurrency(pendingPayable, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Date', 'Ref #', 'Type', 'Description', 'Purchase (Dr)', 'Paid (Cr)', 'Balance']}
        alignRight={[4, 5, 6]}
        emptyText="No supplier ledger transactions."
        rows={ledger.map((row) => [
          formatDisplayDate(row.date, dateFormat),
          row.ref_number,
          row.entry_type,
          row.description,
          row.debit > 0 ? formatCurrency(row.debit, currency) : '—',
          row.credit > 0 ? formatCurrency(row.credit, currency) : '—',
          formatCurrency(row.balance, currency),
        ])}
        footerRow={['Totals', '', '', '', formatCurrency(totalDr, currency), formatCurrency(totalCr, currency), formatCurrency(pendingPayable, currency)]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function SalarySlipPrintView({ salary, settings }: { salary: SalaryPayment; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const gross = Number(salary.base_salary || salary.amount) + Number(salary.bonus || 0);
  const totalDed = Number(salary.advance_amount || 0) + Number(salary.deductions || 0);
  return (
    <div className="print-standard-page">
      <PrintHeader title="Salary Slip" settings={settings} docRef={salary.month_label} docDate={salary.payment_date} subtitle={salary.status} />
      <InfoGrid
        items={[
          { label: 'Employee', value: salary.employee_name || '—' },
          { label: 'Code', value: salary.employee_code || '—', mono: true },
          { label: 'Designation', value: salary.designation || '—' },
          { label: 'Payment Method', value: salary.payment_method || '—' },
        ]}
      />
      <SimpleTable
        headers={['Description', 'Earnings', 'Deductions']}
        alignRight={[1, 2]}
        rows={[
          ['Base Salary', formatCurrency(salary.base_salary || salary.amount, currency), '—'],
          ['Bonus / Allowance', formatCurrency(salary.bonus || 0, currency), '—'],
          ['Advance Adjusted', '—', formatCurrency(salary.advance_amount || 0, currency)],
          ['Other Deductions', '—', formatCurrency(salary.deductions || 0, currency)],
        ]}
        footerRow={['Totals', formatCurrency(gross, currency), formatCurrency(totalDed, currency)]}
      />
      <div className="flex justify-end mt-4">
        <div className="w-[260px] border border-slate-300 rounded-md overflow-hidden text-[11px]">
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200 bg-emerald-50 font-bold"><span>Net Paid</span><span className="font-mono text-emerald-800">{formatCurrency(salary.amount, currency)}</span></div>
          <div className="flex justify-between px-3 py-1.5 font-semibold bg-amber-50"><span>Remaining Payable</span><span className="font-mono text-amber-800">{formatCurrency(salary.remaining_salary || 0, currency)}</span></div>
        </div>
      </div>
      {salary.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold">Notes: </span>{salary.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-14 text-center text-[10.5px] text-slate-700">
        <div className="border-t border-slate-500 pt-1">Authorized Signature</div>
        <div className="border-t border-slate-500 pt-1">Employee Signature ({formatDisplayDate(salary.payment_date, dateFormat)})</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function AnalyticsReportPrintView({ data, tab, settings }: { data: AnalyticsReportData; tab: AnalyticsPrintTab; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const s = data.summary;

  return (
    <div className="print-standard-page">
      <PrintHeader
        title={REPORT_LABELS[tab]}
        settings={settings}
        subtitle={`Period: ${data.period.label} (${data.period.from} to ${data.period.to})`}
      />
      <p className="text-[10px] text-slate-600 mb-3 p-2.5 rounded bg-slate-50 border border-slate-200">{data.accounting_note}</p>

      {tab === 'overview' && (
        <>
          <InfoGrid
            items={[
              { label: 'Invoiced Sales', value: formatCurrency(s.total_sales, currency), mono: true },
              { label: 'Payments Received', value: formatCurrency(s.total_payments, currency), mono: true },
              { label: 'Receivables', value: formatCurrency(s.outstanding_receivables, currency), mono: true },
              { label: 'Operating Expenses', value: formatCurrency(s.total_expenses, currency), mono: true },
              { label: 'Supplier Purchases', value: formatCurrency(s.total_purchases, currency), mono: true },
              { label: 'Salaries Paid', value: formatCurrency(s.total_salaries, currency), mono: true },
              { label: 'Net Profit (Accrual)', value: formatCurrency(s.net_profit, currency), mono: true },
              { label: 'Net Cash Flow', value: formatCurrency(s.net_cash_flow, currency), mono: true },
            ]}
          />
          <SimpleTable
            headers={['Metric', 'Count / Basis', 'Amount']}
            alignRight={[2]}
            rows={[
              ['Total Invoiced Sales', `${s.invoice_count} issued invoice(s)`, formatCurrency(s.total_sales, currency)],
              ['Cash Payments Received', `${s.payment_count} receipt(s)`, formatCurrency(s.total_payments, currency)],
              ['Operating Expenses', 'Period expenses', formatCurrency(s.total_expenses, currency)],
              ['Supplier Purchases', 'Non-cancelled POs', formatCurrency(s.total_purchases, currency)],
              ['Supplier Payments Made', 'Cash paid in period', formatCurrency(s.supplier_paid_in_period, currency)],
              ['Employee Salaries Paid', 'Disbursed in period', formatCurrency(s.total_salaries, currency)],
              ['Net Profit (Accrual)', 'Sales − Purchases − Expenses', formatCurrency(s.net_profit, currency)],
              ['Net Cash Flow', 'Cash In − Expenses − Supplier Paid', formatCurrency(s.net_cash_flow, currency)],
            ]}
          />
        </>
      )}

      {tab === 'customers' && (
        <SimpleTable
          headers={['Code', 'Customer', 'Company', 'Invoices', 'Total Sales', 'Paid', 'Unpaid']}
          alignRight={[3, 4, 5, 6]}
          emptyText="No customer sales in this period."
          rows={data.customer_sales.map((r) => [
            r.customer_code, r.name, r.company_name || '—', String(r.invoice_count),
            formatCurrency(r.sales, currency), formatCurrency(r.paid, currency), formatCurrency(r.unpaid, currency),
          ])}
          footerRow={[
            'Total', '', '',
            String(data.customer_sales.reduce((a, r) => a + r.invoice_count, 0)),
            formatCurrency(data.customer_sales.reduce((a, r) => a + r.sales, 0), currency),
            formatCurrency(data.customer_sales.reduce((a, r) => a + r.paid, 0), currency),
            formatCurrency(data.customer_sales.reduce((a, r) => a + r.unpaid, 0), currency),
          ]}
        />
      )}

      {tab === 'products' && (
        <SimpleTable
          headers={['Product / Print Item', 'Invoices', 'Total Quantity', 'Revenue']}
          alignRight={[1, 2, 3]}
          emptyText="No product sales in this period."
          rows={data.product_sales.map((p) => [
            p.product_name, String(p.invoice_count), Number(p.total_qty).toLocaleString(), formatCurrency(p.revenue, currency),
          ])}
          footerRow={[
            'Total',
            String(data.product_sales.reduce((a, p) => a + p.invoice_count, 0)),
            data.product_sales.reduce((a, p) => a + Number(p.total_qty), 0).toLocaleString(),
            formatCurrency(data.product_sales.reduce((a, p) => a + p.revenue, 0), currency),
          ]}
        />
      )}

      {tab === 'production' && (
        <div className="space-y-4">
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">Machine-wise Job Orders</h3>
            <SimpleTable
              headers={['Machine', 'Total Orders', 'Active Jobs', 'Total Qty']}
              alignRight={[1, 2, 3]}
              emptyText="No machine orders in this period."
              rows={data.machine_orders.map((m) => [
                m.machine_name, String(m.order_count), String(m.active_count), Number(m.total_qty).toLocaleString(),
              ])}
            />
          </div>
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">Job Order Status Summary</h3>
            <SimpleTable
              headers={['Status', 'Order Count', 'Order Value']}
              alignRight={[1, 2]}
              emptyText="No job orders in this period."
              rows={data.job_status_breakdown.map((j) => [
                j.status, String(j.count), formatCurrency(j.value, currency),
              ])}
            />
          </div>
        </div>
      )}

      {tab === 'pending' && (
        <SimpleTable
          headers={['Invoice #', 'Invoice Date', 'Customer', 'Phone', 'Total', 'Paid', 'Pending', 'Status', 'Due Date']}
          alignRight={[4, 5, 6]}
          emptyText="All invoices are fully settled."
          rows={data.pending_invoices.map((inv) => [
            inv.invoice_number,
            formatDisplayDate(inv.invoice_date, dateFormat),
            `${inv.customer_name} (${inv.customer_code})`,
            inv.customer_mobile || '—',
            formatCurrency(inv.total_amount, currency),
            formatCurrency(inv.paid_amount, currency),
            formatCurrency(inv.balance, currency),
            inv.is_overdue ? `${inv.status} (Overdue)` : inv.status,
            inv.due_date ? formatDisplayDate(inv.due_date, dateFormat) : '—',
          ])}
          footerRow={[
            'Total',
            `${data.pending_invoices.length} invoice(s)`,
            `${new Set(data.pending_invoices.map((i) => i.customer_id || i.customer_code)).size} customer(s)`,
            '',
            formatCurrency(data.pending_invoices.reduce((a, i) => a + i.total_amount, 0), currency),
            formatCurrency(data.pending_invoices.reduce((a, i) => a + i.paid_amount, 0), currency),
            formatCurrency(data.pending_invoices.reduce((a, i) => a + i.balance, 0), currency),
            '',
            '',
          ]}
        />
      )}

      {tab === 'expenses' && (
        <div className="space-y-4">
          <SimpleTable
            headers={['Category', 'Vouchers', 'Total Amount']}
            alignRight={[1, 2]}
            emptyText="No expenses in this period."
            rows={data.expense_by_category.map((e) => [e.category, String(e.count), formatCurrency(e.total, currency)])}
            footerRow={['Total', String(data.expense_by_category.reduce((a, e) => a + e.count, 0)), formatCurrency(s.total_expenses, currency)]}
          />
          <SimpleTable
            headers={['Voucher #', 'Date', 'Category', 'Title', 'Vendor', 'Method', 'Amount']}
            alignRight={[6]}
            emptyText="No expense vouchers in this period."
            rows={data.expenses_list.map((e) => [
              e.expense_number, formatDisplayDate(e.expense_date, dateFormat), e.category,
              e.title, e.vendor || '—', e.payment_method, formatCurrency(e.amount, currency),
            ])}
          />
        </div>
      )}

      {tab === 'salaries' && (
        <SimpleTable
          headers={['Code', 'Employee', 'Month', 'Base', 'Bonus', 'Advance', 'Deductions', 'Paid', 'Remaining', 'Status']}
          alignRight={[3, 4, 5, 6, 7, 8]}
          emptyText="No salary disbursements in this period."
          rows={data.salary_breakdown.map((x) => [
            x.employee_code, x.full_name, x.month_label,
            formatCurrency(x.base_salary, currency), formatCurrency(x.bonus, currency),
            formatCurrency(x.advance_amount, currency), formatCurrency(x.deductions, currency),
            formatCurrency(x.paid_amount, currency), formatCurrency(x.remaining_salary, currency), x.status,
          ])}
          footerRow={[
            'Total', '', '', '', '', '', '',
            formatCurrency(data.salary_breakdown.reduce((a, x) => a + x.paid_amount, 0), currency),
            formatCurrency(data.salary_breakdown.reduce((a, x) => a + x.remaining_salary, 0), currency),
            '',
          ]}
        />
      )}

      {tab === 'suppliers' && (
        <div className="space-y-4">
          <SimpleTable
            headers={['Code', 'Supplier', 'Orders', 'Purchased', 'Paid', 'Pending Payable']}
            alignRight={[2, 3, 4, 5]}
            emptyText="No supplier purchases in this period."
            rows={data.supplier_purchases.map((x) => [
              x.supplier_code, x.company_name || x.name, String(x.purchase_count),
              formatCurrency(x.total_purchased, currency), formatCurrency(x.total_paid, currency),
              formatCurrency(x.pending, currency),
            ])}
          />
          <SimpleTable
            headers={['PO #', 'Date', 'Supplier', 'Item', 'Qty', 'Total', 'Paid', 'Remaining', 'Status']}
            alignRight={[4, 5, 6, 7]}
            emptyText="No purchase orders in this period."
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
        <SimpleTable
          headers={['Payment Method', 'Receipt Count', 'Total Collected']}
          alignRight={[1, 2]}
          emptyText="No payments collected in this period."
          rows={data.payment_methods.map((m) => [m.method, String(m.count), formatCurrency(m.total, currency)])}
          footerRow={[
            'Total',
            String(data.payment_methods.reduce((a, m) => a + m.count, 0)),
            formatCurrency(data.payment_methods.reduce((a, m) => a + m.total, 0), currency),
          ]}
        />
      )}

      <PrintFooter settings={settings} />
    </div>
  );
}

function BusinessSummaryPrintView({ dashboard, settings }: { dashboard: DashboardData; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const k = dashboard.kpis;
  return (
    <div className="print-standard-page">
      <PrintHeader title="Executive Business Summary" settings={settings} />
      <InfoGrid
        items={[
          { label: 'Total Sales', value: formatCurrency(k.total_sales, currency), mono: true },
          { label: 'Payments Received', value: formatCurrency(k.payments_received, currency), mono: true },
          { label: 'Pending Receivables', value: formatCurrency(k.pending_receivables, currency), mono: true },
          { label: 'Total Expenses', value: formatCurrency(k.total_expenses, currency), mono: true },
          { label: 'Current Month Sales', value: formatCurrency(k.current_month_sales, currency), mono: true },
          { label: 'Current Month Expenses', value: formatCurrency(k.current_month_expenses, currency), mono: true },
          { label: 'Monthly Profit', value: formatCurrency(k.monthly_profit, currency), mono: true },
          { label: 'Active Job Orders', value: String(k.active_job_orders), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Month', 'Sales', 'Payments', 'Expenses', 'Profit']}
        alignRight={[1, 2, 3, 4]}
        rows={dashboard.monthly_overview.map((m) => [
          m.month,
          formatCurrency(m.sales, currency),
          formatCurrency(m.payments, currency),
          formatCurrency(m.expenses, currency),
          formatCurrency(m.profit, currency),
        ])}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

export function PrintRoot() {
  const [doc, setDoc] = useState<PrintableDocument | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => subscribePrintDocument(setDoc), []);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const isThermal = doc.kind === 'machine-slip';
    document.documentElement.setAttribute('data-printing', 'true');
    if (isThermal) {
      document.documentElement.setAttribute('data-print-kind', 'thermal');
    } else {
      document.documentElement.removeAttribute('data-print-kind');
    }

    const handleAfterPrint = () => {
      clearPrintDocument();
    };
    window.addEventListener('afterprint', handleAfterPrint);

    const runPrint = async () => {
      // Wait for React portal paint and any embedded images (logo) to decode
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      const imgs = Array.from(rootRef.current?.querySelectorAll('img') || []);
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                img.addEventListener('load', () => resolve(), { once: true });
                img.addEventListener('error', () => resolve(), { once: true });
              })
        )
      );
      if (cancelled) return;
      window.print();
    };

    void runPrint();

    return () => {
      cancelled = true;
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [doc]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div id="erp-print-root" ref={rootRef} aria-hidden="true">
      {doc?.kind === 'machine-slip' && <ThermalMachineSlipView slip={doc.slip} settings={doc.settings} />}
      {doc?.kind === 'job-order' && <JobOrderPrintView order={doc.order} items={doc.items} settings={doc.settings} />}
      {doc?.kind === 'delivery-doc' && <DeliveryDocPrintView order={doc.order} items={doc.items} settings={doc.settings} />}
      {doc?.kind === 'invoice' && <InvoicePrintView invoice={doc.invoice} settings={doc.settings} />}
      {doc?.kind === 'payment-receipt' && <PaymentReceiptPrintView payment={doc.payment} settings={doc.settings} />}
      {doc?.kind === 'customer-ledger' && <CustomerLedgerPrintView profile={doc.profile} settings={doc.settings} />}
      {doc?.kind === 'expenses' && <ExpensesPrintView expenses={doc.expenses} settings={doc.settings} />}
      {doc?.kind === 'purchases' && <PurchasesPrintView purchases={doc.purchases} settings={doc.settings} />}
      {doc?.kind === 'supplier-ledger' && (
        <SupplierLedgerPrintView
          supplier={doc.supplier}
          ledger={doc.ledger}
          pendingPayable={doc.pendingPayable}
          settings={doc.settings}
        />
      )}
      {doc?.kind === 'salary-slip' && <SalarySlipPrintView salary={doc.salary} settings={doc.settings} />}
      {doc?.kind === 'analytics-report' && <AnalyticsReportPrintView data={doc.data} tab={doc.tab} settings={doc.settings} />}
      {doc?.kind === 'business-summary' && <BusinessSummaryPrintView dashboard={doc.dashboard} settings={doc.settings} />}
    </div>,
    document.body
  );
}
