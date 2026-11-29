import { api } from '../api.js';
import { html, raw, setHtml, $, $$, money, todayStr, periodLabel } from '../utils.js';
import { icon } from '../icons.js';
import { app, canManageHousehold, notifyChange } from '../store.js';
import { draw, tooltip } from '../charts.js';
import { openMemberModal, deleteMember } from '../forms.js';
import { avatarMarkup } from '../components/avatar.js';
import { editMemberAvatar } from '../components/avatar-editor.js';
import { confirmDialog, toast } from '../ui.js';

const roles = { owner: 'Titular', admin: 'Administrador', member: 'Integrante' };
let invitation = null;

export async function render({ root, isCurrent }) {
  const canManage = canManageHousehold();
  const [overview, summary] = await Promise.allSettled([
    app.sharedHouseholds ? api.get('/api/household') : null,
    !app.sharedHouseholds || app.householdId ? api.get('/api/reports/summary', {
      year: app.period.year, month: app.period.month, today: todayStr(),
    }) : null,
  ]);
  if (!isCurrent()) return;
  const home = overview.value;
  if (home && (home.id !== app.householdId || home.role !== app.householdRole)) {
    notifyChange(true);
    return;
  }
  const s = summary.value;
  const hasOverviewPanel = Boolean(home) || overview.status === 'rejected';
  const mountOverview = () => {
    const panel = $('[data-household]', root);
    if (home) return mountHousehold(panel, home, isCurrent);
    if (overview.status === 'rejected') {
      setHtml(panel, unavailablePanel('Hogar compartido', overview.reason));
      panel.addEventListener('household-changed', () => { if (isCurrent()) notifyChange(true); }, { once: true });
    }
  };
  if (!s) {
    setHtml(root, html`<div class="page-head"><div><h1>Familia</h1></div></div>
      ${hasOverviewPanel ? html`<div data-household></div>` : ''}
      ${summary.status === 'rejected' ? unavailablePanel('Gastos por miembro', summary.reason) : ''}`);
    mountOverview();
    return;
  }
  const total = s.byMember.reduce((a, m) => a + m.spent, 0) + s.unassigned.spent;
  const share = (v) => (total ? Math.round((v / total) * 100) : 0);
  const label = periodLabel(app.period.year, app.period.month, app.settings.cutoffDay);
  const addMember = canManage ? html`<div class="actions"><button class="btn btn-primary" type="button" data-add-member>${raw(icon('plus'))}Añadir miembro</button></div>` : '';

  setHtml(root, html`
    <div class="page-head"><div><h1>Familia</h1><p>Gastos por miembro del hogar · ${label}</p></div>${home ? '' : addMember}</div>
    ${hasOverviewPanel ? html`<div data-household></div><div class="page-head"><div><h2>Perfiles para asignar gastos</h2></div>${home ? addMember : ''}</div>` : ''}
    <div class="members">
      ${s.byMember.map((m) => html`<article class="member" style="--c:${m.color}">
        ${canManage ? html`<div class="m-actions"><button class="btn btn-icon danger" type="button" data-del="${m.id}" aria-label="Eliminar ${m.name}" title="Eliminar integrante">${raw(icon('trash'))}</button></div>
        ` : ''}
        ${canManage
          ? html`<button class="m-ava member-avatar-trigger" type="button" data-avatar="${m.id}" title="Personalizar avatar" aria-label="Personalizar avatar de ${m.name}">${memberAvatar(m)}</button>`
          : html`<div class="m-ava">${memberAvatar(m)}</div>`}<h3>${m.name}</h3><span class="role">${m.role}</span>
        ${canManage ? html`<button class="member-edit-link" type="button" data-edit="${m.id}" aria-label="Editar datos de ${m.name}">Editar datos</button>` : ''}
        <div class="m-amt">${m.spent > 0 ? money(m.spent) : '—'}</div>
        <div class="m-sub">${m.count} gasto(s) · ${share(m.spent)}% del total</div>
        <div class="track" style="--c:${m.color}"><i data-w="${share(m.spent)}"></i></div></article>`)}
      ${s.unassigned.count ? html`<article class="member" style="--c:#94a3b8"><div class="m-ava" aria-hidden="true">👥</div><h3>Sin asignar</h3><span class="role">Gastos sin miembro</span>
        <div class="m-amt">${money(s.unassigned.spent)}</div><div class="m-sub">${s.unassigned.count} gasto(s) · ${share(s.unassigned.spent)}% del total</div>
        <div class="track" style="--c:#94a3b8"><i data-w="${share(s.unassigned.spent)}"></i></div></article>` : ''}
      ${canManage ? html`<button class="member member-add" type="button" data-add-member><span class="plus">${raw(icon('plus'))}</span>Añadir miembro</button>` : ''}
    </div>
    <section class="panel"><div class="panel-head"><h2>Distribución de gastos por miembro</h2><span class="sub">${label}</span></div>
      ${total > 0 ? html`<div class="chart-box tall"><canvas id="member-chart" role="img" aria-label="Distribución de gastos por miembro"></canvas></div>`
        : html`<div class="empty"><p>Cuando registres gastos con un miembro asignado, verás aquí cómo se reparten.</p></div>`}</section>`);

  mountOverview();
  requestAnimationFrame(() => $$('.track > i', root).forEach((i) => { i.style.width = i.dataset.w + '%'; }));
  if (total > 0) {
    const items = [...s.byMember.filter((m) => m.spent > 0).map((m) => ({ l: `${m.emoji} ${m.name}`, v: m.spent, c: m.color })), ...(s.unassigned.spent ? [{ l: '👥 Sin asignar', v: s.unassigned.spent, c: '#94a3b8' }] : [])];
    draw('member-chart', (p) => ({
      type: 'doughnut',
      data: { labels: items.map((i) => i.l), datasets: [{ data: items.map((i) => i.v), backgroundColor: items.map((i) => i.c + 'cc'), borderColor: p.surface, borderWidth: 3, hoverOffset: 6 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: window.innerWidth < 600 ? 'bottom' : 'right', labels: { color: p.text, padding: 14, usePointStyle: true, font: { size: 12 } } }, tooltip: { ...tooltip(p), callbacks: { label: (c) => ` ${money(c.parsed)} (${share(c.parsed)}%)` } } } },
    }));
  }
  root.addEventListener('click', (e) => {
    if (!canManage) return;
    if (e.target.closest('[data-add-member]')) return openMemberModal();
    const avatar = e.target.closest('[data-avatar]'); if (avatar) { const member = app.members.find((m) => String(m.id) === avatar.dataset.avatar); if (member) editMemberAvatar(member); return; }
    const ed = e.target.closest('[data-edit]'); if (ed) return openMemberModal(app.members.find((m) => String(m.id) === ed.dataset.edit));
    const del = e.target.closest('[data-del]'); if (del) return deleteMember(app.members.find((m) => String(m.id) === del.dataset.del));
  });
}

