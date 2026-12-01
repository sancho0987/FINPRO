import { api } from '../api.js';
import { html, raw, setHtml, $, money, fmtDate, periodRange, periodLabel, debounce } from '../utils.js';
import { icon } from '../icons.js';
import { app, assignmentName, cutoffFor, periodFor, showFinancialScope, visibilityFromHash } from '../store.js';
import { openTxModal, deleteTx } from '../forms.js';
import { antPill } from '../components/tx.js';
import { toast } from '../ui.js';
import { avatarMarkup } from '../components/avatar.js';
import { openReportExport } from '../components/report-export.js';

// Los filtros se conservan al cambiar de sección o recargar datos
const F = { q: '', type: '', categoryId: '', memberId: '', scope: 'period', sort: 'date', dir: 'desc', page: 1 };
let previousHome;
let previousVisibility;

export async function render({ root, isCurrent, signal }) {
  const version = (root.txRenderVersion || 0) + 1;
  root.txRenderVersion = version;
  const visibility = app.householdId && (!app.personalMovements || visibilityFromHash() === 'shared') ? 'shared' : 'personal';
  if (previousHome !== app.householdId || previousVisibility !== visibility) {
    Object.assign(F, { categoryId: '', memberId: '', page: 1 });
    previousHome = app.householdId;
    previousVisibility = visibility;
  }
  const personal = app.sharedHouseholds && visibility === 'personal';
  showFinancialScope(root, visibility);
  const cutoff = cutoffFor(visibility);
  const { year, month } = periodFor(visibility);
  const displayMoney = (amount) => money(amount, { currency: personal ? 'COP' : undefined });
  const { from, to } = periodRange(year, month, cutoff);
  const params = { q: F.q, type: F.type, categoryId: personal ? '' : F.categoryId, memberId: personal ? '' : F.memberId,
    sort: F.sort, dir: F.dir, page: F.page, limit: 15, visibility: app.sharedHouseholds ? visibility : undefined,
    householdId: visibility === 'shared' ? app.householdId : undefined,
    ...(F.scope === 'period' ? { from, to } : {}) };
  const data = await api.get('/api/transactions', params, { signal });
  if (!isCurrent() || root.txRenderVersion !== version) return;
  if (F.page > data.pages) { F.page = data.pages; return render({ root, isCurrent, signal }); }

  const opt = (v, cur, label) => html`<option value="${v}" ${raw(String(cur) === String(v) ? 'selected' : '')}>${label}</option>`;
  const sortBtn = (key, label) => html`<button type="button" class="sort-btn" data-sort="${key}" aria-label="Ordenar por ${label}">${label}${F.sort === key ? raw(icon(F.dir === 'asc' ? 'up' : 'down')) : ''}</button>`;
  const hasFilters = params.q || params.type || params.categoryId || params.memberId;
  const period = periodLabel(year, month, cutoff);
  const exportFilters = { ...params, page: undefined, limit: undefined };

  setHtml(root, html`
    <div class="page-head"><div><h1>Movimientos</h1><p>${F.scope === 'period' ? period : 'Todo el historial'}${personal ? ' · Solo tú · COP' : ''}</p></div>
      <div class="actions"><button class="btn btn-ghost" id="export" type="button" aria-haspopup="dialog">${raw(icon('download'))}Exportar</button>
      <button class="btn btn-primary hide-mobile" type="button" data-add>${raw(icon('plus'))}Nuevo</button></div></div>
    <section class="panel">
      ${app.personalMovements && app.householdId ? html`<div class="household-scope" role="group" aria-label="Visibilidad">
        <button class="btn ${personal ? 'btn-ghost' : 'btn-primary'}" type="button" data-visibility="shared" aria-pressed="${!personal}">Del hogar</button>
        <button class="btn ${personal ? 'btn-primary' : 'btn-ghost'}" type="button" data-visibility="personal" aria-pressed="${personal}">Personales</button></div>` : ''}
      <form class="toolbar" id="filters" role="search" aria-label="Filtros">
        <div class="search"><span class="sr-only"><label for="f-q">Buscar</label></span>${raw(icon('search'))}<input class="input" id="f-q" type="search" placeholder="Buscar por descripción o nota" value="${F.q}"></div>
        <select class="select" id="f-type" aria-label="Tipo">${opt('', F.type, 'Todos los tipos')}${opt('gasto', F.type, 'Gastos')}${opt('ingreso', F.type, 'Ingresos')}</select>
        ${personal ? '' : html`<select class="select" id="f-cat" aria-label="Categoría">${opt('', F.categoryId, 'Todas las categorías')}${app.categories.map((c) => opt(c.id, F.categoryId, `${c.emoji} ${c.name}`))}</select>
        <select class="select" id="f-mem" aria-label="Miembro">${opt('', F.memberId, 'Todos los miembros')}${app.members.map((m) => opt(m.id, F.memberId, `${m.emoji} ${assignmentName(m)}`))}${opt('none', F.memberId, 'Sin asignar')}</select>`}
        <select class="select" id="f-scope" aria-label="Rango">${opt('period', F.scope, 'Este período')}${opt('all', F.scope, 'Todo el historial')}</select>
      </form>
      <div class="summary-line"><span><b>${data.total}</b> movimiento(s)</span><span>Ingresos <b style="color:var(--brand)">${displayMoney(data.totals.income)}</b></span><span>Gastos <b style="color:var(--danger)">${displayMoney(data.totals.expense)}</b></span>
        ${hasFilters ? html`<button class="btn btn-sm btn-ghost" type="button" id="clear">Limpiar filtros</button>` : ''}</div>
      ${data.items.length ? html`<div class="table-wrap"><table class="table stack-m tx-table"><thead><tr>
        <th>${sortBtn('description', 'Descripción')}</th><th>Categoría</th><th>${personal ? 'Visibilidad' : 'Miembro'}</th><th>${sortBtn('date', 'Fecha')}</th><th class="r">${sortBtn('amount', 'Monto')}</th><th><span class="sr-only">Acciones</span></th></tr></thead><tbody>
        ${data.items.map((t) => html`<tr>
          <td class="c-desc"><div class="cellflex"><span>${t.description}</span>${t.isAnt ? antPill : ''}</div>${t.note ? html`<div class="faint" style="font-size:12px">${t.note}</div>` : ''}${t.authorName ? html`<div class="sub">Registrado por ${t.authorName}</div>` : ''}</td>
          <td class="sub c-cat"><span class="cellflex"><span class="dot" style="--c:${t.category?.color || '#64748b'}"></span>${t.category?.emoji} ${t.category?.name || 'Sin categoría'}</span></td>
          <td class="sub c-mem">${personal ? 'Solo tú' : t.member ? html`<span class="member-cell">${avatarMarkup(t.member.avatar, { size: 25, label: `Avatar de ${t.member.name}`, background: t.member.color })}<span>${t.member.name}</span></span>` : html`<span class="faint">Sin asignar</span>`}</td>
          <td class="sub c-date">${fmtDate(t.date, { day: '2-digit', month: 'short', year: 'numeric' })}</td>
          <td class="r c-amt"><span class="amt ${t.type === 'ingreso' ? 'pos' : 'neg'}">${t.type === 'ingreso' ? '+' : '−'}${displayMoney(t.amount)}</span></td>
          <td class="full c-act">${t.canEdit === false ? '' : html`<div class="row-actions"><button class="btn btn-icon" type="button" data-edit="${t.id}" aria-label="Editar ${t.description}">${raw(icon('edit'))}</button>
            <button class="btn btn-icon danger" type="button" data-del="${t.id}" aria-label="Eliminar ${t.description}">${raw(icon('trash'))}</button></div>`}</td></tr>`)}
        </tbody></table></div>
        <div class="pager"><span>Página ${data.page} de ${data.pages}</span><div class="btns">
          <button class="btn btn-sm btn-ghost" type="button" data-page="${data.page - 1}" ${raw(data.page <= 1 ? 'disabled' : '')}>Anterior</button>
          <button class="btn btn-sm btn-ghost" type="button" data-page="${data.page + 1}" ${raw(data.page >= data.pages ? 'disabled' : '')}>Siguiente</button></div></div>`
      : html`<div class="empty"><div class="em">📋</div><h3>${hasFilters ? 'Sin resultados' : 'No hay movimientos'}</h3><p>${hasFilters ? 'Prueba con otros filtros o límpialos para ver todo.' : 'Registra tu primer gasto o ingreso de este período.'}</p>
        ${hasFilters ? html`<button class="btn btn-ghost" type="button" id="clear2">Limpiar filtros</button>` : html`<button class="btn btn-primary" type="button" data-add>${raw(icon('plus'))}Nuevo movimiento</button>`}</div>`}
    </section>`);

  const redo = () => render({ root, isCurrent, signal });
  const reportRefreshError = (error) => { if (error?.name !== 'AbortError') toast(error.message || 'No se pudieron actualizar los movimientos.', 'error'); };
  const refresh = () => { void redo().catch(reportRefreshError); };
  const setF = (patch) => { Object.assign(F, patch, { page: patch.page ?? 1 }); refresh(); };
  $('#f-q', root).addEventListener('input', debounce((e) => {
    F.q = e.target.value.trim(); F.page = 1;
    void redo().then(() => { const el = $('#f-q', root); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }).catch(reportRefreshError);
  }, 350));
  $('#f-type', root).addEventListener('change', (e) => setF({ type: e.target.value }));
  $('#f-cat', root)?.addEventListener('change', (e) => setF({ categoryId: e.target.value }));
  $('#f-mem', root)?.addEventListener('change', (e) => setF({ memberId: e.target.value }));
  $('#f-scope', root).addEventListener('change', (e) => setF({ scope: e.target.value }));
  $('#filters', root).addEventListener('submit', (e) => e.preventDefault());
  const clear = () => setF({ q: '', type: '', categoryId: '', memberId: '' });
  $('#export', root).addEventListener('click', () => openReportExport(
    { ...exportFilters, year, month, months: 1 }, period, {
      title: 'Exportar movimientos',
      csvParams: exportFilters,
      rangeNote: F.scope === 'all' ? 'PDF y Excel incluyen este período. CSV incluye todo el historial filtrado.' : '',
    }
  ));
  $('#clear', root)?.addEventListener('click', clear);
  $('#clear2', root)?.addEventListener('click', clear);
  root.__data = data; root.__setF = setF; root.__visibility = visibility;
  if (root.__bound) return;
  root.__bound = true;
  root.addEventListener('click', (e) => {
    const { __data: data, __setF: setF } = root;
    const scope = e.target.closest('[data-visibility]');
    if (scope) {
      if (scope.dataset.visibility !== root.__visibility) location.hash = `/gastos?visibility=${scope.dataset.visibility}`;
      return;
    }
    if (e.target.closest('[data-add]')) return openTxModal(null, { visibility: root.__visibility });
    const ed = e.target.closest('[data-edit]'); if (ed) return openTxModal(data.items.find((t) => String(t.id) === ed.dataset.edit));
    const del = e.target.closest('[data-del]'); if (del) return deleteTx(data.items.find((t) => String(t.id) === del.dataset.del));
    const pg = e.target.closest('[data-page]'); if (pg && !pg.disabled) return setF({ page: Number(pg.dataset.page) });
    const so = e.target.closest('[data-sort]');
    if (so) { const k = so.dataset.sort; setF(F.sort === k ? { dir: F.dir === 'asc' ? 'desc' : 'asc' } : { sort: k, dir: k === 'description' ? 'asc' : 'desc' }); }
  });
}
