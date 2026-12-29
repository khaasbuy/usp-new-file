import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import type {
  AnalyticsReportData,
  CompanySettings,
  Customer,
  CustomerProfileData,
  DashboardData,
  Employee,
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
import { formatCurrency, formatDisplayDate } from './erpMath';
import {
  US_PRINTINGS_LOGO_ASPECT,
  US_PRINTINGS_LOGO_DATA_URL,
} from '../assets/usPrintingsLogoData';

export type PdfOutputMode = 'download' | 'print' | 'preview';

export interface PdfPreviewResult {
  blobUrl: string;
  filename: string;
  title: string;
}

const LOGO_ALIAS = 'us_printings_logo';

const WIN_ANSI_SAFE_HIGH = new Set([
  0x2013, // –
  0x2014, // —
  0x2018, // ‘
  0x2019, // ’
  0x201c, // “
  0x201d, // ”
  0x2022, // •
  0x2026, // …
  0x20ac, // €
]);

/**
 * Normalizes strings to characters supported by jsPDF's built-in Helvetica WinAnsi
 * encoding. Prevents jsPDF from switching to UTF-16BE mode (which corrupts glyphs
 * such as "->"/"−" and produces broken double-wide letter spacing).
 */
function sanitizePdfText(value: unknown): string {
  const raw = String(value ?? '');
  if (!raw) return '';
  let out = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s*[\u2192\u21D2\u279C\u27F6]\s*/g, ' to ')
    .replace(/\s*[\u2190\u27F5]\s*/g, ' <- ')
    .replace(/\s*\u2194\s*/g, ' <-> ')
    .replace(/\u2212/g, '-')
    .replace(/\u2248/g, '~')
    .replace(/\u2260/g, '!=')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u00B1/g, '+/-')
    .replace(/[\u2713\u2714]/g, '[x]')
    .replace(/[\u2715\u2716\u2717]/g, 'x')
    .replace(/\u20A8/g, 'Rs ');

  let cleaned = '';
  for (let i = 0; i < out.length; i++) {
    const code = out.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code <= 0xff) ||
      WIN_ANSI_SAFE_HIGH.has(code)
    ) {
      cleaned += out[i];
    }
  }
  return cleaned;
}

function createPdfDoc(options: {
  orientation?: 'p' | 'portrait' | 'l' | 'landscape';
  unit?: 'pt' | 'px' | 'in' | 'mm' | 'cm' | 'ex' | 'em' | 'pc';
  format?: string | number[];
}): jsPDF {
  const doc = new jsPDF(options);
  const origText = doc.text.bind(doc);
  const origSplit = doc.splitTextToSize.bind(doc);
  const origWidth = doc.getTextWidth.bind(doc);

  doc.text = ((text: string | string[], x: number, y: number, opts?: unknown, transform?: unknown) => {
    const safe = Array.isArray(text) ? text.map((t) => sanitizePdfText(t)) : sanitizePdfText(text);
    return origText(safe, x, y, opts as never, transform as never);
  }) as typeof doc.text;

  doc.splitTextToSize = ((text: string, size: number, opts?: unknown) => {
    return origSplit(sanitizePdfText(text), size, opts as never);
  }) as typeof doc.splitTextToSize;

  doc.getTextWidth = ((text: string) => {
    return origWidth(sanitizePdfText(text));
  }) as typeof doc.getTextWidth;

  return doc;
}

function fitFontSize(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  startSize: number,
  minSize: number,
  style: 'normal' | 'bold'
): number {
  doc.setFont('helvetica', style);
  let size = startSize;
  doc.setFontSize(size);
  while (size > minSize && doc.getTextWidth(text) > maxWidth) {
    size -= 0.4;
    doc.setFontSize(size);
  }
  return size;
}

function drawOfficialLogo(doc: jsPDF, x: number, y: number, targetWidth: number): { width: number; height: number } {
  const w = targetWidth;
  const h = w / US_PRINTINGS_LOGO_ASPECT;
  doc.addImage(US_PRINTINGS_LOGO_DATA_URL, 'PNG', x, y, w, h, LOGO_ALIAS, 'FAST');
  return { width: w, height: h };
}

function drawBrandHeader(
  doc: jsPDF,
  title: string,
  settings: Partial<CompanySettings>,
  docNumber?: string,
  docDate?: string
): void {
  const width = doc.internal.pageSize.getWidth();
  const isCompact = width < 460;
  const mx = isCompact ? 28 : 38;
  const headerH = isCompact ? 72 : 78;
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  // Clean white executive letterhead header so the official blue/black logo & Urdu tagline render crisply
  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, width, headerH, 'F');
  // Subtle royal-blue separator line beneath the header
  doc.setFillColor(29, 78, 216);
  doc.rect(0, headerH - 2, width, 2, 'F');
  doc.setFillColor(219, 234, 254);
  doc.rect(0, headerH, width, 1.5, 'F');

  // Official US PRINTINGS logo (exact 1979x401 proportions, embedded directly in PDF)
  const logoW = isCompact ? 148 : 194;
  const logoH = logoW / US_PRINTINGS_LOGO_ASPECT;
  const logoY = isCompact ? 10 : 10;
  drawOfficialLogo(doc, mx, logoY, logoW);

  // Company contact details neatly laid out on up to 2 clean lines (no dangling separator)
  const leftMaxW = Math.max(170, Math.min(265, width * 0.45));
  const subLine1Y = logoY + logoH + (isCompact ? 10 : 10.5);
  const subLine2Y = subLine1Y + 9;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(isCompact ? 6.6 : 7.0);
  doc.setTextColor(71, 85, 105);

  const line1 = !isCompact
    ? settings.address || settings.tagline || 'Customized Printing Solutions'
    : settings.phone
      ? `Tel: ${settings.phone}`
      : settings.tagline || 'Customized Printing Solutions';
  const line2 = !isCompact
    ? [settings.phone ? `Tel: ${settings.phone}` : '', settings.email].filter(Boolean).join('  ·  ')
    : settings.email || '';

  doc.text(line1, mx, subLine1Y, { maxWidth: leftMaxW });
  if (line2) {
    doc.text(line2, mx, subLine2Y, { maxWidth: leftMaxW });
  }

  // Right Document Meta Block — strictly bounded so long titles or date ranges never overlap or clip
  const rightMaxW = Math.max(130, width - mx - (mx + logoW + 16));
  const safeTitle = sanitizePdfText(title).toUpperCase();
  doc.setTextColor(29, 78, 216);
  fitFontSize(doc, safeTitle, rightMaxW, isCompact ? 8.5 : 10, 6.8, 'bold');
  doc.text(safeTitle, width - mx, isCompact ? 24 : 26, { align: 'right' });

  if (docNumber) {
    const safeDocNumber = sanitizePdfText(docNumber);
    doc.setTextColor(15, 23, 42);
    fitFontSize(doc, safeDocNumber, rightMaxW, isCompact ? 9.2 : 10, 7.2, 'bold');
    doc.text(safeDocNumber, width - mx, isCompact ? 38 : 42, { align: 'right' });
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(isCompact ? 7.2 : 7.8);
  doc.setTextColor(71, 85, 105);
  const formattedDate = docDate || formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat);
  doc.text(`Issued: ${formattedDate}`, width - mx, isCompact ? 51 : 56, { align: 'right' });
}

function drawFooter(doc: jsPDF, settings: Partial<CompanySettings>, note?: string): void {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const mx = pageWidth < 460 ? 28 : 38;
  const parts = [
    settings.company_name || 'US PRINTINGS',
    settings.address,
    settings.phone ? `Tel: ${settings.phone}` : '',
    settings.email,
  ].filter(Boolean);
  const footerText = parts.join('  ·  ');

  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);

    // Subtle continuation branding bar on pages 2+ so multi-page PDFs stay polished without overlapping tables
    if (i > 1) {
      doc.setFillColor(29, 78, 216);
      doc.rect(0, 0, pageWidth, 2.5, 'F');
      drawOfficialLogo(doc, mx, 8, pageWidth < 460 ? 80 : 96);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(100, 116, 139);
      doc.text(settings.company_name || 'US PRINTINGS', pageWidth - mx, 19, { align: 'right' });
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.5);
      doc.line(mx, 31, pageWidth - mx, 31);
    }

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.75);
    doc.line(mx, pageHeight - 36, pageWidth - mx, pageHeight - 36);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(note || footerText, mx, pageHeight - 22, { maxWidth: pageWidth - mx * 2 - 72 });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - mx, pageHeight - 22, { align: 'right' });
  }
}

function sanitizeFilename(filename: string): string {
  return filename
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const safeName = sanitizeFilename(filename) || 'US-Printings-Report.pdf';
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = safeName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Delay revocation so Windows desktop browsers (Chrome/Edge/Firefox) finish reading the blob
  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 5000);
}

function finishPdf(
  doc: jsPDF,
  filename: string,
  title: string,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const safeName = sanitizeFilename(filename) || 'US-Printings-Report.pdf';
  if (mode === 'preview') {
    const blob = doc.output('blob');
    const blobUrl = URL.createObjectURL(blob);
    return { blobUrl, filename: safeName, title };
  }
  if (mode === 'print') {
    doc.autoPrint();
  }
  const blob = doc.output('blob');
  if (!blob || blob.size === 0) {
    throw new Error('Generated PDF is empty.');
  }
  triggerBlobDownload(blob, safeName);
  return undefined;
}