function unavailablePanel(title, error) {
  return html`<section class="panel household-panel">
    <h2>${title}</h2><p>${error.message}</p>
    <button class="btn btn-ghost btn-sm" type="button" data-action="reload">Reintentar</button>
  </section>`;
}

function memberAvatar(member) {
  return avatarMarkup(member.avatar, { size: 76, label: `Avatar de ${member.name}`, background: member.color });
}

function mountHousehold(panel, initial, isCurrent) {
  let home = initial;
  let busy = false;
  const paint = () => setHtml(panel, householdMarkup(home));
  paint();

  const onRemoteChange = ({ detail }) => {
    if (!isCurrent()) return;
    if (busy || JSON.stringify(home) === JSON.stringify(detail)) return;
    const focused = document.activeElement;
    const field = focused?.closest('form')?.dataset.homeForm;
    const value = field && focused.value;
    home = detail;
    paint();
    if (field) {
      const input = panel.querySelector(`[data-home-form="${field}"] input`);
      if (input) { input.value = value; input.focus({ preventScroll: true }); }
    }
  };
  panel.addEventListener('household-changed', onRemoteChange);

  const run = async (request, message, refreshApp = false) => {
    if (busy) return;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    $$('button', panel).forEach((button) => { button.disabled = true; });
    try {
      await request();
      if (message) toast(message);
      if (refreshApp) notifyChange(true);
      else {
        home = await api.get('/api/household');
        if (isCurrent()) paint();
      }
    } catch (error) { toast(error.message, 'error'); }
    finally {
      busy = false;
      panel.removeAttribute('aria-busy');
      $$('button', panel).forEach((button) => { button.disabled = false; });
    }
  };

  panel.addEventListener('submit', (event) => {
    const form = event.target.closest('[data-home-form]');
    if (!form) return;
    event.preventDefault();
    const value = form.elements.value.value.trim();
    if (form.dataset.homeForm === 'create') {
      run(() => api.post('/api/household', { name: value }), 'Hogar creado', true);
    } else {
      run(() => api.post('/api/household/requests', { code: value }), 'Solicitud enviada');
    }
  });

  panel.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-home-action]');
    if (!button || busy) return;
    const { homeAction, id } = button.dataset;
    const householdId = home.id;
    switch (homeAction) {
      case 'code':
        return run(async () => { invitation = { ...await api.post('/api/household/code', { householdId }), homeId: householdId }; }, 'Código generado');
      case 'copy': {
        const input = $('[data-invite-code]', panel);
        try { await navigator.clipboard.writeText(input.value); toast('Código copiado'); }
        catch { input.focus(); input.select(); }
        return;
      }
      case 'accept':
      case 'reject':
        return run(() => api.post(`/api/household/requests/${id}`, { accept: homeAction === 'accept' }),
          homeAction === 'accept' ? 'Solicitud aceptada' : 'Solicitud rechazada');
      case 'cancel':
        return run(() => api.del('/api/household/requests'), 'Solicitud cancelada');
      case 'restore':
        return run(() => api.post('/api/household/restore'), 'Hogar recuperado', true);
      case 'leave':
        if (await confirmDialog({ title: 'Salir del hogar', confirmText: 'Salir', danger: true,
          message: home.role === 'owner'
            ? 'Si hay más integrantes, el administrador activo con mayor antigüedad asumirá la titularidad. Si vives solo, podrás recuperar este hogar desde Familia.'
            : 'Perderás el acceso a las finanzas compartidas. Tus movimientos personales seguirán disponibles.' })) {
          return run(() => api.del('/api/household/membership', { householdId }), 'Saliste del hogar', true);
        }
        return;
      case 'promote':
      case 'demote':
        return run(() => api.patch(`/api/admin/users/${id}`, { householdId, role: homeAction === 'promote' ? 'admin' : 'user' }), 'Rol actualizado');
      case 'remove': {
        const member = home.members.find((entry) => entry.id === id);
        if (member && await confirmDialog({ title: 'Quitar integrante', message: `${member.name} perderá el acceso al hogar. Sus movimientos compartidos permanecerán en el historial.`,
          confirmText: 'Quitar', danger: true })) {
          return run(() => api.del(`/api/admin/users/${id}`, { householdId }), 'Integrante retirado');
        }
      }
    }
  });
}

