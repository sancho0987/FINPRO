import { api } from '../api.js';
import { html, raw, setHtml, $, money, todayStr, fmtDate, periodLabel, cap, monthName } from '../utils.js';
import { icon } from '../icons.js';
import { app } from '../store.js';
import { draw, axes, tooltip } from '../charts.js';
import { budgetStatus } from '../components/tx.js';
import { modalHead, openModal, toast } from '../ui.js';

let months = 6;

function openExport(params, label) {
  const dialog = openModal(html`${modalHead('Exportar período')}<p class="msg">${label}</p>
    <div class="report-export-options">
      <button class="btn btn-primary" type="button" data-format="xlsx">${raw(icon('download'))}Descargar Excel</button>
      <button class="btn btn-ghost" type="button" data-format="pdf">${raw(icon('download'))}Descargar PDF</button>
      <button class="btn btn-ghost" type="button" data-format="csv">${raw(icon('download'))}Descargar CSV</button>
    </div><p class="msg" role="status" data-download-status></p>`, { label: 'Exportar período' });
  const buttons = [...dialog.el.querySelectorAll('[data-format]')];
  const status = $('[data-download-status]', dialog.el);
  for (const button of buttons) button.addEventListener('click', async () => {
    buttons.forEach((option) => { option.disabled = true; });
    status.textContent = 'Preparando el archivo…';
    try {
      const { filename, blob } = await api.download('/api/reports/export', { ...params, format: button.dataset.format });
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

export async function render({ root, isCurrent, signal }) {
  const cfg = app.settings;
  const { year, month } = app.period;
  const householdId = app.householdId;
  const historyMonths = months;
  const [s, m] = await Promise.all([
    api.get('/api/reports/summary', { year, month, today: todayStr() }, { signal }),
    api.get('/api/reports/monthly', { year, month, months: historyMonths }, { signal }),
  ]);
  if (!isCurrent() || historyMonths !== months) return;
  const label = periodLabel(year, month, cfg.cutoffDay);
  const ranked = s.byCategory.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent).slice(0, 6);
  const max = ranked[0]?.spent || 1;
  const rows = s.byCategory.filter((c) => c.name.toLowerCase() !== 'ingresos' || c.spent > 0);
  const labels = m.months.map((x) => cfg.cutoffDay === 1 ? cap(monthName(x.month)).slice(0, 3) : fmtDate(x.from, { day: 'numeric', month: 'short' }));

  setHtml(root, html`
    <div class="page-head"><div><h1>Reportes</h1><p>Análisis de ${label}</p></div>
      <div class="actions"><button class="btn btn-ghost" id="report-export" type="button" aria-haspopup="dialog">${raw(icon('download'))}Exportar período</button></div></div>
    <div class="kpis">
      <dl class="kpi"><dt>Presupuesto mensual</dt><dd>${s.monthlyBudget > 0 ? money(s.monthlyBudget) : money(s.categoryBudgetTotal)}</dd></dl>
      <dl class="kpi"><dt>Gastado</dt><dd style="color:var(--danger)">${money(s.spent)}</dd></dl>
      <dl class="kpi"><dt>Ingresos</dt><dd style="color:var(--brand)">${money(s.income)}</dd></dl>
      <dl class="kpi"><dt>Balance</dt><dd style="color:${s.balance >= 0 ? 'var(--brand)' : 'var(--danger)'}">${money(s.balance, { sign: true })}</dd></dl>
      <dl class="kpi"><dt>Gastos hormiga</dt><dd>${money(s.antTotal)}</dd></dl>
    </div>
    <div class="grid-2 wide-left">
      <section class="panel"><div class="panel-head"><h2>Evolución mensual</h2>
        <label class="sr-only" for="months">Meses a mostrar</label><select class="select inline-select" id="months">${[6, 12].map((n) => html`<option value="${n}" ${raw(n === months ? 'selected' : '')}>Últimos ${n} meses</option>`)}</select></div>
        <div class="chart-box tall"><canvas id="monthly-chart" role="img" aria-label="Gastos e ingresos por mes"></canvas></div></section>
      <section class="panel"><div class="panel-head"><h2>Top categorías</h2><span class="sub">${label}</span></div>
        ${ranked.length ? ranked.map((c) => html`<div class="cat-row"><div class="top"><span class="name"><span class="dot" style="--c:${c.color}"></span><span class="t">${c.emoji} ${c.name}</span></span><span class="nums"><b>${money(c.spent)}</b></span></div>
          <div class="track" style="--c:${c.color}"><i data-w="${(c.spent / max) * 100}"></i></div></div>`) : html`<div class="empty"><p>Sin gastos en este período.</p></div>`}</section>
    </div>
    <section class="panel"><div class="panel-head"><h2>Resumen comparativo</h2><span class="sub">Presupuesto vs. gasto real</span></div>
      <div class="table-wrap"><table class="table stack-m"><thead><tr><th>Categoría</th><th class="r">Presupuesto</th><th class="r">Gastado</th><th class="r">Restante</th><th class="r">Uso</th><th>Estado</th></tr></thead><tbody>
      ${rows.map((c) => { const st = budgetStatus(c.spent, c.budget, cfg.alertPct); const rest = c.budget - c.spent;
        return html`<tr><td class="full"><span class="cellflex"><span class="dot" style="--c:${c.color}"></span>${c.emoji} ${c.name}</span></td>
          <td class="r sub mono" data-label="Presupuesto">${money(c.budget)}</td><td class="r mono" data-label="Gastado" style="color:var(--danger)">${money(c.spent)}</td>
          <td class="r mono" data-label="Restante" style="color:${rest >= 0 ? 'var(--brand)' : 'var(--danger)'}">${c.budget ? money(rest) : '—'}</td>
          <td class="r mono" data-label="Uso">${st.pct === null ? '—' : st.pct + '%'}</td><td class="full"><span class="pill ${st.cls}">${st.label}</span></td></tr>`; })}
      </tbody></table></div></section>`);

  requestAnimationFrame(() => root.querySelectorAll('.track > i').forEach((i) => { i.style.width = i.dataset.w + '%'; }));
  $('#report-export', root).addEventListener('click', () => openExport({ year, month, months: historyMonths, householdId }, label));
  $('#months', root).addEventListener('change', (e) => {
    const requestedMonths = Number(e.target.value);
    months = requestedMonths;
    const exportButton = $('#report-export', root);
    exportButton.disabled = true;
    render({ root, isCurrent, signal }).catch((error) => {
      if (error?.name === 'AbortError' || !isCurrent() || !exportButton.isConnected || months !== requestedMonths) return;
      months = historyMonths;
      e.target.value = String(historyMonths);
      exportButton.disabled = false;
      toast(error.message, 'error');
    });
  });
  draw('monthly-chart', (p) => ({
    type: 'bar',
    data: { labels, datasets: [
      { label: 'Gastos', data: m.months.map((x) => x.spent), backgroundColor: p.danger + 'aa', borderRadius: 5, maxBarThickness: 26 },
      { label: 'Ingresos', data: m.months.map((x) => x.income), backgroundColor: p.brand + 'aa', borderRadius: 5, maxBarThickness: 26 } ] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: p.text, usePointStyle: true, boxWidth: 8 } }, tooltip: tooltip(p) }, scales: axes(p) },
  }));
}
