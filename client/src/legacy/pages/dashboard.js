import { api } from '../api.js';
import { html, raw, setHtml, $, $$, money, todayStr, fmtDate, periodLabel, periodRange } from '../utils.js';
import { icon } from '../icons.js';
import { app, cutoffFor, periodFor, showFinancialScope, notifyChange } from '../store.js';
import { draw, axes, tooltip, drawMonthly } from '../charts.js';
import { openTxModal, editPersonalFinance } from '../forms.js';
import { toast, setLoading } from '../ui.js';
import { txRow, budgetStatus } from '../components/tx.js';

function countUp(el, to, format, duration = 700) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = format(to); return; }
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / duration);
    el.textContent = format(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step); else el.textContent = format(to);
  };
  requestAnimationFrame(step);
}

export async function render({ root, isCurrent, signal }) {
  showFinancialScope(root, 'personal');
  const period = periodFor('personal');
  const cutoff = cutoffFor('personal');
  const visibility = 'personal';
  const { from, to } = periodRange(period.year, period.month, cutoff);
  const [s, recent, monthly] = await Promise.all([
    api.get('/api/reports/summary', { ...period, visibility, today: todayStr() }, { signal }),
    api.get('/api/transactions', { from, to, limit: 8, visibility }, { signal }),
    api.get('/api/reports/monthly', { ...period, visibility }, { signal }),
  ]);
  if (!isCurrent()) return;
  const cfg = s.settings ?? app.settings;
  const amount = (value, options) => money(value, { ...options, currency: cfg.currency });
  const hasBudget = s.budgetTotal > 0;
  const spentPct = hasBudget ? s.pct : null;
  const over = s.budgetTotal > 0 && s.spent > s.budgetTotal;
  const label = periodLabel(period.year, period.month, cutoff);

  // Segmentos de la barra: cada categoría con gasto ocupa su parte del presupuesto total
  const segs = s.byCategory.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent);
  const denom = Math.max(s.budgetTotal, s.spent) || 1;
  const alerts = [];
  if (hasBudget && spentPct > 100) alerts.push(html`<div class="alert bad" role="alert">${raw(icon('alert'))}<span>Superaste el presupuesto del período: llevas el <b>${spentPct}%</b> (${amount(s.spent - s.budgetTotal)} de más).</span></div>`);
  else if (s.budgetTotal > 0 && spentPct >= cfg.alertPct) alerts.push(html`<div class="alert warn" role="alert">${raw(icon('alert'))}<span>Atención: ya usaste el <b>${spentPct}%</b> del presupuesto del período.</span></div>`);
  const overCats = s.byCategory.filter((c) => c.budget > 0 && c.spent > c.budget);
  if (overCats.length) alerts.push(html`<div class="alert warn">${raw(icon('alert'))}<span>Categorías excedidas: ${overCats.map((c) => `${c.emoji} ${c.name}`).join(', ')}.</span></div>`);
  if (s.antTotal > 0) alerts.push(html`<div class="alert info">${raw(icon('info'))}<span>🐜 Gastos hormiga del período: <b>${amount(s.antTotal)}</b> en ${s.antCount} compra(s).</span></div>`);

  const topCats = s.byCategory.filter((c) => c.spent > 0 || c.budget > 0).filter((c) => c.name.toLowerCase() !== 'ingresos' || c.spent > 0).sort((a, b) => b.spent - a.spent || b.budget - a.budget).slice(0, 8);

  const onboarding = s.txCount === 0;
  setHtml(root, html`
    <div class="page-head"><div><h1>Resumen</h1><p>Personal · ${label} · ${cfg.currency}</p></div>
      <div class="actions">${app.sharedHouseholds ? html`<button class="btn btn-ghost" type="button" data-personal-finance>Presupuesto personal</button>` : ''}
        <button class="btn btn-primary hide-mobile" type="button" data-add>${raw(icon('plus'))}Nuevo movimiento</button></div></div>
    ${app.sharedHouseholds ? html`<p class="form-error" data-personal-finance-error role="alert" hidden></p>` : ''}
    ${onboarding ? html`<div class="panel mb"><div class="empty"><div class="em">👋</div><h3>Sin movimientos personales en este período</h3>
      <p>Anota un gasto o un ingreso y verás aquí tu presupuesto, gráficos y alertas.</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap"><button class="btn btn-primary" type="button" data-add>${raw(icon('plus'))}Registrar movimiento</button>
      ${app.demoEnabled && !app.hasTransactions ? html`<button class="btn btn-ghost" type="button" id="demo-btn">Cargar datos de ejemplo</button>` : ''}</div></div></div>` : ''}
    ${alerts}
    <section class="hero" aria-label="Estado del presupuesto">
      <div class="hero-top">
        <div><div class="label">${!hasBudget ? 'Sin presupuesto configurado' : over ? 'Excedido sobre el presupuesto' : 'Disponible del presupuesto'}</div>
          <div class="figure ${over ? 'bad' : ''}" id="figure" aria-live="off">${hasBudget ? amount(Math.abs(s.available)) : amount(0)}</div>
          <div class="caption">${hasBudget ? html`${spentPct}% usado de <span class="mono">${amount(s.budgetTotal)}</span> presupuestados${s.monthlyBudget > 0 ? ' este mes' : ' por categorías'}`
            : html`Aún no defines presupuesto.${app.sharedHouseholds ? '' : html` <a href="#/config">Configúralo aquí</a>.`}`}</div></div>
        <dl class="mini-stats">
          <div><dt>Gastado</dt><dd class="neg">${amount(s.spent)}</dd></div>
          <div><dt>Ingresos</dt><dd class="pos">${amount(s.income)}</dd></div>
          <div><dt>Balance</dt><dd class="${s.balance >= 0 ? 'pos' : 'neg'}">${amount(s.balance, { sign: true })}</dd></div>
          <div><dt>Movimientos</dt><dd>${s.txCount}</dd></div>
        </dl>
      </div>
      ${hasBudget && s.spent > 0 ? html`<div class="budget-bar"><div class="budget-track-wrap">
        ${s.budgetTotal > 0 && cfg.alertPct < 100 ? html`<span class="alert-tick" style="left:${(cfg.alertPct / 100) * (s.budgetTotal / denom) * 100}%" data-label="${cfg.alertPct}%"></span>` : ''}
        <div class="budget-track" role="img" aria-label="${hasBudget ? `Gastos del período por categoría; ${spentPct}% del presupuesto utilizado` : 'Distribución de los gastos del período por categoría; no hay presupuesto configurado'}">${segs.map((c) => html`<span style="--c:${c.color};width:${(c.spent / denom) * 100}%" title="${c.name}: ${amount(c.spent)}"></span>`)}</div></div>
        <div class="bar-legend">${segs.slice(0, 5).map((c) => html`<span><i style="--c:${c.color}"></i>${c.name} ${Math.round((c.spent / s.spent) * 100)}%</span>`)}</div>
      </div>` : !s.spent ? html`<p class="hero-empty">Sin gastos en este período.</p>` : ''}
    </section>
    <div class="grid-2 wide-left">
      <section class="panel"><div class="panel-head"><h2>Presupuesto por categoría</h2><a class="sub" href="#/reportes?visibility=personal">Ver detalle</a></div>
        ${topCats.length ? topCats.map((c) => { const st = budgetStatus(c.spent, c.budget, cfg.alertPct); const w = c.budget ? Math.min(100, (c.spent / c.budget) * 100) : 0;
          return html`<div class="cat-row"><div class="top"><span class="name"><span class="dot" style="--c:${c.color}"></span><span class="t">${c.emoji} ${c.name}</span></span><span class="nums">${c.budget ? html`<b>${amount(c.spent)}</b> / ${amount(c.budget)}` : html`<b>${amount(c.spent)}</b> · Sin presupuesto`}</span></div>
          ${c.budget ? html`<div class="track ${st.key === 'over' ? 'over' : st.key === 'warn' ? 'warn' : ''}" style="--c:${c.color}" role="progressbar" aria-valuenow="${Math.round(w)}" aria-valuemin="0" aria-valuemax="100" aria-label="${c.name}"><i data-w="${w}"></i></div>` : ''}</div>`; })
          : html`<div class="empty"><p>Todavía no hay gastos ni presupuestos para mostrar.</p></div>`}
      </section>
      <section class="panel"><div class="panel-head"><h2>Gasto diario</h2><span class="sub">Últimos 14 días</span></div><div class="chart-box"><canvas id="daily-chart" role="img" aria-label="Gasto diario de los últimos 14 días"></canvas></div></section>
    </div>
    <section class="panel mb"><div class="panel-head"><h2>Evolución mensual</h2><span class="sub">Últimos 6 meses</span></div>
      <div class="chart-box"><canvas id="personal-monthly-chart" role="img" aria-label="Ingresos y gastos personales por mes"></canvas></div></section>
    <section class="panel"><div class="panel-head"><h2>Últimos movimientos</h2><a class="sub" href="#/gastos?visibility=personal">Ver todos</a></div>
      <div class="tx-list">${recent.items.length ? recent.items.map((tx) => txRow(tx, cfg.currency)) : html`<div class="empty"><p>Sin movimientos en este período.</p></div>`}</div></section>`);

  if (hasBudget) countUp($('#figure', root), Math.abs(s.available), amount);
  requestAnimationFrame(() => $$('.track > i', root).forEach((i) => { i.style.width = i.dataset.w + '%'; }));
  draw('daily-chart', (p) => ({
    type: 'bar',
    data: { labels: s.daily.map((d) => fmtDate(d.date, { day: 'numeric' })), datasets: [{ label: 'Gasto', data: s.daily.map((d) => d.amount), backgroundColor: p.brand + '55', borderColor: p.brand, borderWidth: 1.5, borderRadius: 5, maxBarThickness: 22 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { ...tooltip(p, cfg.currency), callbacks: { title: (i) => fmtDate(s.daily[i[0].dataIndex].date, { weekday: 'short', day: 'numeric', month: 'short' }), label: (c) => ' ' + amount(c.parsed.y) } } }, scales: axes(p) },
  }));
  drawMonthly('personal-monthly-chart', monthly.months, cutoff, cfg.currency);

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-add]')) return openTxModal(null, { visibility });
    const budgetButton = e.target.closest('[data-personal-finance]');
    if (budgetButton) return editPersonalFinance(budgetButton, $('[data-personal-finance-error]', root), signal);
    const row = e.target.closest('[data-edit-tx]');
    if (row) return openTxModal(recent.items.find((t) => String(t.id) === row.dataset.editTx));
    if (e.target.closest('#demo-btn')) {
      const btn = $('#demo-btn', root);
      setLoading(btn, true);
      try { await api.post('/api/data/demo', { today: todayStr() }); toast('Datos de ejemplo cargados'); notifyChange(true); }
      catch (err) { setLoading(btn, false); toast(err.message, 'error'); }
    }
  });
}
