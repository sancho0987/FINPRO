import { api } from '../api.js';
import { html, raw, $ } from '../utils.js';
import { icon } from '../icons.js';
import { modalHead, openModal, toast } from '../ui.js';

export function openReportExport(params, period, { title = 'Exportar período', csvParams, rangeNote } = {}) {
  const dialog = openModal(html`${modalHead(title)}<p class="msg">${period}</p>
    ${rangeNote ? html`<p class="msg">${rangeNote}</p>` : ''}
    <div class="report-export-options">
      <button class="btn btn-primary" type="button" data-format="xlsx">${raw(icon('download'))}Descargar Excel</button>
      <button class="btn btn-ghost" type="button" data-format="pdf">${raw(icon('download'))}Descargar PDF</button>
      <button class="btn btn-ghost" type="button" data-format="csv">${raw(icon('download'))}Descargar CSV</button>
    </div><p class="msg" role="status" data-download-status></p>`, { label: title });
  const buttons = [...dialog.el.querySelectorAll('[data-format]')];
  const status = $('[data-download-status]', dialog.el);
  for (const button of buttons) button.addEventListener('click', async () => {
    buttons.forEach((option) => { option.disabled = true; });
    status.textContent = 'Preparando el archivo…';
    try {
      const format = button.dataset.format;
      const { filename, blob } = await (format === 'csv' && csvParams
        ? api.download('/api/transactions/export.csv', csvParams)
        : api.download('/api/reports/export', { ...params, format }));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      if (dialog.el.isConnected) dialog.close();
    } catch (error) {
      status.textContent = '';
      toast(error.message || 'No se pudo descargar el informe.', 'error');
      if (dialog.el.isConnected) {
        buttons.forEach((option) => { option.disabled = false; });
        button.focus();
      }
    }
  });
}