function householdMarkup(home) {
  const manager = ['owner', 'admin'].includes(home.role);
  const codeAvailable = home.codeExpiresAt && new Date(home.codeExpiresAt).getTime() > Date.now();
  const code = codeAvailable && invitation?.homeId === home.id &&
    Date.parse(invitation.expiresAt) === Date.parse(home.codeExpiresAt) ? invitation.code : '';
  const date = codeAvailable ? new Date(home.codeExpiresAt).toLocaleString('es-CO') : '';
  const person = (entry) => html`<span class="household-person">${avatarMarkup(entry.avatar, { size: 42, label: `Avatar de ${entry.name}` })}
    <span><b>${entry.name}</b>${entry.role ? html`<small>${roles[entry.role]}${entry.active ? '' : ' · Inactivo'}</small>` : ''}</span></span>`;
  return html`
    <section class="panel household-panel" aria-label="Hogar compartido">
      <div class="household-head"><div><h2>${home.name || 'Tu hogar'}</h2>
        <p class="sub">${home.id ? 'Hogar compartido' : home.inactive ? 'Tu membresía está desactivada.'
          : home.archived ? 'Recupera tu hogar anterior antes de solicitar acceso a otro.'
            : 'Crea un hogar o solicita unirte con un código.'}</p></div>
        ${home.id ? html`<button class="btn btn-ghost btn-sm" type="button" data-home-action="leave">Salir del hogar</button>` : ''}</div>
      ${home.id ? html`<h3>Integrantes con cuenta</h3><ul class="household-list">
        ${home.members.map((member) => html`<li>${person(member)}
          ${member.id !== app.user.id && member.role !== 'owner' && (home.role === 'owner' || (manager && member.role === 'member'))
            ? html`<div class="actions">
                ${home.role === 'owner' ? html`<button class="btn btn-ghost btn-sm" type="button" data-home-action="${member.role === 'admin' ? 'demote' : 'promote'}" data-id="${member.id}">${member.role === 'admin' ? 'Hacer integrante' : 'Hacer administrador'}</button>` : ''}
                <button class="btn btn-ghost btn-sm danger" type="button" data-home-action="remove" data-id="${member.id}" aria-label="Quitar a ${member.name}">Quitar</button>
              </div>` : ''}</li>`)}</ul>` : ''}
      ${!home.id && !home.inactive
        ? home.archived ? html`<button class="btn btn-primary" type="button" data-home-action="restore">Recuperar mi hogar anterior</button>`
          : html`<form class="household-form" data-home-form="create"><label for="household-name">Nombre del hogar</label>
              <div class="actions"><input class="input" id="household-name" name="value" maxlength="100" required><button class="btn btn-primary" type="submit">Crear hogar</button></div></form>`
        : ''}
      ${home.requestStatus === 'pending'
        ? html`<div class="household-row"><p>Solicitud enviada. Un administrador debe revisarla.</p><button class="btn btn-ghost btn-sm" type="button" data-home-action="cancel">Cancelar solicitud</button></div>`
        : home.canRequest ? html`<form class="household-form" data-home-form="join"><label for="household-code">Código de invitación</label>
              <div class="actions"><input class="input mono" id="household-code" name="value" maxlength="32" minlength="32" pattern="[A-Fa-f0-9]{32}" autocomplete="off" spellcheck="false" required>
              <button class="btn btn-ghost" type="submit">Solicitar acceso</button></div>
              ${home.requestStatus === 'rejected' ? html`<p class="sub">La solicitud anterior fue rechazada.</p>` : ''}
              ${home.id ? html`<p class="sub">Si aprueban tu solicitud, tu hogar actual quedará guardado. Podrás recuperarlo después de salir del nuevo hogar.</p>` : ''}</form>` : ''}
      ${manager ? html`
        <div class="household-row"><div><h3>Invitar con un código</h3><p class="sub">${codeAvailable ? `Vence el ${date}` : 'Válido por 24 horas y para una sola solicitud.'}</p></div>
          <button class="btn btn-primary btn-sm" type="button" data-home-action="code">${codeAvailable ? 'Renovar código' : 'Generar código'}</button></div>
        ${code ? html`<div class="actions household-code"><input class="input mono" aria-label="Código generado" value="${code}" readonly data-invite-code>
          <button class="btn btn-ghost" type="button" data-home-action="copy">Copiar código</button></div>` : ''}
        <h3>Solicitudes pendientes</h3>
        ${home.requests.length ? html`<ul class="household-list">${home.requests.map((request) => html`<li>${person(request)}
          <div class="actions"><button class="btn btn-primary btn-sm" type="button" data-home-action="accept" data-id="${request.id}">Aceptar</button>
          <button class="btn btn-ghost btn-sm" type="button" data-home-action="reject" data-id="${request.id}">Rechazar</button></div></li>`)}</ul>` : html`<p class="sub">No hay solicitudes pendientes.</p>`}
      ` : ''}
    </section>`;
}
