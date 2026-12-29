import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, FileText, Printer, X } from 'lucide-react';

interface PdfPreviewModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  blobUrl: string | null;
  filename: string;
}

export function PdfPreviewModal({
  open,
  onClose,
  title,
  subtitle,
  blobUrl,
  filename,
}: PdfPreviewModalProps) {
  const printFrameRef = useRef<HTMLIFrameElement | null>(null);
  const [printNotice, setPrintNotice] = useState('');

  useEffect(() => {
    setPrintNotice('');
  }, [blobUrl, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  function handleDownload() {
    if (!blobUrl) return;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function handlePrint() {
    if (!blobUrl) return;
    setPrintNotice('');
    const frameWindow = printFrameRef.current?.contentWindow;
    if (!frameWindow) {
      setPrintNotice('Print dialog is not ready yet. Please try again or use the Print icon inside the preview toolbar.');
      return;
    }
    try {
      frameWindow.focus();
      frameWindow.print();
    } catch {
      setPrintNotice('Your browser blocked direct printing of this embedded PDF. Use the Print button inside the PDF toolbar below.');
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-2 sm:p-5 bg-[#061224]/70 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="erp-modal-panel w-full max-w-5xl h-[92vh] sm:h-[90vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-[#0B1F3A] text-white shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4 text-blue-200" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-[14.5px] sm:text-[15px] font-semibold truncate">{title}</h2>
              <p className="text-[11.5px] sm:text-[12px] text-slate-300 truncate font-mono">
                {subtitle || filename}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close PDF preview"
              className="sm:hidden p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/15 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={handlePrint}
              disabled={!blobUrl}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-50 text-white text-[12.5px] font-medium cursor-pointer transition-colors whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={!blobUrl}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#2563EB] disabled:opacity-50 text-white text-[12.5px] font-semibold cursor-pointer transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download PDF
            </button>
            {blobUrl && (
              <a
                href={blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[12.5px] transition-colors"
                title="Open PDF in new tab"
                aria-label="Open PDF in new tab"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close PDF preview"
              className="hidden sm:inline-flex p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/15 cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {printNotice && (
          <div role="status" className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-amber-900 text-[12.5px] shrink-0">
            {printNotice}
          </div>
        )}

        <div className="flex-1 bg-slate-100 relative min-h-0 flex items-center justify-center">
          {blobUrl ? (
            <>
              <iframe
                ref={printFrameRef}
                src={blobUrl}
                title={`${title} print frame`}
                aria-hidden="true"
                className="hidden"
              />
              <object
                data={`${blobUrl}#toolbar=1&navpanes=0`}
                type="application/pdf"
                aria-label={title}
                className="w-full h-full bg-slate-100"
              >
                <div className="w-full h-full flex flex-col items-center justify-center p-6 sm:p-8 text-center">
                  <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-3.5">
                    <div className="w-11 h-11 rounded-xl bg-blue-50 text-[#1D4ED8] flex items-center justify-center mx-auto">
                      <FileText className="w-5 h-5" />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[15px] font-semibold text-slate-900">
                        PDF Ready to View
                      </div>
                      <div className="text-[12px] font-mono text-slate-500 break-all">{filename}</div>
                    </div>
                    <p className="text-[13px] text-slate-600 leading-relaxed">
                      Your browser declined inline PDF embedding inside this dialog. Use the buttons below to save or open your formatted US Printings document.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 pt-1.5">
                      <button
                        type="button"
                        onClick={handleDownload}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold cursor-pointer transition-colors"
                      >
                        <Download className="w-4 h-4" />
                        Download PDF
                      </button>
                      <a
                        href={blobUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[13px] font-medium transition-colors"
                      >
                        <ExternalLink className="w-4 h-4" />
                        Open in New Tab
                      </a>
                    </div>
                  </div>
                </div>
              </object>
            </>
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[13.5px] text-slate-600">
              Generating PDF preview...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
