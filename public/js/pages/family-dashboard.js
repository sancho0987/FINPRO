import { draw, tooltip } from '../charts.js';
import { $, cap, fmtDate, html, money, moneyCompact, monthName, raw, setHtml } from '../utils.js';
import { icon } from '../icons.js';
import { deleteTx } from '../forms.js';
import { selectPeriod } from '../store.js';
import { calculateFamily, familyPeople } from './family-data.mjs';

const pageSize = 12;
const amount = (cents) => money(cents / 100);
const percent = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 });
const share = (value) => percent.format(value) + '%';
const fullDate = (date) => fmtDate(date, { day: 'numeric', month: 'short', year: 'numeric' });
const option = (id, label, selected) => html`<option value="${id}" ${String(id) === String(selected) ? 'selected' : ''}>${label}</option>`;

export function mountFamilyDashboard(panel, { period, movements, members, categories, byAuthor, filters }) {
  const people = familyPeople(movements, members, byAuthor);
  const tags = new Map(categories.map((category) => [category.id, category]));
  for (const { categoryId } of movements) {
    const id = categoryId ?? 'uncategorized';
    if (!tags.has(id)) tags.set(id, { name: 'Sin categoría' });
  }
  let page = 1;
  let confirmingDelete = false;

  setHtml(panel, html`
    <section class="panel family-filter-panel" aria-labelledby="family-dashboard-title">
      <div class="panel-head family-filter-head"><div><h2 id="family-dashboard-title">Resumen familiar</h2>
        <p class="sub">${fullDate(period.from)} – ${fullDate(period.to)}</p></div>
        <button class="btn btn-ghost btn-sm" type="button" data-action="reload">Actualizar</button>
      </div>
      <form class="family-filters" aria-label="Filtros del resumen familiar">
        <div><label for="family-month">Mes</label><select class="select" id="family-month" name="month">
          ${Array.from({ length: 12 }, (_, month) => option(month, cap(monthName(month)), period.month))}
        </select></div>
        <div><label for="family-year">Año</label><input class="input" type="number" id="family-year" name="year" min="1990" max="2100" value="${period.year}" required></div>
        <div><label for="family-person">${byAuthor ? 'Registrado por' : 'Integrante asignado'}</label><select class="select" id="family-person" name="member">
          ${option('', 'Todos los integrantes', filters.member)}
          ${[...people].map(([id, name]) => option(id, name, filters.member))}
        </select></div>
        <div><label for="family-category">Categoría</label><select class="select" id="family-category" name="category">
          ${option('', 'Todas las categorías', filters.category)}
          ${[...tags].map(([id, tag]) => option(id, tag.name, filters.category))}
        </select></div>
      </form>
    </section>
    <div data-family-results></div>
  `);
  const form = $('form', panel);
  const output = $('[data-family-results]', panel);

  function paintHistory(history) {
    const pages = Math.max(1, Math.ceil(history.length / pageSize));
    const visible = history.slice((page - 1) * pageSize, page * pageSize);
    const showActions = history.some((movement) => movement.canDelete);
    setHtml($('[data-family-history]', output), history.length ? html`
      <div class="table-wrap" tabindex="0" role="region" aria-label="Tabla de movimientos familiares">
        <table class="table family-table">
          <thead><tr><th scope="col">Descripción</th><th scope="col">Categoría</th><th scope="col" class="r">Valor</th>
            <th scope="col">Fecha</th><th scope="col">Registrado por</th>${showActions ? html`<th scope="col" class="r">Acciones</th>` : ''}</tr></thead>
          <tbody>${visible.map((movement) => html`<tr>
            <td>${movement.description}</td>
            <td>${tags.get(movement.categoryId)?.name ?? 'Sin categoría'}</td>
            <td class="r mono ${movement.type === 'ingreso' ? 'pos' : 'neg'}">${movement.type === 'ingreso' ? '+' : '−'}${amount(movement.cents)}</td>
            <td><time datetime="${movement.date}">${fullDate(movement.date)}</time></td>
            <td>${movement.authorName || 'Autor sin identificar'}</td>
            ${showActions ? html`<td class="r">${movement.canDelete ? html`
              <button class="btn btn-icon danger" type="button" data-family-delete="${movement.id}" aria-label="Borrar gasto: ${movement.description}">
                ${raw(icon('trash'))}
              </button>` : ''}</td>` : ''}
          </tr>`)}</tbody>
        </table>
      </div>
      ${pages > 1 ? html`<div class="pager"><span>Página ${page} de ${pages} · ${history.length} movimientos</span>
        <div class="btns"><button class="btn btn-ghost btn-sm" type="button" data-family-page="-1" ${page === 1 ? 'disabled' : ''}>Anterior</button>
          <button class="btn btn-ghost btn-sm" type="button" data-family-page="1" ${page === pages ? 'disabled' : ''}>Siguiente</button></div>
      </div>` : ''}`
      : html`<div class="empty"><p>No hay movimientos para estos filtros.</p></div>`);
  }

  let history = [];
  const breakdown = (entries, color) => html`<ul class="family-breakdown">
    ${entries.map((entry) => html`<li><span><i class="dot" style="--c:${color ?? entry.color}" aria-hidden="true"></i>${entry.name}</span>
      <b>${amount(entry.cents)}</b><small>${share(entry.share)}</small></li>`)}
  </ul>`;
  function paint() {
    const data = calculateFamily(movements, people, tags, {
      member: form.elements.member.value, category: form.elements.category.value, byAuthor,
    });
    history = data.history;
    setHtml(output, html`
      <dl class="kpis family-kpis" aria-label="Totales familiares" aria-live="polite">
        <div class="kpi"><dt>Gastos del hogar</dt><dd>${amount(data.spent)}</dd></div>
        <div class="kpi"><dt>Ingresos familiares</dt><dd class="pos">${amount(data.income)}</dd></div>
        <div class="kpi"><dt>Balance</dt><dd class="${data.balance < 0 ? 'neg' : 'pos'}">${amount(data.balance)}</dd></div>
        <div class="kpi"><dt>Movimientos familiares</dt><dd>${data.count}</dd></div>
      </dl>
      <div class="grid-2 family-charts">
        <section class="panel"><div class="panel-head"><h2>Gastos por integrante</h2></div>
          ${data.spent ? html`<div class="family-bar-scroll"><div class="chart-box family-bars" style="--family-chart-height:${Math.max(166, data.members.length * 32 + 38)}px">
            <canvas id="family-author-chart" role="img" aria-label="Gráfico de barras de gastos por integrante"></canvas>
          </div></div>` : ''}
          ${data.members.length ? breakdown(data.members, 'var(--brand)') : html`<div class="empty"><p>No hay integrantes con gastos en este período.</p></div>`}
        </section>
        <section class="panel"><div class="panel-head"><h2>Gastos por categoría</h2></div>
          ${data.spent ? html`<div class="chart-box family-pie"><canvas id="family-category-chart" role="img" aria-label="Gráfico circular de gastos por categoría"></canvas></div>
            ${breakdown(data.categories)}` : html`<div class="empty"><p>No hay gastos por categoría para estos filtros.</p></div>`}
        </section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Historial familiar</h2></div><div data-family-history></div></section>
    `);
    paintHistory(history);
    draw('family-author-chart', (p) => ({
      type: 'bar',
      data: { labels: data.members.map((entry) => entry.name),
        datasets: [{ data: data.members.map((entry) => entry.cents / 100), backgroundColor: p.brand, borderRadius: 5, maxBarThickness: 20 }] },
      options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { ...tooltip(p), callbacks: { label: (item) => ` ${money(item.parsed.x)}` } } },
        scales: {
          x: { beginAtZero: true, grid: { color: p.grid }, ticks: { color: p.faint, maxTicksLimit: 4, callback: moneyCompact } },
          y: { grid: { display: false }, ticks: { color: p.text, autoSkip: false,
            callback(value) { const label = this.getLabelForValue(value); return label.length > 16 ? label.slice(0, 15) + '…' : label; } } },
        } },
    }));
    draw('family-category-chart', (p) => ({
      type: 'pie',
      data: { labels: data.categories.map((entry) => entry.name), datasets: [{ data: data.categories.map((entry) => entry.cents / 100),
        backgroundColor: data.categories.map((entry) => entry.color), borderColor: p.surface, borderWidth: 2 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false },
        tooltip: { ...tooltip(p), callbacks: { label: (item) => ` ${money(item.parsed)} · ${share(data.categories[item.dataIndex].share)}` } } } },
    }));
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (form.reportValidity()) selectPeriod('shared', form.elements.year.valueAsNumber, Number(form.elements.month.value));
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'month' || event.target.name === 'year') return form.requestSubmit();
    filters.member = form.elements.member.value;
    filters.category = form.elements.category.value;
    page = 1;
    paint();
  });
  output.addEventListener('click', async (event) => {
    const remove = event.target.closest('[data-family-delete]');
    if (remove) {
      if (confirmingDelete) return;
      const expense = history.find((movement) => String(movement.id) === remove.dataset.familyDelete && movement.canDelete);
      if (!expense) return;
      confirmingDelete = true;
      try {
        await deleteTx({ ...expense, visibility: 'shared', amount: expense.cents / 100 });
      } finally {
        confirmingDelete = false;
      }
      return;
    }
    const button = event.target.closest('[data-family-page]');
    if (!button) return;
    page += Number(button.dataset.familyPage);
    paintHistory(history);
    ($(`[data-family-page="${button.dataset.familyPage}"]:enabled`, output) ?? $('[data-family-page]:enabled', output))?.focus();
  });
  paint();
}
