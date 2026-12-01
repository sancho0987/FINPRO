import { useState } from 'react';
import { api } from '../api';
import { Dialog } from './Dialog';
import { Icon } from './Icon';

type Params = Parameters<typeof api.url>[1];
const formats = [['xlsx', 'Excel'], ['pdf', 'PDF'], ['csv', 'CSV']] as const;

export function ReportExport({ title, label, params, csvParams, rangeNote, onClose }: {
  title: string; label: string; params: Params; csvParams?: Params; rangeNote?: string; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const download = async (format: typeof formats[number][0]) => {
    setError('');
    setBusy(true);
    try {
      if (format === 'csv' && csvParams) await api.download('/api/transactions/export.csv', csvParams);
      else await api.download('/api/reports/export', { ...params, format });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo descargar el informe.');
      setBusy(false);
    }
  };
  return <Dialog title={title} onClose={onClose} busy={busy}>
    <p className="msg">{label}</p>{rangeNote && <p className="msg">{rangeNote}</p>}
    <div className="report-export-options">{formats.map(([id, name]) => <button key={id} type="button" className={id === 'xlsx' ? 'btn btn-primary' : 'btn btn-ghost'} disabled={busy} onClick={() => void download(id)}><Icon name="download" />Descargar {name}</button>)}</div>
    {busy && <p role="status">Preparando el archivo…</p>}{error && <p className="form-error" role="alert">{error}</p>}
  </Dialog>;
}
