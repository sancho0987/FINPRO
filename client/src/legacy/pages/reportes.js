import { api } from '../api.js';
import { html, raw, setHtml, $, money as formatMoney, todayStr, periodLabel } from '../utils.js';
import { icon } from '../icons.js';
import { app, cutoffFor, periodFor, showFinancialScope, visibilityFromHash } from '../store.js';
import { drawMonthly } from '../charts.js';
import { budgetStatus } from '../components/tx.js';
import { toast } from '../ui.js';
import { openReportExport } from '../components/report-export.js';

let months = 6;

export async function render({ root, isCurrent, signal }) {
  const visibility = visibilityFromHash() === 'shared' && app.sharedHouseholds ? 'shared' : 'personal';
  const personal = visibility === 'personal';
  const householdId = personal ? null : app.householdId;
  showFinancialScope(root, visibility);
  const scopes = app.householdId || !personal ? html`<nav class="household-scope mb" aria-label="Contexto del informe">
    <a class="btn ${personal ? 'btn-primary' : 'btn-ghost'}" href="#/reportes?visibility=personal" aria-current="${personal ? 'page' : 'false'}">Personal</a>
    <a class="btn ${personal ? 'btn-ghost' : 'btn-primary'}" href="#/reportes?visibility=shared" aria-current="${personal ? 'false' : 'page'}">Del hogar</a>
  </nav>` : '';
  if (!personal && !householdId) {
    setHtml(root, html`<div class="page-head"><h1>Reportes</h1></div>${scopes}
      <section class="panel"><p class="sub">Para generar informes del hogar, crea uno o únete desde <a href="#/familia">Familia</a>.</p></section>`);
    return;
  }
  const { year, month } = periodFor(visibility);
  const cutoff = cutoffFor(visibility);
  const query = { year, month, visibility, householdId };
  const historyMonths = months;
  const [s, m] = await Promise.all([
    api.get('/api/reports/summary', { ...query, today: todayStr() }, { signal }),
    api.get('/api/reports/monthly', { ...query, months: historyMonths }, { signal }),
  ]);
  if (!isCurrent() || historyMonths !== months) return;
  const cfg = s.settings ?? app.settings;
  const money = (value, options) => formatMoney(value, { ...options, currency: cfg.currency });
  const label = periodLabel(year, month, cutoff);
  const context = personal ? 'Personal' : 'Del hogar';
  const ranked = s.byCategory.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent).slice(0, 6);
  const max = ranked[0]?.spent || 1;
  const rows = s.byCategory.filter((c) => c.name.toLowerCase() !== 'ingresos' || c.spent > 0);

  setHtml(root, html`
    <div class="page-head"><div><h1>Reportes</h1><p>${context} · ${label} · ${cfg.currency}</p></div>
      <div class="actions"><button class="btn btn-ghost" id="report-export" type="button" aria-haspopup="dialog">${raw(icon('download'))}Exportar período</button></div></div>
    ${scopes}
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
  $('#report-export', root).addEventListener('click', () => openReportExport({ ...query, months: historyMonths }, `${context} · ${label}`));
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
  drawMonthly('monthly-chart', m.months, cutoff, cfg.currency);
}