function getLastTableY(doc: jsPDF, fallback = 300): number {
  return (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? fallback;
}

const PDF_TABLE_DEFAULTS = {
  alternateRowStyles: { fillColor: [248, 250, 252] as [number, number, number] },
  tableLineColor: [226, 232, 240] as [number, number, number],
  tableLineWidth: 0.45,
};

function getPdfMarginX(doc: jsPDF): number {
  return doc.internal.pageSize.getWidth() < 460 ? 28 : 38;
}

function getTableMargin(doc: jsPDF): { top: number; left: number; right: number; bottom: number } {
  const mx = getPdfMarginX(doc);
  return { top: 44, left: mx, right: mx, bottom: 48 };
}

// =========================================================================
// A. CUSTOMER DOCUMENTS
// =========================================================================

export function buildCustomersPDF(
  customers: Customer[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  drawBrandHeader(doc, 'Customer Directory', settings, `${customers.length} Customers`);

  const totalPending = customers.reduce((sum, c) => sum + (c.pending_balance ?? c.opening_balance ?? 0), 0);
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.text(`Total Listed Customers: ${customers.length}`, 38, 102);
  doc.setFont('helvetica', 'bold');
  doc.text(`Combined Pending Balance: ${formatCurrency(totalPending, currency)}`, 220, 102);

  if (customers.length === 0) {
    drawNoDataBox(doc, 118, 'No customers match the current filter.');
  } else {
    autoTable(doc, {
      startY: 116,
      head: [['Customer ID', 'Customer Name', 'Company', 'Mobile', 'Type', 'Registered', 'Pending Balance', 'Status']],
      body: customers.map((c) => [
        c.customer_code,
        c.name,
        c.company_name || '—',
        c.mobile,
        c.customer_type,
        formatDisplayDate(c.registration_date, dateFormat),
        formatCurrency(c.pending_balance ?? c.opening_balance ?? 0, currency),
        c.is_active === 1 ? 'Active' : 'Inactive',
      ]),
      foot: [['', 'Total', `${customers.length} customer(s)`, '', '', '', formatCurrency(totalPending, currency), '']],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.5, cellPadding: 6, textColor: [15, 23, 42] },
      headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 6: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Customers-${new Date().toISOString().slice(0, 10)}.pdf`, 'Customer Directory Report', mode);
}

export function exportCustomersPDF(customers: Customer[], settings: Partial<CompanySettings>): void {
  buildCustomersPDF(customers, settings, 'download');
}

export function exportCustomersExcel(customers: Customer[], currency = 'PKR'): void {
  const rows = customers.map((c) => ({
    'Customer ID': c.customer_code,
    'Customer Name': c.name,
    'Company Name': c.company_name || '',
    'Mobile Number': c.mobile,
    'WhatsApp Number': c.whatsapp || '',
    'Customer Type': c.customer_type,
    Address: c.address || '',
    'Registration Date': c.registration_date,
    [`Opening Balance (${currency})`]: c.opening_balance,
    [`Total Invoiced (${currency})`]: c.total_invoiced ?? 0,
    [`Total Paid (${currency})`]: c.total_paid ?? 0,
    [`Pending Balance (${currency})`]: c.pending_balance ?? c.opening_balance,
    Status: c.is_active === 1 ? 'Active' : 'Inactive',
    Notes: c.notes || '',
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 13 }, { wch: 22 }, { wch: 28 }, { wch: 18 }, { wch: 18 },
    { wch: 14 }, { wch: 30 }, { wch: 15 }, { wch: 18 }, { wch: 18 },
    { wch: 18 }, { wch: 18 }, { wch: 10 }, { wch: 32 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Customers');
  XLSX.writeFile(wb, `US-Printings-Customers-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function exportCustomerProfilePDF(
  profile: CustomerProfileData,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const c = profile.customer;

  drawBrandHeader(doc, 'Customer Profile', settings, c.customer_code);

  autoTable(doc, {
    startY: 100,
    head: [['Profile Field', 'Details']],
    body: [
      ['Customer Code', c.customer_code],
      ['Full Name', c.name],
      ['Company Name', c.company_name || '—'],
      ['Customer Type', c.customer_type],
      ['Mobile Number', c.mobile],
      ['WhatsApp', c.whatsapp || '—'],
      ['Address', c.address || '—'],
      ['Registration Date', formatDisplayDate(c.registration_date, dateFormat)],
      ['Account Status', c.is_active === 1 ? 'Active' : 'Inactive'],
      ['Notes', c.notes || '—'],
    ],
    margin: getTableMargin(doc),
    styles: { fontSize: 9.2, cellPadding: 6.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 160 } },
  });

  autoTable(doc, {
    startY: getLastTableY(doc, 320) + 18,
    head: [['Account Financial Summary', 'Amount']],
    body: [
      ['Opening Balance', formatCurrency(profile.summary.opening_balance, currency)],
      ['Total Invoiced Sales', formatCurrency(profile.summary.total_invoiced, currency)],
      ['Total Payments Received', formatCurrency(profile.summary.total_payments, currency)],
      ['Debit Adjustments', formatCurrency(profile.summary.total_debit_adjustments, currency)],
      ['Credit Adjustments', formatCurrency(profile.summary.total_credit_adjustments, currency)],
      ['Pending Balance Due', formatCurrency(profile.summary.pending_balance, currency)],
      ['Active / Completed Orders', `${profile.summary.active_orders} active  /  ${profile.summary.completed_orders} completed`],
    ],
    margin: getTableMargin(doc),
    styles: { fontSize: 9.2, cellPadding: 6.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === 5) {
        hookData.cell.styles.fillColor = [239, 246, 255];
        hookData.cell.styles.textColor = [29, 78, 216];
        hookData.cell.styles.fontStyle = 'bold';
      }
    },
  });

  drawFooter(doc, settings);
  return finishPdf(doc, `Customer-Profile-${c.customer_code}.pdf`, `Customer Profile — ${c.name}`, mode);
}

export function exportCustomerLedgerPDF(
  profile: CustomerProfileData,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const pageW = doc.internal.pageSize.getWidth();
  drawBrandHeader(doc, 'Customer Ledger', settings, profile.customer.customer_code);

  doc.setFillColor(244, 247, 251);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(38, 96, pageW - 76, 62, 5, 5, 'FD');

  const custLedgerMaxW = pageW - 38 - 190 - 52;
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`${profile.customer.name} (${profile.customer.customer_code})`, 52, 117, { maxWidth: custLedgerMaxW });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(71, 85, 105);
  doc.text(profile.customer.company_name || 'Individual Account', 52, 132, { maxWidth: custLedgerMaxW });
  doc.text(`Mobile: ${profile.customer.mobile}`, 52, 146, { maxWidth: custLedgerMaxW });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(15, 23, 42);
  doc.text(`Invoiced: ${formatCurrency(profile.summary.total_invoiced, currency)}`, pageW - 52, 116, { align: 'right' });
  doc.setTextColor(21, 128, 61);
  doc.text(`Paid: ${formatCurrency(profile.summary.total_payments, currency)}`, pageW - 52, 130, { align: 'right' });
  doc.setTextColor(29, 78, 216);
  doc.text(`Pending: ${formatCurrency(profile.summary.pending_balance, currency)}`, pageW - 52, 146, { align: 'right' });

  if (profile.ledger.length === 0) {
    drawNoDataBox(doc, 174, 'No ledger entries recorded for this customer yet.');
  } else {
    const totDebit = profile.ledger.reduce((s, e) => s + Number(e.debit || 0), 0);
    const totCredit = profile.ledger.reduce((s, e) => s + Number(e.credit || 0), 0);
    autoTable(doc, {
      startY: 174,
      head: [['Date', 'Reference', 'Type', 'Description', 'Debit', 'Credit', 'Balance']],
      body: profile.ledger.map((e) => [
        formatDisplayDate(e.date, dateFormat),
        e.ref_number,
        e.entry_type,
        e.description,
        e.debit > 0 ? formatCurrency(e.debit, currency) : '—',
        e.credit > 0 ? formatCurrency(e.credit, currency) : '—',
        formatCurrency(e.balance, currency),
      ]),
      foot: [[
        '', '', '', 'Totals / Closing Balance',
        formatCurrency(totDebit, currency),
        formatCurrency(totCredit, currency),
        formatCurrency(profile.summary.pending_balance, currency),
      ]],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.2, cellPadding: 5.5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Ledger-${profile.customer.customer_code}.pdf`, `Customer Ledger — ${profile.customer.customer_code}`, mode);
}

export function exportCustomerStatementPDF(
  profile: CustomerProfileData,
  settings: Partial<CompanySettings>,
  periodLabel = 'Full Account History',
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const pageW = doc.internal.pageSize.getWidth();

  drawBrandHeader(doc, 'Account Statement', settings, `STMT-${profile.customer.customer_code}`);

  doc.setFillColor(244, 247, 251);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(38, 96, pageW - 76, 62, 5, 5, 'FD');

  const stmtMaxW = pageW - 38 - 190 - 52;
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(profile.customer.name, 52, 117, { maxWidth: stmtMaxW });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(71, 85, 105);
  doc.text([profile.customer.company_name, profile.customer.mobile].filter(Boolean).join('  ·  '), 52, 132, { maxWidth: stmtMaxW });
  doc.text(`Statement Period: ${periodLabel}`, 52, 146, { maxWidth: stmtMaxW });

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text(`Opening: ${formatCurrency(profile.summary.opening_balance, currency)}`, pageW - 52, 116, { align: 'right' });
  doc.text(`Billed: ${formatCurrency(profile.summary.total_invoiced, currency)}`, pageW - 52, 130, { align: 'right' });
  doc.setTextColor(29, 78, 216);
  doc.text(`Balance Due: ${formatCurrency(profile.summary.pending_balance, currency)}`, pageW - 52, 146, { align: 'right' });

  const stmtRows = profile.ledger.filter((e) => !e.is_memo);
  if (stmtRows.length === 0) {
    drawNoDataBox(doc, 174, 'No statement transactions recorded for this period.');
  } else {
    const sumCharges = stmtRows.reduce((s, e) => s + Number(e.debit || 0), 0);
    const sumPayments = stmtRows.reduce((s, e) => s + Number(e.credit || 0), 0);
    autoTable(doc, {
      startY: 174,
      head: [['Date', 'Reference', 'Activity', 'Description', 'Charges', 'Payments', 'Running Due']],
      body: stmtRows.map((e) => [
        formatDisplayDate(e.date, dateFormat),
        e.ref_number,
        e.entry_type,
        e.description,
        e.debit > 0 ? formatCurrency(e.debit, currency) : '—',
        e.credit > 0 ? formatCurrency(e.credit, currency) : '—',
        formatCurrency(e.balance, currency),
      ]),
      foot: [[
        '', '', '', 'Totals / Closing Balance',
        formatCurrency(sumCharges, currency),
        formatCurrency(sumPayments, currency),
        formatCurrency(profile.summary.pending_balance, currency),
      ]],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.2, cellPadding: 5.5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings, 'Please verify this statement and contact accounts within 7 days for any discrepancy.');
  return finishPdf(doc, `Statement-${profile.customer.customer_code}.pdf`, `Account Statement — ${profile.customer.name}`, mode);
}

export function exportCustomerLedgerExcel(profile: CustomerProfileData, currency = 'PKR'): void {
  const rows = profile.ledger.map((e) => ({
    Date: e.date,
    Reference: e.ref_number,
    Type: e.entry_type,
    Description: e.description,
    [`Debit (${currency})`]: e.debit,
    [`Credit (${currency})`]: e.credit,
    [`Running Balance (${currency})`]: e.balance,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Ledger');
  XLSX.writeFile(wb, `Ledger-${profile.customer.customer_code}.xlsx`);
}

// =========================================================================
// B. PRINTING DOCUMENTS
// =========================================================================

export function exportJobOrderPDF(
  order: JobOrder,
  items: JobOrderItem[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download',
  hideFinancials = false
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const pageW = doc.internal.pageSize.getWidth();
  const showMoney = !hideFinancials && !order.financials_restricted;

  drawBrandHeader(
    doc,
    'Job Order Sheet',
    settings,
    order.order_number,
    formatDisplayDate(order.order_date, dateFormat)
  );

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(38, 96, pageW - 76, 74, 5, 5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('CUSTOMER', 52, 114);
  doc.text('DELIVERY DATE', 240, 114);
  doc.text('STATUS / PRIORITY', 400, 114);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(10.2);
  doc.text(order.customer_name || 'Customer', 52, 129, { maxWidth: 176 });
  doc.text(formatDisplayDate(order.due_date, dateFormat), 240, 129, { maxWidth: 148 });
  doc.text(`${order.status} · ${order.priority}`, 400, 129, { maxWidth: pageW - 52 - 400 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text([order.customer_company, order.customer_mobile].filter(Boolean).join('  ·  ') || '—', 52, 147, { maxWidth: 176 });
  doc.text(`Machine: ${order.machine_name || 'Unassigned'}`, 240, 147, { maxWidth: 148 });
  doc.text(`Operator: ${order.assigned_operator || '—'}`, 400, 147, { maxWidth: pageW - 52 - 400 });

  const lineItems: JobOrderItem[] = items.length > 0
    ? items
    : [{
        product_id: order.product_id,
        product_category: order.product_category || '',
        product_name: order.product_name,
        quantity: order.quantity,
        custom_width: order.custom_width || '',
        custom_height: order.custom_height || '',
        unit: order.unit || 'pcs',
        paper_type: order.paper_type,
        gsm: order.gsm,
        paper_size: order.paper_size,
        printing_colours: order.colour,
        printing_sides: order.printing_sides || '',
        machine_id: order.machine_id ?? null,
        finishing: order.finishing,
        special_instructions: order.notes,
        unit_rate: order.unit_price,
        line_total: order.total_amount,
      }];

  autoTable(doc, {
    startY: 186,
    head: showMoney
      ? [['Product & Specs', 'Paper / GSM / Size', 'Colours & Finishing', 'Qty', 'Rate', 'Line Total']]
      : [['Product & Specs', 'Paper / GSM / Size', 'Colours & Finishing', 'Qty']],
    body: lineItems.map((it) => {
      const dims = it.custom_width && it.custom_height ? `${it.custom_width} × ${it.custom_height}` : '';
      const spec = [it.product_name, dims, it.special_instructions].filter(Boolean).join('\n');
      const paper = [it.paper_type, it.gsm, it.paper_size].filter(Boolean).join('\n') || '—';
      const print = [it.printing_colours, it.printing_sides, it.finishing].filter(Boolean).join('\n') || '—';
      const qty = `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`;
      return showMoney
        ? [spec, paper, print, qty, formatCurrency(it.unit_rate, currency), formatCurrency(it.line_total, currency)]
        : [spec, paper, print, qty];
    }),
    margin: getTableMargin(doc),
    styles: { fontSize: 8.5, cellPadding: 6.5, valign: 'top', textColor: [15, 23, 42] },
    headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: showMoney
      ? { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right', fontStyle: 'bold' } }
      : { 3: { halign: 'right', fontStyle: 'bold' } },
  });

  let y = getLastTableY(doc, 320) + 24;
  if (showMoney) {
    const rx = pageW - 38;
    const subtotal = order.subtotal ?? order.total_amount + (order.discount_amount || 0);
    const remaining = order.remaining_balance ?? Math.max(0, order.total_amount - (order.advance_received || 0));
    const hasDiscount = (order.discount_amount || 0) > 0;
    const boxW = 232;
    const boxX = rx - boxW;
    const rowsCount = 4 + (hasDiscount ? 1 : 0);
    const boxH = rowsCount * 17 + 20;
    y = ensurePdfSpace(doc, y, boxH + 16);
    const boxTop = y - 14;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(boxX, boxTop, boxW, boxH, 5, 5, 'FD');

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text('Subtotal', boxX + 12, y);
    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(subtotal, currency), rx - 12, y, { align: 'right' });
    y += 16;
    if (hasDiscount) {
      doc.setTextColor(71, 85, 105);
      doc.text('Discount', boxX + 12, y);
      doc.setTextColor(185, 28, 28);
      doc.text(`- ${formatCurrency(order.discount_amount || 0, currency)}`, rx - 12, y, { align: 'right' });
      y += 16;
    }
    doc.setDrawColor(203, 213, 225);
    doc.line(boxX + 10, y - 9, rx - 10, y - 9);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(11, 31, 58);
    doc.text('Order Total', boxX + 12, y + 3);
    doc.text(formatCurrency(order.total_amount, currency), rx - 12, y + 3, { align: 'right' });
    y += 19;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(21, 128, 61);
    doc.text('Advance Received', boxX + 12, y);
    doc.text(formatCurrency(order.advance_received || 0, currency), rx - 12, y, { align: 'right' });
    y += 16;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(remaining > 0 ? 180 : 21, remaining > 0 ? 83 : 128, remaining > 0 ? 9 : 61);
    doc.text('Remaining Balance', boxX + 12, y);
    doc.text(formatCurrency(remaining, currency), rx - 12, y, { align: 'right' });
    y = boxTop + boxH;
  }

  if (order.notes) {
    const noteLines = doc.splitTextToSize(order.notes, pageW - 76) as string[];
    const notesStart = ensurePdfSpace(doc, y + 20, noteLines.length * 12 + 24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text('Special Order Instructions:', 38, notesStart);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(noteLines, 38, notesStart + 14);
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Job-Order-${order.order_number}.pdf`, `Job Order — ${order.order_number}`, mode);
}

/**
 * COMPACT 80mm THERMAL-READY MACHINE PRODUCTION SLIP PDF.
 * Auto-fits exact height to eliminate blank pages and wasted paper.
 * Strictly production-only internal press-floor copy.
 */
export function exportMachineSlipPDF(
  slip: MachineSlip,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  // Standard 80mm thermal roll width (80mm = 226.77pt) with tight printable margins
  const rollW = 226.77;
  const mx = 10;
  const contentW = rollW - mx * 2;
  const lineH = 9.5;

  // Measure wrapped text height upfront so the PDF fits tightly onto 1 single slip
  const measure = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: [rollW, 600] });
  const wrap = (text: string, fontSize: number, width: number, bold = false): string[] => {
    measure.setFont('helvetica', bold ? 'bold' : 'normal');
    measure.setFontSize(fontSize);
    return measure.splitTextToSize(text || '', width) as string[];
  };

  const slipLogoW = 148;
  const slipLogoH = slipLogoW / US_PRINTINGS_LOGO_ASPECT;

  let estH = 10; // top margin
  estH += slipLogoH + 10; // official logo + gap
  estH += 10; // slip subtitle
  if (slip.reprint_count > 0) estH += 9;
  estH += 8; // divider

  // Compact metadata block (7 rows)
  const metaRows: Array<[string, string]> = [
    ['Slip #', slip.slip_number],
    ['Job Order', slip.order_number],
    ['Date', formatDisplayDate(slip.slip_date, dateFormat)],
    ['Delivery', formatDisplayDate(slip.delivery_date, dateFormat)],
    ['Customer', slip.customer_name || '—'],
    ['Machine', slip.machine_name || 'Unassigned'],
    ['Operator', slip.operator_name || '—'],
  ];
  for (const [, v] of metaRows) {
    const lines = wrap(v, 7.6, contentW - 58, true);
    estH += Math.max(1, lines.length) * 9.5;
  }
  estH += 8; // dashed divider + items header
  estH += 10;

  // Pre-measure every production item block
  const measuredItems = slip.items.map((it) => {
    const qtyLabel = `${it.quantity.toLocaleString()} ${it.unit}`;
    measure.setFont('helvetica', 'bold');
    measure.setFontSize(7.8);
    const qtyReserve = Math.max(52, measure.getTextWidth(qtyLabel) + 8);
    const titleLines = wrap(it.product_name, 7.8, Math.max(60, contentW - qtyReserve), true);
    const specLine = [it.product_size || 'Standard', it.paper_type, it.gsm, it.paper_size]
      .filter(Boolean)
      .join(' · ');
    const specLines = specLine ? wrap(specLine, 6.8, contentW) : [];
    const finishLine = [it.printing_colours, it.printing_sides, it.finishing]
      .filter(Boolean)
      .join(' · ');
    const finishLines = finishLine ? wrap(finishLine, 6.8, contentW) : [];
    const noteLines = it.special_instructions
      ? wrap(`Note: ${it.special_instructions}`, 6.8, contentW)
      : [];
    const blockH =
      Math.max(1, titleLines.length) * 9.2 +
      specLines.length * 8.2 +
      finishLines.length * 8.2 +
      noteLines.length * 8.2 +
      6;
    estH += blockH;
    return { qtyLabel, titleLines, specLines, finishLines, noteLines };
  });

  const prodNoteLines = slip.production_notes
    ? wrap(slip.production_notes, 7, contentW)
    : [];
  if (prodNoteLines.length > 0) {
    estH += 19.5 + prodNoteLines.length * 8.5;
  }

  // Checklist + compact wastage line + signatures + footer + tight 14pt bottom margin
  estH += 9 + 12 + 22 + 8 + 9 + 8 + 14;

  const finalH = Math.max(200, Math.ceil(estH));
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: [rollW, finalH] });

  let y = 10;
  const drawSolidRule = (yy: number) => {
    doc.setDrawColor(29, 78, 216);
    doc.setLineWidth(0.95);
    doc.line(mx, yy, rollW - mx, yy);
  };
  const drawDashedRule = (yy: number) => {
    doc.setDrawColor(80, 80, 80);
    doc.setLineWidth(0.5);
    doc.setLineDashPattern([2.5, 2], 0);
    doc.line(mx, yy, rollW - mx, yy);
    doc.setLineDashPattern([], 0);
  };

  // Compact official US PRINTINGS logo centered cleanly at exact aspect ratio
  drawOfficialLogo(doc, (rollW - slipLogoW) / 2, y, slipLogoW);
  y += slipLogoH + 10;

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.text('MACHINE PRODUCTION SLIP', rollW / 2, y, { align: 'center' });
  y += 8.5;

  if (slip.reprint_count > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.text(`REPRINT COPY #${slip.reprint_count}`, rollW / 2, y, { align: 'center' });
    y += 8.5;
  }

  drawSolidRule(y - 2);
  y += 8;

  // Compact metadata key-value rows
  for (const [k, v] of metaRows) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(40, 40, 40);
    doc.text(k, mx, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(0, 0, 0);
    const lines = doc.splitTextToSize(v, contentW - 58) as string[];
    doc.text(lines, rollW - mx, y, { align: 'right' });
    y += Math.max(1, lines.length) * lineH;
  }

  y += 1;
  drawDashedRule(y);
  y += 9;

  // Section header: Items
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(0, 0, 0);
  doc.text('PRODUCTION ITEMS', mx, y);
  doc.text('QTY', rollW - mx, y, { align: 'right' });
  y += 9;

  measuredItems.forEach((m, idx) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(0, 0, 0);
    doc.text(m.titleLines, mx, y);
    doc.text(m.qtyLabel, rollW - mx, y, { align: 'right' });
    y += Math.max(1, m.titleLines.length) * 9.2;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(30, 30, 30);
    if (m.specLines.length > 0) {
      doc.text(m.specLines, mx, y);
      y += m.specLines.length * 8.2;
    }
    if (m.finishLines.length > 0) {
      doc.text(m.finishLines, mx, y);
      y += m.finishLines.length * 8.2;
    }
    if (m.noteLines.length > 0) {
      doc.setFont('helvetica', 'italic');
      doc.setTextColor(0, 0, 0);
      doc.text(m.noteLines, mx, y);
      y += m.noteLines.length * 8.2;
    }
    if (idx < measuredItems.length - 1) {
      doc.setDrawColor(180, 180, 180);
      doc.setLineWidth(0.35);
      doc.line(mx, y - 1, rollW - mx, y - 1);
    }
    y += 6;
  });

  if (prodNoteLines.length > 0) {
    drawDashedRule(y - 2);
    y += 8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(0, 0, 0);
    doc.text('PRESS NOTES:', mx, y);
    y += 8.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(prodNoteLines, mx, y);
    y += prodNoteLines.length * 8.5 + 3;
  }

  drawDashedRule(y - 2);
  y += 9;

  // Compact press checklist
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.6);
  doc.setTextColor(0, 0, 0);
  doc.text('[ ] Proof   [ ] Paper/GSM   [ ] Colour   [ ] Finish', rollW / 2, y, { align: 'center' });
  y += 12;

  // Single compact write-in line
  doc.setFontSize(6.5);
  doc.text('Wastage / Remarks:', mx, y);
  doc.setDrawColor(90, 90, 90);
  doc.setLineWidth(0.45);
  doc.line(mx + 62, y + 1, rollW - mx, y + 1);
  y += 22;

  // Compact 2-column signature row
  const midX = rollW / 2;
  doc.line(mx, y, midX - 8, y);
  doc.line(midX + 8, y, rollW - mx, y);
  y += 8;
  doc.setFontSize(6.4);
  doc.setTextColor(40, 40, 40);
  doc.text('Operator Sign', (mx + midX - 8) / 2, y, { align: 'center' });
  doc.text('QC Check', (midX + 8 + rollW - mx) / 2, y, { align: 'center' });
  y += 9;

  drawSolidRule(y);
  y += 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.2);
  doc.setTextColor(0, 0, 0);
  doc.text('SHOP FLOOR COPY — INTERNAL ONLY', rollW / 2, y, { align: 'center' });

  return finishPdf(doc, `Machine-Slip-${slip.slip_number}.pdf`, `Machine Slip — ${slip.slip_number}`, mode);
}

