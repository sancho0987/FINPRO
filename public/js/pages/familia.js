import { api } from '../api.js';
import { html, raw, setHtml, $, $$, money } from '../utils.js';
import { icon } from '../icons.js';
import { app, canManageHousehold, notifyChange, periodFor, showFinancialScope } from '../store.js';
import { mountFamilyDashboard } from './family-dashboard.js';
import { assignmentTotals } from './family-data.mjs';
import { openMemberModal, deleteMember, linkMemberProfile } from '../forms.js';
import { avatarMarkup } from '../components/avatar.js';
import { editMemberAvatar } from '../components/avatar-editor.js';
import { confirmDialog, toast } from '../ui.js';

const roles = { owner: 'Titular', admin: 'Administrador', member: 'Integrante' };
let invitation = null;
let filterScope;
let dashboardFilters = {};

export async function render({ root, isCurrent, signal }) {
  showFinancialScope(root, 'shared');
  if (!app.sharedHouseholds) {
    setHtml(root, html`<div class="page-head"><div><h1>Familia</h1></div></div>
      <section class="panel"><p class="sub">Los hogares compartidos están disponibles con Supabase.</p></section>`);
    return;
  }
  const canManage = canManageHousehold();
  const [overview, summary, assignmentMembers] = await Promise.allSettled([
    api.get('/api/household', undefined, { signal }),
    app.householdId ? api.get('/api/reports/family', { ...periodFor('shared'), householdId: app.householdId }, { signal }) : null,
    app.householdId ? api.get('/api/members', { householdId: app.householdId }, { signal }) : null,
  ]);
  if (!isCurrent()) return;
  const home = overview.value;
  if (home && (home.id !== app.householdId || home.role !== app.householdRole)) {
    notifyChange(true);
    return;
  }
  const s = summary.value;
  if (assignmentMembers.value) app.members = assignmentMembers.value.members;
  root.addEventListener('click', (e) => {
    if (!canManage || !home) return;
    if (e.target.closest('[data-add-member]')) return openMemberModal();
    const link = e.target.closest('[data-link-profile]');
    if (link) {
      const profile = app.members.find((m) => m.id === link.dataset.linkProfile);
      const accountProfiles = new Map(app.members.filter((m) => m.accountId).map((m) => [m.accountId, m]));
      const candidates = [...accountProfiles.values()].filter((m) => m.assignable && m.accountGenerated)
        .map((m) => ({ id: m.accountId, name: m.accountName || m.name }));
      if (profile && candidates.length) return linkMemberProfile(profile, candidates, home.id);
      return;
    }
    const avatar = e.target.closest('[data-avatar]'); if (avatar) { const member = app.members.find((m) => String(m.id) === avatar.dataset.avatar); if (member) editMemberAvatar(member); return; }
    const ed = e.target.closest('[data-edit]'); if (ed) return openMemberModal(app.members.find((m) => String(m.id) === ed.dataset.edit));
    const del = e.target.closest('[data-del]'); if (del) return deleteMember(app.members.find((m) => String(m.id) === del.dataset.del));
  });
  const hasOverviewPanel = Boolean(home) || overview.status === 'rejected';
  const mountOverview = () => {
    const panel = $('[data-household]', root);
    if (home) return mountHousehold(panel, home, isCurrent, s?.movements ?? []);
    if (overview.status === 'rejected') {
      setHtml(panel, unavailablePanel('Hogar compartido', overview.reason));
      panel.addEventListener('household-changed', () => { if (isCurrent()) notifyChange(true); }, { once: true });
    }
  };
  if (!s) {
    setHtml(root, html`<div class="page-head"><div><h1>Familia</h1></div></div>
      ${hasOverviewPanel ? html`<div data-household></div>` : ''}
      ${summary.status === 'rejected' ? unavailablePanel('Resumen familiar', summary.reason) : ''}`);
    mountOverview();
    return;
  }
  setHtml(root, html`
    <div class="page-head"><div><h1>Familia</h1></div></div>
    ${hasOverviewPanel ? html`<div data-household></div>` : ''}
    <div data-family-dashboard></div>`);

  mountOverview();
  const scope = `${app.user.id}:${app.householdId ?? ''}`;
  if (scope !== filterScope) {
    filterScope = scope;
    dashboardFilters = {};
  }
  mountFamilyDashboard($('[data-family-dashboard]', root), {
    ...s, members: app.sharedHouseholds ? home?.members ?? [] : app.members,
    categories: app.categories, byAuthor: app.sharedHouseholds, filters: dashboardFilters,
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

function assignmentMembersMarkup(home, movements, manager) {
  const assignments = assignmentTotals(movements);
  const total = [...assignments.values()].reduce((sum, entry) => sum + entry.spent, 0);
  const accounts = new Map(home.members.map((account) => [account.id, account]));
  const linked = new Map(app.members.filter((profile) => profile.accountId).map((profile) => [profile.accountId, profile]));
  const people = home.members.map((account) => ({ account, profile: linked.get(account.id) }));
  people.push(...app.members.filter((profile) => !accounts.has(profile.accountId)).map((profile) => ({ profile })));
  const canLink = home.members.some((account) => account.active && linked.get(account.id)?.accountGenerated);
  const dash = ({ spent, count }) => {
    const share = total ? Math.round((spent / total) * 100) : 0;
    return html`<div class="m-amt">${spent ? money(spent / 100) : '—'}</div>
      <div class="m-sub">${count} gasto(s) · ${share}% del total</div>
      <div class="track"><i style="width:${share}%"></i></div>`;
  };
  const unassigned = assignments.get('unassigned');
  return html`<div class="household-head"><h3>Integrantes del hogar</h3>
    ${manager ? html`<button class="btn btn-primary btn-sm" type="button" data-add-member>${raw(icon('plus'))}Añadir integrante sin cuenta</button>` : ''}</div>
    <div class="members">
    ${people.map(({ account, profile }) => {
      const name = account?.name ?? profile.name;
      const role = account ? `${roles[account.role]}${account.active ? '' : ' · Inactivo'}` : profile.accountId ? 'Cuenta anterior' : profile.role;
      const canManageAccount = account && account.id !== app.user.id && account.role !== 'owner'
        && (home.role === 'owner' || (manager && account.role === 'member'));
      return html`<article class="member" style="--c:${profile?.color || '#4fd1a5'}">
        ${manager && profile && !profile.accountId ? html`<div class="m-actions"><button class="btn btn-icon danger" type="button" data-del="${profile.id}" aria-label="Eliminar ${profile.name}">${raw(icon('trash'))}</button></div>` : ''}
        ${manager && profile ? html`<button class="m-ava member-avatar-trigger" type="button" data-avatar="${profile.id}" aria-label="Personalizar avatar de ${name}">${memberAvatar(profile)}</button>`
          : html`<div class="m-ava">${memberAvatar(profile ?? account)}</div>`}
        <h3>${name}</h3><span class="role">${role}</span>
        ${account && profile && profile.name !== name ? html`<span class="sub">Perfil de asignación: ${profile.name}</span>` : ''}
        ${manager && profile ? html`
          <button class="member-edit-link" type="button" data-edit="${profile.id}" aria-label="Editar datos de ${name}">Editar datos</button>
          ${canLink && profile.accountId === null ? html`<button class="member-edit-link" type="button" data-link-profile="${profile.id}">Vincular cuenta</button>` : ''}
        ` : ''}
        ${profile ? dash(assignments.get(profile.id) ?? { spent: 0, count: 0 }) : ''}
        ${canManageAccount ? html`<div class="actions">
          ${home.role === 'owner' ? html`<button class="btn btn-ghost btn-sm" type="button" data-home-action="${account.role === 'admin' ? 'demote' : 'promote'}" data-id="${account.id}">${account.role === 'admin' ? 'Hacer integrante' : 'Hacer administrador'}</button>` : ''}
          <button class="btn btn-ghost btn-sm danger" type="button" data-home-action="remove" data-id="${account.id}" aria-label="Quitar a ${name}">Quitar</button>
        </div>` : ''}
      </article>`;
    })}
    ${unassigned?.count ? html`<article class="member" style="--c:#94a3b8"><h3>Sin asignar</h3>${dash(unassigned)}</article>` : ''}
    </div>`;
}

function mountHousehold(panel, initial, isCurrent, movements) {
  let home = initial;
  let busy = false;
  const paint = () => setHtml(panel, householdMarkup(home, movements));
  paint();

  const onRemoteChange = ({ detail }) => {
    if (!isCurrent()) return;
    if (busy || JSON.stringify(home) === JSON.stringify(detail)) return;
    if (JSON.stringify(home.members) !== JSON.stringify(detail.members)) {
      notifyChange(true);
      return;
    }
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
          homeAction === 'accept' ? 'Solicitud aceptada' : 'Solicitud rechazada', homeAction === 'accept');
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
          return run(() => api.del(`/api/admin/users/${id}`, { householdId }), 'Integrante retirado', true);
        }
      }
    }
  });
}

function householdMarkup(home, movements) {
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
      ${home.id ? assignmentMembersMarkup(home, movements, manager) : ''}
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
