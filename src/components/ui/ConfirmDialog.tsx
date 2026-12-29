import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Dialog } from './Dialog';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary' | 'warning';
  loading?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  loading = false,
}: ConfirmDialogProps) {
  const Icon =
    tone === 'danger' ? AlertTriangle : tone === 'warning' ? Info : CheckCircle2;
  const iconBox =
    tone === 'danger'
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : tone === 'warning'
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-blue-50 text-[#1D4ED8] border-blue-200';
  const confirmBtn =
    tone === 'danger'
      ? 'bg-rose-700 hover:bg-rose-800 disabled:bg-rose-400 text-white'
      : tone === 'warning'
      ? 'bg-amber-600 hover:bg-amber-700 disabled:bg-amber-400 text-white'
      : 'bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white';

  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} maxWidthClass="max-w-md">
      <div className="space-y-5">
        <div className="flex items-start gap-3">
          <div className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${iconBox}`}>
            <Icon className="w-5 h-5" />
          </div>
          <p className="text-[13.5px] text-slate-700 leading-relaxed pt-1">{message}</p>
        </div>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className={`px-4 py-2 text-[13px] font-semibold rounded-lg cursor-pointer ${confirmBtn}`}
          >
            {loading ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