export function exportDeliveryDocumentPDF(
  order: JobOrder,
  items: JobOrderItem[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const pageW = doc.internal.pageSize.getWidth();

  drawBrandHeader(
    doc,
    'Delivery Challan / Dispatch Note',
    settings,
    `DC-${order.order_number}`,
    formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat)
  );

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(38, 96, pageW - 76, 68, 5, 5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('DELIVER TO', 52, 114);
  doc.text('REFERENCE ORDER', 370, 114);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.text(order.customer_name || 'Customer', 52, 130);
  doc.text(order.order_number, 370, 130);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(71, 85, 105);
  doc.text([order.customer_company, order.customer_mobile, order.customer_address].filter(Boolean).join('  ·  ') || '—', 52, 146, { maxWidth: 295 });
  doc.text(`Target Delivery: ${formatDisplayDate(order.due_date, dateFormat)}`, 370, 146);

  const lineItems: JobOrderItem[] = items.length > 0
    ? items
    : [{
        product_id: order.product_id,
        product_category: order.product_category || '',
        product_name: order.product_name,
        quantity: order.quantity,
        custom_width: order.custom_width || '',
        custom_height: order.custom_height || '',
        unit: order.unit || 'pcs',
        paper_type: order.paper_type,
        gsm: order.gsm,
        paper_size: order.paper_size,
        printing_colours: order.colour,
        printing_sides: order.printing_sides || '',
        machine_id: null,
        finishing: order.finishing,
        special_instructions: '',
        unit_rate: 0,
        line_total: 0,
      }];

  autoTable(doc, {
    startY: 182,
    head: [['#', 'Item / Print Description', 'Paper / Finishing Specs', 'Dispatched Qty', 'Received OK']],
    body: lineItems.map((it, idx) => [
      String(idx + 1),
      it.product_name,
      [it.paper_type, it.gsm, it.paper_size, it.finishing].filter(Boolean).join(' · ') || '—',
      `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
      '[  ] Yes   [  ] Short',
    ]),
    margin: getTableMargin(doc),
    styles: { fontSize: 9, cellPadding: 7, textColor: [15, 23, 42] },
    headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 0: { cellWidth: 28 }, 3: { halign: 'right', fontStyle: 'bold' }, 4: { cellWidth: 96, halign: 'center' } },
  });

  const y = ensurePdfSpace(doc, getLastTableY(doc, 320) + 56, 72);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(71, 85, 105);
  doc.text('Received the above printed goods in good condition and accurate quantity.', 38, y - 22);
  doc.setDrawColor(148, 163, 184);
  const sigW = (pageW - 76 - 48) / 3;
  doc.line(38, y + 32, 38 + sigW, y + 32);
  doc.line(38 + sigW + 24, y + 32, 38 + sigW * 2 + 24, y + 32);
  doc.line(38 + sigW * 2 + 48, y + 32, pageW - 38, y + 32);
  doc.setFontSize(8);
  doc.text('Dispatched By (US Printings)', 38 + sigW / 2, y + 46, { align: 'center' });
  doc.text('Courier / Rider Name & Sign', 38 + sigW * 1.5 + 24, y + 46, { align: 'center' });
  doc.text('Receiver Name & Signature', 38 + sigW * 2.5 + 48, y + 46, { align: 'center' });

  drawFooter(doc, settings);
  return finishPdf(doc, `Delivery-${order.order_number}.pdf`, `Delivery Document — ${order.order_number}`, mode);
}

export function exportInvoicePDF(
  invoice: Invoice,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const pageW = doc.internal.pageSize.getWidth();

  drawBrandHeader(
    doc,
    'Commercial Invoice',
    settings,
    invoice.invoice_number,
    formatDisplayDate(invoice.invoice_date, dateFormat)
  );

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(38, 94, pageW - 76, 78, 5, 5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(100, 116, 139);
  doc.text('BILL TO', 52, 111);
  doc.text('INVOICE DETAILS', pageW - 52, 111, { align: 'right' });

  const billToMaxW = pageW - 76 - 210;
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(11);
  doc.text(invoice.customer_name || 'Customer', 52, 127, { maxWidth: billToMaxW });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(71, 85, 105);
  if (invoice.customer_company) doc.text(invoice.customer_company, 52, 141, { maxWidth: billToMaxW });
  if (invoice.customer_mobile) doc.text(`Phone: ${invoice.customer_mobile}`, 52, invoice.customer_company ? 155 : 141, { maxWidth: billToMaxW });

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(8.8);
  doc.text(`Invoice Date: ${formatDisplayDate(invoice.invoice_date, dateFormat)}`, pageW - 52, 125, { align: 'right' });
  doc.text(`Due Date: ${formatDisplayDate(invoice.due_date, dateFormat)}`, pageW - 52, 138, { align: 'right' });
  if (invoice.order_number) {
    doc.text(`Job Order: ${invoice.order_number}`, pageW - 52, 151, { align: 'right' });
  }
  doc.setFont('helvetica', 'bold');
  const statusColor: [number, number, number] =
    invoice.status === 'Paid' ? [21, 128, 61] : invoice.status === 'Cancelled' ? [185, 28, 28] : [29, 78, 216];
  doc.setTextColor(...statusColor);
  doc.text(`Status: ${invoice.status}`, pageW - 52, invoice.order_number ? 164 : 151, { align: 'right' });

  const items = invoice.items || [];
  autoTable(doc, {
    startY: 186,
    head: [['Product Name', 'Description', 'Quantity', 'Rate', 'Total Amount']],
    body: items.length > 0
      ? items.map((it) => [
          it.product_name,
          it.description || '—',
          `${Number(it.quantity).toLocaleString()} ${it.unit}`,
          formatCurrency(it.unit_rate, currency),
          formatCurrency(it.line_total ?? Number(it.quantity) * Number(it.unit_rate), currency),
        ])
      : [[invoice.notes || 'Commercial Printing Job', '—', '1', formatCurrency(invoice.subtotal, currency), formatCurrency(invoice.subtotal, currency)]],
    margin: getTableMargin(doc),
    styles: { fontSize: 9, cellPadding: 6.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right', fontStyle: 'bold' } },
  });

  const payments = invoice.payments || [];
  const advancePaid =
    invoice.advance_amount ??
    payments
      .filter((p) => (p.payment_type || 'Payment') === 'Advance')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
  const additionalPaid = Math.max(0, Math.round((invoice.paid_amount - advancePaid) * 100) / 100);
  const hasSeparateAdvance = advancePaid > 0;

  const rx = pageW - 38;
  const boxW = 240;
  const boxX = rx - boxW;
  const rowsCount =
    4 +
    (invoice.discount_amount > 0 ? 1 : 0) +
    (invoice.tax_amount > 0 ? 1 : 0) +
    (hasSeparateAdvance ? 1 : 0) +
    (hasSeparateAdvance && additionalPaid > 0 ? 1 : 0);
  const boxH = rowsCount * 17 + 20;
  let y = ensurePdfSpace(doc, getLastTableY(doc, 300) + 24, boxH + 16);
  const boxTop = y - 14;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(boxX, boxTop, boxW, boxH, 5, 5, 'FD');

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  doc.text('Subtotal', boxX + 12, y);
  doc.setTextColor(15, 23, 42);
  doc.text(formatCurrency(invoice.subtotal, currency), rx - 12, y, { align: 'right' });
  y += 16;
  if (invoice.discount_amount > 0) {
    doc.setTextColor(71, 85, 105);
    doc.text('Discount', boxX + 12, y);
    doc.setTextColor(185, 28, 28);
    doc.text(`- ${formatCurrency(invoice.discount_amount, currency)}`, rx - 12, y, { align: 'right' });
    y += 16;
  }
  if (invoice.tax_amount > 0) {
    doc.setTextColor(71, 85, 105);
    doc.text('Tax', boxX + 12, y);
    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(invoice.tax_amount, currency), rx - 12, y, { align: 'right' });
    y += 16;
  }
  doc.setDrawColor(203, 213, 225);
  doc.line(boxX + 10, y - 9, rx - 10, y - 9);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(11, 31, 58);
  doc.text('Grand Total', boxX + 12, y + 3);
  doc.text(formatCurrency(invoice.total_amount, currency), rx - 12, y + 3, { align: 'right' });
  y += 19;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  if (hasSeparateAdvance) {
    doc.setTextColor(21, 128, 61);
    doc.text('Advance Payment', boxX + 12, y);
    doc.text(formatCurrency(advancePaid, currency), rx - 12, y, { align: 'right' });
    y += 16;
    if (additionalPaid > 0) {
      doc.setTextColor(21, 128, 61);
      doc.text('Additional Payments', boxX + 12, y);
      doc.text(formatCurrency(additionalPaid, currency), rx - 12, y, { align: 'right' });
      y += 16;
    }
  }
  doc.setTextColor(21, 128, 61);
  doc.text(hasSeparateAdvance ? 'Total Received' : 'Amount Received', boxX + 12, y);
  doc.text(formatCurrency(invoice.paid_amount, currency), rx - 12, y, { align: 'right' });
  y += 16;
  doc.setFont('helvetica', 'bold');
  const due = Math.max(0, invoice.total_amount - invoice.paid_amount);
  doc.setTextColor(due > 0 ? 180 : 21, due > 0 ? 83 : 128, due > 0 ? 9 : 61);
  doc.text('Remaining Balance', boxX + 12, y);
  doc.text(formatCurrency(due, currency), rx - 12, y, { align: 'right' });

  if (payments.length > 0) {
    const historyStartY = ensurePdfSpace(doc, boxTop + rowsCount * 17 + 42, 76);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Payment History', 38, historyStartY);
    autoTable(doc, {
      startY: historyStartY + 8,
      head: [['Date', 'Receipt #', 'Type', 'Method', 'Amount']],
      body: payments.map((p) => [
        formatDisplayDate(p.payment_date, dateFormat),
        p.receipt_number,
        p.payment_type || 'Payment',
        p.method,
        formatCurrency(p.amount, currency),
      ]),
      margin: getTableMargin(doc),
      styles: { fontSize: 8.5, cellPadding: 5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 4: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings, settings.invoice_footer || undefined);
  return finishPdf(doc, `${invoice.invoice_number}.pdf`, `Invoice — ${invoice.invoice_number}`, mode);
}

// =========================================================================
// C. FINANCIAL DOCUMENTS
// =========================================================================

export function exportPaymentReceiptPDF(
  payment: Payment,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a5' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const pageW = doc.internal.pageSize.getWidth();

  drawBrandHeader(
    doc,
    'Payment Receipt',
    settings,
    payment.receipt_number,
    formatDisplayDate(payment.payment_date, dateFormat)
  );

  const mx = getPdfMarginX(doc);
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text('Received From', mx, 96);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(payment.customer_name || 'Customer', mx, 112, { maxWidth: pageW - mx * 2 });
  if (payment.customer_company) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(71, 85, 105);
    doc.text(payment.customer_company, mx, 126, { maxWidth: pageW - mx * 2 });
  }

  autoTable(doc, {
    startY: payment.customer_company ? 144 : 132,
    head: [['Receipt Detail', 'Value']],
    body: [
      ['Receipt Number', payment.receipt_number],
      ['Payment Date', formatDisplayDate(payment.payment_date, dateFormat)],
      ['Linked Invoice', payment.invoice_number || 'General On-Account Payment'],
      ['Payment Method', payment.method],
      ['Reference / Cheque #', payment.reference_no || '—'],
      ['Amount Received', formatCurrency(payment.amount, currency)],
      ['Notes', payment.notes || '—'],
    ],
    margin: getTableMargin(doc),
    styles: { fontSize: 9, cellPadding: 7, textColor: [15, 23, 42] },
    headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 132 }, 1: { halign: 'right' } },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === 5) {
        hookData.cell.styles.fillColor = [240, 253, 244];
        hookData.cell.styles.textColor = [21, 128, 61];
        hookData.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const sigY = Math.min(doc.internal.pageSize.getHeight() - 78, Math.max(getLastTableY(doc, 340) + 52, 385));
  doc.setDrawColor(148, 163, 184);
  doc.line(pageW - mx - 140, sigY, pageW - mx, sigY);
  doc.setFontSize(8.2);
  doc.setTextColor(100, 116, 139);
  doc.text('Authorized Signature', pageW - mx - 70, sigY + 13, { align: 'center' });

  drawFooter(doc, settings);
  return finishPdf(doc, `Receipt-${payment.receipt_number}.pdf`, `Payment Receipt — ${payment.receipt_number}`, mode);
}

export function exportExpensesPDF(
  expenses: Expense[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);

  drawBrandHeader(doc, 'Expense Report', settings, `Total: ${formatCurrency(total, currency)}`);

  if (expenses.length === 0) {
    drawNoDataBox(doc, 104, 'No expense vouchers recorded for the current filter.');
  } else {
    autoTable(doc, {
      startY: 100,
      head: [['Voucher #', 'Date', 'Category', 'Description', 'Method', 'Amount']],
      body: expenses.map((e) => [
        e.expense_number,
        formatDisplayDate(e.expense_date, dateFormat),
        e.category,
        e.title,
        e.payment_method,
        formatCurrency(e.amount, currency),
      ]),
      foot: [['', '', '', `${expenses.length} voucher(s)`, 'Total', formatCurrency(total, currency)]],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.5, cellPadding: 6, textColor: [15, 23, 42] },
      headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Expenses-${new Date().toISOString().slice(0, 10)}.pdf`, 'Operating Expense Report', mode);
}

export function exportPurchasesReportPDF(
  purchases: Purchase[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = purchases.reduce((s, p) => s + Number(p.total_amount || 0), 0);
  const pending = purchases.reduce((s, p) => s + Number(p.remaining_amount || 0), 0);

  drawBrandHeader(doc, 'Purchase Report', settings, `${purchases.length} Orders`);

  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Total Purchased: ${formatCurrency(total, currency)}    ·    Pending Payable: ${formatCurrency(pending, currency)}`, 38, 102);

  if (purchases.length === 0) {
    drawNoDataBox(doc, 118, 'No purchase orders recorded for the current filter.');
  } else {
    const paidTotal = purchases.reduce((s, p) => s + Number(p.paid_amount || 0), 0);
    autoTable(doc, {
      startY: 116,
      head: [['PO #', 'Date', 'Supplier', 'Item Description', 'Qty', 'Total', 'Paid', 'Remaining', 'Status']],
      body: purchases.map((p) => [
        p.purchase_number,
        formatDisplayDate(p.purchase_date, dateFormat),
        p.supplier_name || '—',
        p.item_description,
        String(p.quantity),
        formatCurrency(p.total_amount, currency),
        formatCurrency(p.paid_amount, currency),
        formatCurrency(p.remaining_amount, currency),
        p.status,
      ]),
      foot: [[
        '', '', '', 'Totals', `${purchases.length} PO(s)`,
        formatCurrency(total, currency),
        formatCurrency(paidTotal, currency),
        formatCurrency(pending, currency),
        '',
      ]],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.3, cellPadding: 5.5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Purchases-${new Date().toISOString().slice(0, 10)}.pdf`, 'Supplier Purchase Report', mode);
}

export function exportSupplierLedgerPDF(
  supplier: Supplier,
  ledger: SupplierLedgerEntry[],
  pendingPayable: number,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const pageW = doc.internal.pageSize.getWidth();
  drawBrandHeader(doc, 'Supplier Ledger', settings, supplier.supplier_code);

  doc.setFillColor(244, 247, 251);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(38, 96, pageW - 76, 58, 5, 5, 'FD');

  const supMaxW = pageW - 38 - 190 - 52;
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`${supplier.company_name || supplier.name} (${supplier.supplier_code})`, 52, 117, { maxWidth: supMaxW });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(71, 85, 105);
  doc.text([supplier.name, supplier.phone].filter(Boolean).join('  ·  '), 52, 133, { maxWidth: supMaxW });

  const totDr = ledger.reduce((s, e) => s + Number(e.debit || 0), 0);
  const totCr = ledger.reduce((s, e) => s + Number(e.credit || 0), 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(15, 23, 42);
  doc.text(`Purchases: ${formatCurrency(totDr, currency)}`, pageW - 52, 116, { align: 'right' });
  doc.setTextColor(21, 128, 61);
  doc.text(`Paid: ${formatCurrency(totCr, currency)}`, pageW - 52, 130, { align: 'right' });
  doc.setTextColor(29, 78, 216);
  doc.text(`Payable: ${formatCurrency(pendingPayable, currency)}`, pageW - 52, 144, { align: 'right' });

  if (ledger.length === 0) {
    drawNoDataBox(doc, 170, 'No ledger transactions recorded for this supplier yet.');
  } else {
    autoTable(doc, {
      startY: 170,
      head: [['Date', 'Reference', 'Type', 'Description', 'Purchase (Dr)', 'Paid (Cr)', 'Balance']],
      body: ledger.map((e) => [
        formatDisplayDate(e.date, dateFormat),
        e.ref_number,
        e.entry_type,
        e.description,
        e.debit > 0 ? formatCurrency(e.debit, currency) : '—',
        e.credit > 0 ? formatCurrency(e.credit, currency) : '—',
        formatCurrency(e.balance, currency),
      ]),
      foot: [[
        '', '', '', 'Totals / Closing Payable',
        formatCurrency(totDr, currency),
        formatCurrency(totCr, currency),
        formatCurrency(pendingPayable, currency),
      ]],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.5, cellPadding: 5.5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Supplier-Ledger-${supplier.supplier_code}.pdf`, `Supplier Ledger — ${supplier.company_name || supplier.name}`, mode);
}

// =========================================================================
// D. STAFF & PAYROLL DOCUMENTS
// =========================================================================

export function exportEmployeeProfilePDF(
  employee: Employee,
  salaries: SalaryPayment[],
  settings: Partial<CompanySettings>,
  showSalary = true,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  drawBrandHeader(doc, 'Employee Profile', settings, employee.employee_code);

  const profileRows: Array<[string, string]> = [
    ['Employee Code', employee.employee_code],
    ['Full Name', employee.full_name],
    ['Designation', employee.designation],
    ['Department', employee.department],
    ['Phone', employee.phone || '—'],
    ['Emergency Contact', employee.emergency_contact || '—'],
    ['Address', employee.address || '—'],
    ['Joining Date', formatDisplayDate(employee.joining_date, dateFormat)],
    ['Salary Type', employee.salary_type || 'Monthly'],
    ['Employment Status', employee.is_active === 1 ? 'Active' : 'Inactive'],
  ];
  if (showSalary) {
    profileRows.push(['Monthly Base Salary', formatCurrency(employee.monthly_salary, currency)]);
  }
  if (employee.notes) profileRows.push(['Notes', employee.notes]);

  autoTable(doc, {
    startY: 100,
    head: [['Field', 'Information']],
    body: profileRows,
    margin: getTableMargin(doc),
    styles: { fontSize: 9.2, cellPadding: 6.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 165 } },
  });

  if (showSalary && salaries.length > 0) {
    autoTable(doc, {
      startY: getLastTableY(doc, 360) + 20,
      head: [['Month', 'Paid Date', 'Net Paid', 'Remaining', 'Status']],
      body: salaries.slice(0, 12).map((s) => [
        s.month_label,
        formatDisplayDate(s.payment_date, dateFormat),
        formatCurrency(s.amount, currency),
        formatCurrency(s.remaining_salary || 0, currency),
        s.status,
      ]),
      margin: getTableMargin(doc),
      styles: { fontSize: 8.5, cellPadding: 5.5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
      ...PDF_TABLE_DEFAULTS,
      columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' } },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Employee-Profile-${employee.employee_code}.pdf`, `Employee Profile — ${employee.full_name}`, mode);
}

export function exportSalarySlipPDF(
  salary: SalaryPayment,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  drawBrandHeader(doc, 'Employee Salary Slip', settings, salary.month_label, formatDisplayDate(salary.payment_date, dateFormat));

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(`${salary.employee_name || 'Employee'} (${salary.employee_code || ''})`, 38, 108);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  const empMetaParts = [
    salary.designation,
    salary.department,
    `Paid: ${formatDisplayDate(salary.payment_date, dateFormat)}`,
  ].filter(Boolean);
  doc.text(empMetaParts.join(' · '), 38, 124);

  const netPayable = Math.max(0, (salary.base_salary || salary.amount) + (salary.bonus || 0) - (salary.advance_amount || 0) - (salary.deductions || 0));

  autoTable(doc, {
    startY: 146,
    head: [['Payroll Component', 'Amount']],
    body: [
      ['Base Monthly Salary', formatCurrency(salary.base_salary || salary.amount, currency)],
      ['Bonus / Overtime', formatCurrency(salary.bonus || 0, currency)],
      ['Less: Salary Advance', `- ${formatCurrency(salary.advance_amount || 0, currency)}`],
      ['Less: Deductions', `- ${formatCurrency(salary.deductions || 0, currency)}`],
      ['Net Payable Salary', formatCurrency(netPayable, currency)],
      ['Amount Paid', formatCurrency(salary.amount, currency)],
      ['Remaining Salary', formatCurrency(salary.remaining_salary || 0, currency)],
      ['Payment Method / Status', `${salary.payment_method || 'Bank Transfer'} · ${salary.status}`],
    ],
    margin: getTableMargin(doc),
    styles: { fontSize: 9.6, cellPadding: 8, textColor: [15, 23, 42] },
    headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === 4) {
        hookData.cell.styles.fillColor = [239, 246, 255];
        hookData.cell.styles.textColor = [11, 31, 58];
        hookData.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const slipPageW = doc.internal.pageSize.getWidth();
  const slipSigY = ensurePdfSpace(doc, getLastTableY(doc, 380) + 64, 48);
  doc.setDrawColor(148, 163, 184);
  doc.line(38, slipSigY, 200, slipSigY);
  doc.line(slipPageW - 200, slipSigY, slipPageW - 38, slipSigY);
  doc.setFontSize(8.2);
  doc.setTextColor(100, 116, 139);
  doc.text('Employee Signature', 119, slipSigY + 13, { align: 'center' });
  doc.text('Authorized Signature', slipPageW - 119, slipSigY + 13, { align: 'center' });

  drawFooter(doc, settings);
  return finishPdf(
    doc,
    `Salary-Slip-${(salary.employee_name || 'Employee').replace(/\s+/g, '-')}-${salary.month_label.replace(/\s+/g, '-')}.pdf`,
    `Salary Slip — ${salary.employee_name || 'Employee'} (${salary.month_label})`,
    mode
  );
}

export function exportSalaryHistoryPDF(
  employee: Employee,
  salaries: SalaryPayment[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalPaid = salaries.reduce((s, r) => s + Number(r.amount || 0), 0);

  drawBrandHeader(doc, 'Employee Salary History', settings, employee.employee_code);

  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(`${employee.full_name}  ·  ${employee.designation} (${employee.department})  ·  Total Disbursed: ${formatCurrency(totalPaid, currency)}`, 38, 102);

  if (salaries.length === 0) {
    drawNoDataBox(doc, 120, 'No salary payments recorded for this employee yet.');
  } else {
    const sumBase = salaries.reduce((s, r) => s + Number(r.base_salary || 0), 0);
    const sumBonus = salaries.reduce((s, r) => s + Number(r.bonus || 0), 0);
    const sumAdv = salaries.reduce((s, r) => s + Number(r.advance_amount || 0), 0);
    const sumDed = salaries.reduce((s, r) => s + Number(r.deductions || 0), 0);
    const sumRem = salaries.reduce((s, r) => s + Number(r.remaining_salary || 0), 0);
    autoTable(doc, {
      startY: 118,
      head: [['Month', 'Paid Date', 'Base Salary', 'Bonus', 'Advance', 'Deductions', 'Paid', 'Remaining', 'Method', 'Status']],
      body: salaries.map((s) => [
        s.month_label,
        formatDisplayDate(s.payment_date, dateFormat),
        formatCurrency(s.base_salary || 0, currency),
        formatCurrency(s.bonus || 0, currency),
        formatCurrency(s.advance_amount || 0, currency),
        formatCurrency(s.deductions || 0, currency),
        formatCurrency(s.amount, currency),
        formatCurrency(s.remaining_salary || 0, currency),
        s.payment_method || '—',
        s.status,
      ]),
      foot: [[
        'Total', `${salaries.length} record(s)`,
        formatCurrency(sumBase, currency),
        formatCurrency(sumBonus, currency),
        formatCurrency(sumAdv, currency),
        formatCurrency(sumDed, currency),
        formatCurrency(totalPaid, currency),
        formatCurrency(sumRem, currency),
        '', '',
      ]],
      margin: getTableMargin(doc),
      styles: { fontSize: 8.2, cellPadding: 5.5, textColor: [15, 23, 42] },
      headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
      footStyles: { fillColor: [239, 246, 255], textColor: [11, 31, 58], fontStyle: 'bold' },
      showFoot: 'lastPage',
      ...PDF_TABLE_DEFAULTS,
      columnStyles: {
        2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' },
        5: { halign: 'right' }, 6: { halign: 'right', fontStyle: 'bold' }, 7: { halign: 'right' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Salary-History-${employee.employee_code}.pdf`, `Salary History — ${employee.full_name}`, mode);
}

// =========================================================================
// E. ANALYTICS & MANAGEMENT REPORTS
// =========================================================================

export type AnalyticsPdfKind =
  | 'overview'
  | 'customers'
  | 'products'
  | 'production'
  | 'pending'
  | 'expenses'
  | 'salaries'
  | 'suppliers'
  | 'methods';

const REPORT_META: Record<AnalyticsPdfKind, { title: string; fileSlug: string; landscape: boolean }> = {
  overview: { title: 'Overview & Profit & Loss Report', fileSlug: 'Overview-PnL', landscape: false },
  customers: { title: 'Customer Sales Report', fileSlug: 'Customer-Sales', landscape: true },
  products: { title: 'Product Sales Report', fileSlug: 'Product-Sales', landscape: false },
  production: { title: 'Machines & Jobs Report', fileSlug: 'Machines-Jobs', landscape: false },
  pending: { title: 'Pending Payments Report', fileSlug: 'Pending-Payments', landscape: true },
  expenses: { title: 'Expenses Report', fileSlug: 'Expenses', landscape: true },
  salaries: { title: 'Salaries Report', fileSlug: 'Salaries', landscape: true },
  suppliers: { title: 'Suppliers Report', fileSlug: 'Suppliers', landscape: true },
  methods: { title: 'Payment Methods Report', fileSlug: 'Payment-Methods', landscape: false },
};

function ensurePdfSpace(doc: jsPDF, currentY: number, minSpace = 90): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (currentY + minSpace > pageHeight - 52) {
    doc.addPage();
    return 48;
  }
  return currentY;
}

function drawReportSectionTitle(doc: jsPDF, title: string, y: number): number {
  const startY = ensurePdfSpace(doc, y, 76);
  const mx = getPdfMarginX(doc);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(11, 31, 58);
  doc.text(title, mx, startY);
  return startY + 10;
}

function drawNoDataBox(doc: jsPDF, y: number, detail = 'No records were found for the selected report period.'): number {
  const startY = ensurePdfSpace(doc, y, 80);
  const pageWidth = doc.internal.pageSize.getWidth();
  const mx = getPdfMarginX(doc);
  const boxW = pageWidth - mx * 2;
  const boxH = 56;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.75);
  doc.roundedRect(mx, startY, boxW, boxH, 6, 6, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(51, 65, 85);
  doc.text('No data available', pageWidth / 2, startY + 24, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(detail, pageWidth / 2, startY + 40, { align: 'center' });
  return startY + boxH + 16;
}

export function exportAnalyticsReportPDF(
  data: AnalyticsReportData,
  kind: AnalyticsPdfKind,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const meta = REPORT_META[kind];
  if (!meta) {
    throw new Error('Unknown report type selected.');
  }

  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const doc = createPdfDoc({ orientation: meta.landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const generatedDate = formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat);
  const fromDisplay = formatDisplayDate(data.period?.from, dateFormat);
  const toDisplay = formatDisplayDate(data.period?.to, dateFormat);
  const isCustomPeriod = data.period?.preset === 'custom';
  const headerBadge = isCustomPeriod ? 'Custom Range' : (data.period?.label || 'Report Period');
  const periodLabel = `${headerBadge}: ${fromDisplay} to ${toDisplay}`;

  const tableMargin = { top: 44, left: 38, right: 38, bottom: 48 };
  const footStyle = { fillColor: [239, 246, 255] as [number, number, number], textColor: [11, 31, 58] as [number, number, number], fontStyle: 'bold' as const };
  const bodyStyle = { fontSize: 8.5, cellPadding: 5.5, textColor: [15, 23, 42] as [number, number, number] };
  const navyHead = { fillColor: [11, 31, 58] as [number, number, number], textColor: [255, 255, 255] as [number, number, number], fontStyle: 'bold' as const };
  const blueHead = { fillColor: [29, 78, 216] as [number, number, number], textColor: [255, 255, 255] as [number, number, number], fontStyle: 'bold' as const };
  const safeNum = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  const summary = data.summary;
  const customerSales = data.customer_sales || [];
  const productSales = data.product_sales || [];
  const machineOrders = data.machine_orders || [];
  const jobStatusBreakdown = data.job_status_breakdown || [];
  const salaryBreakdown = data.salary_breakdown || [];
  const supplierPurchases = data.supplier_purchases || [];
  const paymentMethods = data.payment_methods || [];
  const pendingInvoices = data.pending_invoices || [];
  const expenseByCategory = data.expense_by_category || [];
  const expensesList = data.expenses_list || [];
  const purchasesList = data.purchases_list || [];
  const dailySales = data.daily_sales || [];

  drawBrandHeader(doc, meta.title, settings, headerBadge, generatedDate);

  // Subtle report metadata line beneath header
  const pageWidth = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  const metaLine = kind === 'pending'
    ? `Scope: All-Time Unpaid & Partially Paid Invoices (Selected View: ${periodLabel})   |   Currency: ${currency}   |   Generated: ${generatedDate}`
    : `Period: ${periodLabel}   |   Currency: ${currency}   |   Generated: ${generatedDate}`;
  const metaLines = doc.splitTextToSize(metaLine, pageWidth - 76) as string[];
  doc.text(metaLines, 38, 96);
  let cursorY = 96 + Math.max(1, metaLines.length) * 11 + 8;

  if (kind === 'overview') {
    const hasOverviewData =
      safeNum(summary.invoice_count) > 0 ||
      safeNum(summary.payment_count) > 0 ||
      safeNum(summary.total_sales) !== 0 ||
      safeNum(summary.total_payments) !== 0 ||
      safeNum(summary.total_expenses) !== 0 ||
      safeNum(summary.total_purchases) !== 0 ||
      safeNum(summary.total_salaries) !== 0 ||
      safeNum(summary.outstanding_receivables) !== 0 ||
      dailySales.length > 0 ||
      jobStatusBreakdown.length > 0;

    if (!hasOverviewData) {
      drawNoDataBox(doc, cursorY);
    } else {
      cursorY = drawReportSectionTitle(doc, 'Financial Overview & Profit & Loss Statement', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['Statement Line Item', 'Amount / Count']],
        body: [
          ['Total Invoiced Sales (Accrual Basis)', formatCurrency(safeNum(summary.total_sales), currency)],
          ['Issued Invoices Count', String(safeNum(summary.invoice_count))],
          ['Less: Supplier Purchases', `- ${formatCurrency(safeNum(summary.total_purchases), currency)}`],
          ['Less: Operating Expenses', `- ${formatCurrency(safeNum(summary.total_expenses), currency)}`],
          ['Net Profit (Accrual Basis)', formatCurrency(safeNum(summary.net_profit), currency)],
          ['Cash Received from Customers', formatCurrency(safeNum(summary.total_payments), currency)],
          ['Payment Receipts Count', String(safeNum(summary.payment_count))],
          ['Less: Supplier Payments in Period', `- ${formatCurrency(safeNum(summary.supplier_paid_in_period), currency)}`],
          ['Net Cash Flow (Cash Basis)', formatCurrency(safeNum(summary.net_cash_flow), currency)],
          ['Memo: Employee Salaries Paid in Period', formatCurrency(safeNum(summary.total_salaries), currency)],
          ['Outstanding Receivables (All-Time)', formatCurrency(safeNum(summary.outstanding_receivables), currency)],
        ],
        margin: tableMargin,
        styles: { fontSize: 9, cellPadding: 6.5, textColor: [15, 23, 42] },
        headStyles: blueHead,
        showFoot: 'lastPage',
        ...PDF_TABLE_DEFAULTS,
        columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
        didParseCell: (hookData) => {
          if (hookData.section === 'body' && (hookData.row.index === 4 || hookData.row.index === 8)) {
            hookData.cell.styles.fillColor = [239, 246, 255];
            hookData.cell.styles.textColor = [11, 31, 58];
            hookData.cell.styles.fontStyle = 'bold';
          }
        },
      });
      cursorY = getLastTableY(doc, 320) + 16;

      if (data.accounting_note) {
        cursorY = ensurePdfSpace(doc, cursorY, 44);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.8);
        doc.setTextColor(71, 85, 105);
        const noteLines = doc.splitTextToSize(`Accounting Basis: ${data.accounting_note}`, pageWidth - 76) as string[];
        doc.text(noteLines, 38, cursorY);
        cursorY += noteLines.length * 10 + 14;
      }

      if (dailySales.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Sales Trend in Selected Period', cursorY);
        const trendTotal = dailySales.reduce((sum, d) => sum + safeNum(d.sales), 0);
        const isTruncatedTrend =
          dailySales.length >= 62 && Math.abs(trendTotal - safeNum(summary.total_sales)) > 0.01;
        autoTable(doc, {
          startY: cursorY,
          head: [['Date', 'Invoiced Sales']],
          body: dailySales.map((d) => [formatDisplayDate(d.label, dateFormat), formatCurrency(safeNum(d.sales), currency)]),
          foot: [[isTruncatedTrend ? 'Shown Days Total (first 62 days)' : 'Total', formatCurrency(trendTotal, currency)]],
          margin: tableMargin,
          styles: bodyStyle,
          headStyles: navyHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: { 1: { halign: 'right' } },
        });
        cursorY = getLastTableY(doc, 360) + 20;
      }

      if (jobStatusBreakdown.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Job Order Status Summary', cursorY);
        const statusCount = jobStatusBreakdown.reduce((sum, s) => sum + safeNum(s.count), 0);
        const statusValue = jobStatusBreakdown.reduce((sum, s) => sum + safeNum(s.value), 0);
        autoTable(doc, {
          startY: cursorY,
          head: [['Status', 'Order Count', 'Order Value']],
          body: jobStatusBreakdown.map((s) => [s.status, String(safeNum(s.count)), formatCurrency(safeNum(s.value), currency)]),
          foot: [['Total', String(statusCount), formatCurrency(statusValue, currency)]],
          margin: tableMargin,
          styles: bodyStyle,
          headStyles: navyHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right', fontStyle: 'bold' } },
        });
      }
    }
  } else if (kind === 'customers') {
    if (customerSales.length === 0) {
      drawNoDataBox(doc, cursorY, 'No customer invoices were found for the selected period.');
    } else {
      const totalInvoices = customerSales.reduce((s, r) => s + safeNum(r.invoice_count), 0);
      const totalSales = customerSales.reduce((s, r) => s + safeNum(r.sales), 0);
      const totalPaid = customerSales.reduce((s, r) => s + safeNum(r.paid), 0);
      const totalUnpaid = customerSales.reduce((s, r) => s + safeNum(r.unpaid), 0);

      cursorY = drawReportSectionTitle(doc, 'Customer-wise Sales Breakdown', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['Code', 'Customer Name', 'Company', 'Invoices', 'Total Sales', 'Paid', 'Unpaid']],
        body: customerSales.map((r) => [
          r.customer_code,
          r.name,
          r.company_name || '-',
          String(safeNum(r.invoice_count)),
          formatCurrency(safeNum(r.sales), currency),
          formatCurrency(safeNum(r.paid), currency),
          formatCurrency(safeNum(r.unpaid), currency),
        ]),
        foot: [[
          '', 'Total', `${customerSales.length} customer(s)`, String(totalInvoices),
          formatCurrency(totalSales, currency), formatCurrency(totalPaid, currency), formatCurrency(totalUnpaid, currency),
        ]],
        margin: tableMargin,
        styles: bodyStyle,
        headStyles: navyHead,
        footStyles: footStyle,
        showFoot: 'lastPage',
        ...PDF_TABLE_DEFAULTS,
        columnStyles: {
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  } else if (kind === 'products') {
    if (productSales.length === 0) {
      drawNoDataBox(doc, cursorY, 'No product sales were found for the selected period.');
    } else {
      const totalQty = productSales.reduce((s, p) => s + safeNum(p.total_qty), 0);
      const totalRevenue = productSales.reduce((s, p) => s + safeNum(p.revenue), 0);

      cursorY = drawReportSectionTitle(doc, 'Product-wise Sales Breakdown', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['#', 'Product / Print Item', 'Invoices', 'Total Quantity', 'Revenue']],
        body: productSales.map((p, idx) => [
          String(idx + 1),
          p.product_name,
          String(safeNum(p.invoice_count)),
          safeNum(p.total_qty).toLocaleString(),
          formatCurrency(safeNum(p.revenue), currency),
        ]),
        foot: [[
          '', 'Total', `${productSales.length} product(s)`,
          totalQty.toLocaleString(), formatCurrency(totalRevenue, currency),
        ]],
        margin: tableMargin,
        styles: bodyStyle,
        headStyles: navyHead,
        footStyles: footStyle,
        showFoot: 'lastPage',
        ...PDF_TABLE_DEFAULTS,
        columnStyles: {
          0: { halign: 'center', cellWidth: 32 },
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  } else if (kind === 'production') {
    if (machineOrders.length === 0 && jobStatusBreakdown.length === 0) {
      drawNoDataBox(doc, cursorY, 'No job orders or machine activity were found for the selected period.');
    } else {
      cursorY = drawReportSectionTitle(doc, 'Machine-wise Job Orders', cursorY);
      if (machineOrders.length === 0) {
        cursorY = drawNoDataBox(doc, cursorY, 'No machine assignments found for this period.');
      } else {
        const totalOrders = machineOrders.reduce((s, m) => s + safeNum(m.order_count), 0);
        const totalActive = machineOrders.reduce((s, m) => s + safeNum(m.active_count), 0);
        const totalQty = machineOrders.reduce((s, m) => s + safeNum(m.total_qty), 0);
        autoTable(doc, {
          startY: cursorY,
          head: [['Machine', 'Total Orders', 'Active Jobs', 'Total Quantity']],
          body: machineOrders.map((m) => [
            m.machine_name,
            String(safeNum(m.order_count)),
            String(safeNum(m.active_count)),
            safeNum(m.total_qty).toLocaleString(),
          ]),
          foot: [['Total', String(totalOrders), String(totalActive), totalQty.toLocaleString()]],
          margin: tableMargin,
          styles: { fontSize: 9, cellPadding: 6, textColor: [15, 23, 42] },
          headStyles: navyHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
        });
        cursorY = getLastTableY(doc, 260) + 22;
      }

      cursorY = drawReportSectionTitle(doc, 'Job Order Status Summary', cursorY);
      if (jobStatusBreakdown.length === 0) {
        drawNoDataBox(doc, cursorY, 'No job order status records found for this period.');
      } else {
        const totalStatusCount = jobStatusBreakdown.reduce((s, st) => s + safeNum(st.count), 0);
        const totalStatusValue = jobStatusBreakdown.reduce((s, st) => s + safeNum(st.value), 0);
        autoTable(doc, {
          startY: cursorY,
          head: [['Job Order Status', 'Order Count', 'Order Value']],
          body: jobStatusBreakdown.map((st) => [
            st.status,
            String(safeNum(st.count)),
            formatCurrency(safeNum(st.value), currency),
          ]),
          foot: [['Total', String(totalStatusCount), formatCurrency(totalStatusValue, currency)]],
          margin: tableMargin,
          styles: { fontSize: 9, cellPadding: 6, textColor: [15, 23, 42] },
          headStyles: blueHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right', fontStyle: 'bold' } },
        });
      }
    }
  } else if (kind === 'pending') {
    if (pendingInvoices.length === 0) {
      drawNoDataBox(doc, cursorY, 'All invoices are fully settled. No pending payments found.');
    } else {
      const totalAmount = pendingInvoices.reduce((s, i) => s + safeNum(i.total_amount), 0);
      const totalPaid = pendingInvoices.reduce((s, i) => s + safeNum(i.paid_amount), 0);
      const totalBalance = pendingInvoices.reduce((s, i) => s + safeNum(i.balance), 0);
      const uniqueCustomers = new Set(pendingInvoices.map((i) => i.customer_id || i.customer_code)).size;
      const partialCount = pendingInvoices.filter((i) => i.status === 'Partially Paid').length;

      cursorY = drawReportSectionTitle(doc, 'Pending Payments Summary', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['Total Pending Amount', 'Pending Invoices', 'Customers Owing', 'Partially Paid Invoices']],
        body: [[
          formatCurrency(totalBalance, currency),
          String(pendingInvoices.length),
          String(uniqueCustomers),
          String(partialCount),
        ]],
        margin: tableMargin,
        styles: { fontSize: 9, cellPadding: 6, textColor: [15, 23, 42], halign: 'center', fontStyle: 'bold' },
        headStyles: navyHead,
        ...PDF_TABLE_DEFAULTS,
      });
      cursorY = getLastTableY(doc, cursorY + 40) + 18;

      cursorY = drawReportSectionTitle(doc, 'Outstanding Invoices (Unpaid & Partially Paid)', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['Invoice #', 'Invoice Date', 'Customer', 'Phone', 'Total', 'Paid', 'Pending', 'Status', 'Due Date']],
        body: pendingInvoices.map((inv) => [
          inv.invoice_number,
          formatDisplayDate(inv.invoice_date, dateFormat),
          `${inv.customer_name} (${inv.customer_code})`,
          inv.customer_mobile || '-',
          formatCurrency(safeNum(inv.total_amount), currency),
          formatCurrency(safeNum(inv.paid_amount), currency),
          formatCurrency(safeNum(inv.balance), currency),
          inv.is_overdue ? `${inv.status} (Overdue)` : inv.status,
          inv.due_date ? formatDisplayDate(inv.due_date, dateFormat) : '-',
        ]),
        foot: [[
          'Total', `${pendingInvoices.length} inv.`, `${uniqueCustomers} cust.`, '',
          formatCurrency(totalAmount, currency), formatCurrency(totalPaid, currency),
          formatCurrency(totalBalance, currency), '', '',
        ]],
        margin: tableMargin,
        styles: { fontSize: 7.7, cellPadding: 4.5, textColor: [15, 23, 42] },
        headStyles: blueHead,
        footStyles: footStyle,
        showFoot: 'lastPage',
        ...PDF_TABLE_DEFAULTS,
        columnStyles: {
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  } else if (kind === 'expenses') {
    if (expenseByCategory.length === 0 && expensesList.length === 0) {
      drawNoDataBox(doc, cursorY, 'No operating expenses were recorded for the selected period.');
    } else {
      if (expenseByCategory.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Expenses by Category', cursorY);
        const catVouchers = expenseByCategory.reduce((s, c) => s + safeNum(c.count), 0);
        const catTotal = expenseByCategory.reduce((s, c) => s + safeNum(c.total), 0);
        autoTable(doc, {
          startY: cursorY,
          head: [['Category', 'Vouchers', 'Total Amount']],
          body: expenseByCategory.map((e) => [
            e.category, String(safeNum(e.count)), formatCurrency(safeNum(e.total), currency),
          ]),
          foot: [['Total', String(catVouchers), formatCurrency(catTotal, currency)]],
          margin: tableMargin,
          styles: bodyStyle,
          headStyles: blueHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right', fontStyle: 'bold' } },
        });
        cursorY = getLastTableY(doc, 220) + 22;
      }

      cursorY = drawReportSectionTitle(doc, 'Detailed Operating Expenses', cursorY);
      if (expensesList.length === 0) {
        drawNoDataBox(doc, cursorY, 'No expense vouchers found for this period.');
      } else {
        const expTotal = expensesList.reduce((s, e) => s + safeNum(e.amount), 0);
        autoTable(doc, {
          startY: cursorY,
          head: [['Voucher #', 'Date', 'Category', 'Title', 'Vendor', 'Method', 'Amount']],
          body: expensesList.map((e) => [
            e.expense_number,
            formatDisplayDate(e.expense_date, dateFormat),
            e.category,
            e.title,
            e.vendor || '-',
            e.payment_method,
            formatCurrency(safeNum(e.amount), currency),
          ]),
          foot: [['', '', '', '', '', 'Total', formatCurrency(expTotal, currency)]],
          margin: tableMargin,
          styles: { fontSize: 8.2, cellPadding: 5, textColor: [15, 23, 42] },
          headStyles: navyHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: { 6: { halign: 'right', fontStyle: 'bold' } },
        });
      }
    }
  } else if (kind === 'salaries') {
    if (salaryBreakdown.length === 0) {
      drawNoDataBox(doc, cursorY, 'No salary disbursements were recorded for the selected period.');
    } else {
      const sumBase = salaryBreakdown.reduce((s, r) => s + safeNum(r.base_salary), 0);
      const sumBonus = salaryBreakdown.reduce((s, r) => s + safeNum(r.bonus), 0);
      const sumAdv = salaryBreakdown.reduce((s, r) => s + safeNum(r.advance_amount), 0);
      const sumDed = salaryBreakdown.reduce((s, r) => s + safeNum(r.deductions), 0);
      const sumPaid = salaryBreakdown.reduce((s, r) => s + safeNum(r.paid_amount), 0);
      const sumRem = salaryBreakdown.reduce((s, r) => s + safeNum(r.remaining_salary), 0);

      cursorY = drawReportSectionTitle(doc, 'Employee Salary Disbursement Report', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['Code', 'Employee', 'Designation', 'Month', 'Pay Date', 'Base', 'Bonus', 'Advance', 'Deductions', 'Paid', 'Remaining', 'Status']],
        body: salaryBreakdown.map((s) => [
          s.employee_code,
          s.full_name,
          s.designation,
          s.month_label,
          formatDisplayDate(s.payment_date, dateFormat),
          formatCurrency(safeNum(s.base_salary), currency),
          formatCurrency(safeNum(s.bonus), currency),
          formatCurrency(safeNum(s.advance_amount), currency),
          formatCurrency(safeNum(s.deductions), currency),
          formatCurrency(safeNum(s.paid_amount), currency),
          formatCurrency(safeNum(s.remaining_salary), currency),
          s.status,
        ]),
        foot: [[
          '', 'Total', `${salaryBreakdown.length} record(s)`, '', '',
          formatCurrency(sumBase, currency), formatCurrency(sumBonus, currency),
          formatCurrency(sumAdv, currency), formatCurrency(sumDed, currency),
          formatCurrency(sumPaid, currency), formatCurrency(sumRem, currency), '',
        ]],
        margin: tableMargin,
        styles: { fontSize: 7.0, cellPadding: 4, textColor: [15, 23, 42], overflow: 'linebreak' },
        headStyles: navyHead,
        footStyles: footStyle,
        showFoot: 'lastPage',
        ...PDF_TABLE_DEFAULTS,
        columnStyles: {
          5: { halign: 'right' },
          6: { halign: 'right' },
          7: { halign: 'right' },
          8: { halign: 'right' },
          9: { halign: 'right', fontStyle: 'bold' },
          10: { halign: 'right' },
        },
      });
    }
  } else if (kind === 'suppliers') {
    if (supplierPurchases.length === 0 && purchasesList.length === 0) {
      drawNoDataBox(doc, cursorY, 'No supplier purchases were recorded for the selected period.');
    } else {
      if (supplierPurchases.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Supplier Purchases Summary', cursorY);
        const sumCount = supplierPurchases.reduce((s, r) => s + safeNum(r.purchase_count), 0);
        const sumPurch = supplierPurchases.reduce((s, r) => s + safeNum(r.total_purchased), 0);
        const sumPaid = supplierPurchases.reduce((s, r) => s + safeNum(r.total_paid), 0);
        const sumPend = supplierPurchases.reduce((s, r) => s + safeNum(r.pending), 0);

        autoTable(doc, {
          startY: cursorY,
          head: [['Code', 'Supplier', 'Orders', 'Total Purchased', 'Paid', 'Pending Payable']],
          body: supplierPurchases.map((s) => [
            s.supplier_code,
            s.company_name || s.name,
            String(safeNum(s.purchase_count)),
            formatCurrency(safeNum(s.total_purchased), currency),
            formatCurrency(safeNum(s.total_paid), currency),
            formatCurrency(safeNum(s.pending), currency),
          ]),
          foot: [[
            '', 'Total', String(sumCount),
            formatCurrency(sumPurch, currency), formatCurrency(sumPaid, currency), formatCurrency(sumPend, currency),
          ]],
          margin: tableMargin,
          styles: bodyStyle,
          headStyles: blueHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: {
            2: { halign: 'right' },
            3: { halign: 'right' },
            4: { halign: 'right' },
            5: { halign: 'right', fontStyle: 'bold' },
          },
        });
        cursorY = getLastTableY(doc, 220) + 22;
      }

      cursorY = drawReportSectionTitle(doc, 'Purchase Order Log', cursorY);
      if (purchasesList.length === 0) {
        drawNoDataBox(doc, cursorY, 'No purchase orders found for this period.');
      } else {
        const hasCancelled = purchasesList.some((p) => p.status === 'Cancelled');
        const activePurchases = purchasesList.filter((p) => p.status !== 'Cancelled');
        const sumQty = activePurchases.reduce((s, p) => s + safeNum(p.quantity), 0);
        const sumTotal = activePurchases.reduce((s, p) => s + safeNum(p.total_amount), 0);
        const sumPaid = activePurchases.reduce((s, p) => s + safeNum(p.paid_amount), 0);
        const sumRem = activePurchases.reduce((s, p) => s + safeNum(p.remaining_amount), 0);

        autoTable(doc, {
          startY: cursorY,
          head: [['PO #', 'Date', 'Supplier', 'Item', 'Qty', 'Total', 'Paid', 'Remaining', 'Status']],
          body: purchasesList.map((p) => [
            p.purchase_number,
            formatDisplayDate(p.purchase_date, dateFormat),
            p.company_name || p.supplier_name,
            p.item_description,
            safeNum(p.quantity).toLocaleString(),
            formatCurrency(safeNum(p.total_amount), currency),
            formatCurrency(safeNum(p.paid_amount), currency),
            formatCurrency(safeNum(p.remaining_amount), currency),
            p.status,
          ]),
          foot: [[
            '', '', '', hasCancelled ? 'Active Total (excl. Cancelled)' : 'Total', sumQty.toLocaleString(),
            formatCurrency(sumTotal, currency), formatCurrency(sumPaid, currency),
            formatCurrency(sumRem, currency), '',
          ]],
          margin: tableMargin,
          styles: { fontSize: 7.9, cellPadding: 4.8, textColor: [15, 23, 42] },
          headStyles: navyHead,
          footStyles: footStyle,
          showFoot: 'lastPage',
          ...PDF_TABLE_DEFAULTS,
          columnStyles: {
            4: { halign: 'right' },
            5: { halign: 'right' },
            6: { halign: 'right' },
            7: { halign: 'right', fontStyle: 'bold' },
          },
        });
      }
    }
  } else if (kind === 'methods') {
    if (paymentMethods.length === 0) {
      drawNoDataBox(doc, cursorY, 'No customer payments were recorded for the selected period.');
    } else {
      const sumCount = paymentMethods.reduce((s, m) => s + safeNum(m.count), 0);
      const sumTotal = paymentMethods.reduce((s, m) => s + safeNum(m.total), 0);

      cursorY = drawReportSectionTitle(doc, 'Collections by Payment Method', cursorY);
      autoTable(doc, {
        startY: cursorY,
        head: [['Payment Method', 'Receipt Count', 'Share %', 'Total Collected']],
        body: paymentMethods.map((m) => [
          m.method,
          String(safeNum(m.count)),
          sumTotal > 0 ? `${((safeNum(m.total) / sumTotal) * 100).toFixed(1)}%` : '0.0%',
          formatCurrency(safeNum(m.total), currency),
        ]),
        foot: [['Total', String(sumCount), sumTotal > 0 ? '100.0%' : '0.0%', formatCurrency(sumTotal, currency)]],
        margin: tableMargin,
        styles: { fontSize: 9.2, cellPadding: 6.5, textColor: [15, 23, 42] },
        headStyles: navyHead,
        footStyles: footStyle,
        showFoot: 'lastPage',
        ...PDF_TABLE_DEFAULTS,
        columnStyles: {
          1: { halign: 'right' },
          2: { halign: 'right' },
          3: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  }

  drawFooter(doc, settings);
  const filename = `US-Printings-${meta.fileSlug}-${data.period.from}-to-${data.period.to}.pdf`;
  return finishPdf(doc, filename, `${meta.title} (${headerBadge})`, mode);
}

export function exportAnalyticsExcel(data: AnalyticsReportData, currency = 'PKR'): void {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Metric: 'Period', Value: `${data.period.label} (${data.period.from} to ${data.period.to})` },
      { Metric: `Total Sales (${currency})`, Value: data.summary.total_sales },
      { Metric: `Total Payments Received (${currency})`, Value: data.summary.total_payments },
      { Metric: `Outstanding Receivables (${currency})`, Value: data.summary.outstanding_receivables },
      { Metric: `Operating Expenses (${currency})`, Value: data.summary.total_expenses },
      { Metric: `Supplier Purchases (${currency})`, Value: data.summary.total_purchases },
      { Metric: `Salaries Paid (${currency})`, Value: data.summary.total_salaries },
      { Metric: `Net Profit (${currency})`, Value: data.summary.net_profit },
      { Metric: `Net Cash Flow (${currency})`, Value: data.summary.net_cash_flow },
      { Metric: 'Accounting Note', Value: data.accounting_note },
    ]),
    'Summary'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.customer_sales), 'Customer Sales');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.product_sales), 'Product Sales');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.machine_orders), 'Machine Orders');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.job_status_breakdown), 'Job Status');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.salary_breakdown), 'Salaries');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.supplier_purchases), 'Supplier Purchases');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.payment_methods), 'Payment Methods');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.pending_invoices), 'Pending Invoices');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.expenses_list), 'Expenses');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.purchases_list), 'Purchases');
  XLSX.writeFile(wb, `US-Printings-Analytics-${data.period.preset}.xlsx`);
}

export function exportPendingPaymentsExcel(
  rows: AnalyticsReportData['pending_invoices'],
  currency = 'PKR',
  dateFormat = 'DD MMM YYYY'
): void {
  const safeNum = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const totalInvoiced = rows.reduce((s, r) => s + safeNum(r.total_amount), 0);
  const totalPaid = rows.reduce((s, r) => s + safeNum(r.paid_amount), 0);
  const totalPending = rows.reduce((s, r) => s + safeNum(r.balance), 0);
  const uniqueCustomers = new Set(rows.map((r) => r.customer_id || r.customer_code)).size;
  const partialCount = rows.filter((r) => r.status === 'Partially Paid').length;
  const overdueCount = rows.filter((r) => r.is_overdue).length;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Metric: `Total Pending Amount (${currency})`, Value: Math.round(totalPending * 100) / 100 },
      { Metric: 'Total Pending Invoices', Value: rows.length },
      { Metric: 'Total Customers with Pending Payments', Value: uniqueCustomers },
      { Metric: 'Total Partially Paid Invoices', Value: partialCount },
      { Metric: 'Total Overdue Invoices', Value: overdueCount },
      { Metric: `Total Invoice Amount (${currency})`, Value: Math.round(totalInvoiced * 100) / 100 },
      { Metric: `Total Paid Amount (${currency})`, Value: Math.round(totalPaid * 100) / 100 },
    ]),
    'Summary'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      rows.map((inv) => ({
        'Invoice Number': inv.invoice_number,
        'Invoice Date': formatDisplayDate(inv.invoice_date, dateFormat),
        'Customer Code': inv.customer_code,
        'Customer Name': inv.customer_name,
        'Customer Phone': inv.customer_mobile || '',
        [`Invoice Total (${currency})`]: safeNum(inv.total_amount),
        [`Paid Amount (${currency})`]: safeNum(inv.paid_amount),
        [`Pending Amount (${currency})`]: safeNum(inv.balance),
        'Payment Status': inv.is_overdue ? `${inv.status} (Overdue)` : inv.status,
        'Due Date': inv.due_date ? formatDisplayDate(inv.due_date, dateFormat) : '',
        'Days Overdue': inv.is_overdue ? inv.days_overdue || 0 : 0,
      }))
    ),
    'Pending Payments'
  );
  XLSX.writeFile(wb, `US-Printings-Pending-Payments-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function exportBusinessSummaryPDF(dashboard: DashboardData, settings: Partial<CompanySettings>): void {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';

  drawBrandHeader(doc, 'Executive Financial Summary', settings);

  autoTable(doc, {
    startY: 100,
    head: [['Financial Metric', 'Amount / Value']],
    body: [
      ['Total Sales (Invoiced)', formatCurrency(dashboard.kpis.total_sales, currency)],
      ['Payments Received', formatCurrency(dashboard.kpis.payments_received, currency)],
      ['Pending Receivables', formatCurrency(dashboard.kpis.pending_receivables, currency)],
      ['Total Expenses', formatCurrency(dashboard.kpis.total_expenses, currency)],
      ['Current Month Profit', formatCurrency(dashboard.kpis.monthly_profit, currency)],
      ['Active Job Orders', String(dashboard.kpis.active_job_orders)],
      ['Active Customers', String(dashboard.kpis.total_customers)],
    ],
    margin: getTableMargin(doc),
    styles: { fontSize: 9, cellPadding: 6, textColor: [15, 23, 42] },
    headStyles: { fillColor: [29, 78, 216], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
  });

  autoTable(doc, {
    startY: getLastTableY(doc, 280) + 24,
    head: [['Month', 'Sales', 'Payments', 'Expenses', 'Net Profit']],
    body: dashboard.monthly_overview.map((m) => [
      m.month,
      formatCurrency(m.sales, currency),
      formatCurrency(m.payments, currency),
      formatCurrency(m.expenses, currency),
      formatCurrency(m.profit, currency),
    ]),
    margin: getTableMargin(doc),
    styles: { fontSize: 8.8, cellPadding: 6, textColor: [15, 23, 42] },
    headStyles: { fillColor: [11, 31, 58], textColor: [255, 255, 255], fontStyle: 'bold' },
    ...PDF_TABLE_DEFAULTS,
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right', fontStyle: 'bold' } },
  });

  drawFooter(doc, settings);
  finishPdf(doc, `US-Printings-Financial-Summary-${new Date().toISOString().slice(0, 10)}.pdf`, 'Executive Financial Summary', 'download');
}
