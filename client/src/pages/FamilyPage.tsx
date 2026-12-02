import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Avatar } from '../components/Avatar';
import { AvatarEditor } from '../components/AvatarEditor';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { FamilyActivity } from '../components/FamilyActivity';
import { HouseholdBudgetPanel } from '../components/HouseholdBudgetPanel';
import { HouseholdSettlementPanel } from '../components/HouseholdSettlementPanel';
import { RecurringExpensesPanel } from '../components/RecurringExpensesPanel';
import { useAuth } from '../contexts/AuthContext';
import { useApi } from '../hooks/useApi';
import { assignmentTotals } from '../legacy/pages/family-data.mjs';
import { money, periodQuery, periodRange } from '../lib';
import { accent } from '../finance';
import type { FamilyMovement, Household, HouseholdSettlement, Member, MonthlyTotal, RecurringExpense, Summary } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';

const roles = { owner: 'Titular', admin: 'Administrador', member: 'Integrante' };
const pickAvatar = (...candidates: unknown[]) => candidates.find((value) => value
  && (typeof value !== 'object' || Object.keys(value).length > 0));

export function FamilyPage() {
  const { sharedHouseholds, householdId } = useAuth();
  return <>
    <div className="page-head"><div><h1>Familia</h1></div></div>
    {sharedHouseholds ? <SharedFamily key={householdId ?? 'no-household'} /> : <section className="panel"><p className="sub">Los hogares compartidos están disponibles con Supabase.</p></section>}
  </>;
}

function SharedFamily() {
  const { user, householdId, householdRole, members, period, cutoffDay, refresh, revision, currency, categories, settings } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const overview = useApi((signal) => api.get<Household>('/api/household', undefined, { signal }), [householdId, revision]);
  const activity = useApi((signal) => householdId
    ? api.get<{ movements: FamilyMovement[]; period?: MonthlyTotal; settlement?: HouseholdSettlement }>('/api/reports/family', { ...periodQuery(period!), householdId }, { signal })
    : Promise.resolve({ movements: [] as FamilyMovement[], period: undefined, settlement: undefined }), [householdId, period?.year, period?.month, revision]);
  const budget = useApi((signal) => householdId
    ? api.get<Summary>('/api/reports/summary', { ...periodQuery(period!), visibility: 'shared', householdId }, { signal })
    : Promise.resolve(null), [householdId, period?.year, period?.month, revision]);
  const recurring = useApi((signal) => householdId
    ? api.get<{ period: MonthlyTotal; recurring: RecurringExpense[] }>('/api/household/recurring', periodQuery(period!), { signal })
    : Promise.resolve(null), [householdId, period?.year, period?.month, revision]);
  const [editor, setEditor] = useState<Member | 'new' | null>(null);
  const [linking, setLinking] = useState<Member | null>(null);
  const [avatar, setAvatar] = useState<Member | null>(null);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (operation: () => Promise<unknown>, done?: () => void) => {
    setError('');
    setBusy(true);
    try {
      await operation();
      done?.();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo completar la operación.');
    } finally {
      setBusy(false);
    }
  };
  const home = overview.data;
  const homeChanged = Boolean(home && (home.id !== householdId || home.role !== householdRole));
  useEffect(() => {
    if (!homeChanged) return;
    void refresh().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar el hogar activo.');
    });
  }, [homeChanged, refresh]);
  if (overview.error) return <ErrorView message={overview.error} />;
  if (homeChanged) return error ? <ErrorView message={error} onRetry={() => void run(refresh)} /> : <Loading />;
  if (!home) return <Loading />;
  const manager = home.role === 'owner' || home.role === 'admin';
  const accounts = new Map(home.members.map((account) => [account.id, account]));
  const profiles = new Map(members.filter((entry) => entry.accountId).map((entry) => [entry.accountId, entry]));
  const people = [...home.members.map((account) => ({ account, profile: profiles.get(account.id) })),
    ...members.filter((profile) => !profile.accountId || !accounts.has(profile.accountId)).map((profile) => ({ account: undefined, profile }))];
  const linkCandidates = home.members.filter((account) => account.active && profiles.get(account.id)?.accountGenerated);
  const movements = activity.data?.movements ?? [];
  const codeAvailable = Boolean(home.activeInvite && Date.parse(home.activeInvite.expiresAt) > Date.now());
  const code = codeAvailable ? home.activeInvite?.code ?? '' : '';
  const inviteCode = new URLSearchParams(location.search).get('invite')?.trim().toUpperCase() ?? '';
  const inviteLink = code ? `${window.location.origin}/familia?invite=${code}` : '';
  const invitePrompt = /^[A-HJ-NP-Z2-9]{8,10}$/.test(inviteCode) && home.canRequest && home.requestStatus !== 'pending';
  const assignments = assignmentTotals(movements);
  const totalSpent = [...assignments.values()].reduce((sum, assignment) => sum + assignment.spent, 0);
  const stats = (spent: number, count: number) => {
    const share = totalSpent ? Math.round(spent * 100 / totalSpent) : 0;
    return <><div className="m-amt">{spent ? money(spent / 100, currency) : '—'}</div><div className="m-sub">{count} gasto(s) · {share}% del total</div><div className="track"><i style={{ width: `${share}%` }} /></div></>;
  };
  const unassigned = assignments.get('unassigned');
  const refreshFinancialFamily = async () => {
    await refresh();
    await Promise.all([activity.reload(), budget.reload(), recurring.reload()]);
  };
  const saveProfile = (data: FormData) => run(() => editor === 'new'
    ? api.post('/api/members', Object.fromEntries(data))
    : api.put(`/api/members/${editor?.id ?? ''}`, Object.fromEntries(data)), () => setEditor(null));

  const submitHome = (event: FormEvent<HTMLFormElement>, join: boolean) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    void run(() => api.post(join ? '/api/household/requests' : '/api/household', data));
  };

  const copy = async (value: string, kind: 'code' | 'link') => {
    try { await navigator.clipboard.writeText(value); setCopied(kind); }
    catch { setError(`Selecciona y copia ${kind === 'link' ? 'el enlace' : 'el código'} de invitación.`); }
  };

  const requestInvite = () => void run(
    () => api.post('/api/household/requests', { code: inviteCode }),
    () => navigate('/familia', { replace: true })
  );

  const requestToJoin = home.requestStatus === 'pending'
    ? <div className="household-row"><p>Solicitud enviada. Un administrador debe revisarla.</p><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => api.del('/api/household/requests'))}>Cancelar solicitud</button></div>
    : home.canRequest && <form className="household-form" onSubmit={(event) => submitHome(event, true)}>
      <label htmlFor="invite-code">Código de invitación</label>
      <div className="actions"><input className="input mono" id="invite-code" name="code" pattern="[A-Fa-f0-9]{32}" minLength={32} maxLength={32} autoComplete="off" spellCheck={false} required />
        <button className="btn btn-ghost" disabled={busy}>Solicitar acceso</button></div>
      {home.requestStatus === 'rejected' && <p className="sub">La solicitud anterior fue rechazada.</p>}
      {home.id && <p className="sub">Si aprueban tu solicitud, tu hogar actual quedará guardado. Podrás recuperarlo después de salir del nuevo hogar.</p>}
    </form>;

  if (!home.id) return <section className="panel household-panel">
    <div className="household-head"><div><h2>Tu hogar</h2><p className="sub">{home.inactive ? 'Tu membresía está desactivada.' : home.archived ? 'Recupera tu hogar anterior antes de solicitar acceso a otro.' : 'Crea un hogar o solicita unirte con un código.'}</p></div></div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {!home.inactive && home.archived && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(() => api.post('/api/household/restore'))}>Recuperar mi hogar anterior</button>}
    {!home.archived && !home.inactive && <form className="household-form" onSubmit={(event) => submitHome(event, false)}>
      <label htmlFor="household-name">Nombre del hogar</label><div className="actions"><input id="household-name" className="input" name="name" maxLength={100} required /><button className="btn btn-primary" disabled={busy}>Crear hogar</button></div>
    </form>}
    {requestToJoin}
  </section>;

  const id = home.id;
  return <>
    {invitePrompt && <section className="panel household-panel" role="status">
      <h2>Te invitaron a unirte a un hogar</h2>
      <p className="sub">Enviarás una solicitud para que un administrador la revise. Si tienes un hogar personal, se conservará archivado y podrás recuperarlo al salir del nuevo hogar.</p>
      <div className="actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={requestInvite}>Enviar solicitud ahora</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => navigate('/familia', { replace: true })}>Ahora no</button></div>
    </section>}
    <section className="panel household-panel" aria-label="Hogar compartido">
      <div className="household-head"><div><h2>{home.name || 'Tu hogar'}</h2><p className="sub">Hogar compartido</p></div>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => {
          if (window.confirm('¿Salir de este hogar? Tus movimientos se conservarán.')) void run(() => api.del('/api/household/membership', { householdId: id }));
        }}>Salir del hogar</button>
      </div>
      <div className="household-head"><h3>Integrantes del hogar</h3>{manager && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => { setError(''); setEditor('new'); }}><Icon name="plus" />Añadir integrante sin cuenta</button>}</div>
      {!editor && !linking && error && <p className="form-error" role="alert">{error}</p>}
      <div className="members member-grid">
        {people.map(({ account, profile }) => {
          const name = account?.name ?? profile?.accountName ?? profile?.name ?? 'Integrante';
          const total = profile ? assignments.get(profile.id) : undefined;
          const avatarValue = account
            ? pickAvatar(account.avatar, profile?.avatar)
            : pickAvatar(profile?.avatar);
          const portrait = <Avatar value={avatarValue} name={name} size={76} color={profile?.color} showDefault />;
          const canEditAvatar = Boolean(profile && ((!profile.accountId && manager) || account?.id === user?.id));
          return <article className="member" key={account ? `account:${account.id}` : profile?.id} style={accent(profile?.color ?? '#4fd1a5')}>
            {manager && profile && !profile.accountId && <div className="m-actions">
              <button type="button" className="btn btn-icon danger" disabled={busy} aria-label={`Eliminar integrante ${name}`} onClick={() => {
                if (window.confirm('¿Eliminar este integrante? Sus movimientos se conservarán.')) void run(() => api.del(`/api/members/${profile.id}`));
              }}><Icon name="trash" /></button>
            </div>}
            {canEditAvatar && profile ? <button type="button" className="m-ava member-avatar-trigger" aria-label={`Personalizar avatar de ${name}`} onClick={() => setAvatar(profile)}>{portrait}</button>
              : <div className="m-ava">{portrait}</div>}
            <h3>{name}</h3><span className="role">{account ? roles[account.role] + (account.active ? '' : ' · Inactivo') : profile?.accountId ? 'Cuenta anterior' : profile?.role}</span>
            {account && profile && profile.name !== name && <span className="sub">Perfil de asignación: {profile.name}</span>}
            {manager && profile && <><button type="button" className="member-edit-link" aria-label={`Editar datos de ${name}`} onClick={() => { setError(''); setEditor(profile); }}>Editar datos</button>
              {!profile.accountId && linkCandidates.length > 0 && <button type="button" className="member-edit-link" aria-label={`Vincular cuenta a ${name}`} onClick={() => { setError(''); setLinking(profile); }}>Vincular cuenta</button>}</>}
            {profile && stats(total?.spent ?? 0, total?.count ?? 0)}
            {home.role === 'owner' && account && account.active && account.id !== user?.id && <button type="button" className="member-edit-link" disabled={busy} onClick={() => {
              if (window.confirm(`¿Transferir la titularidad del hogar a ${name}? Seguirás como administrador.`)) {
                void run(() => api.post('/api/household/ownership', { householdId: id, newOwnerId: account.id }));
              }
            }}>Transferir titularidad</button>}
            {manager && account && account.id !== user?.id && account.role !== 'owner' && (home.role === 'owner' || account.role === 'member') && <div className="actions">
              {home.role === 'owner' && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => api.patch(`/api/admin/users/${account.id}`, { householdId: id, role: account.role === 'admin' ? 'user' : 'admin' }))}>{account.role === 'admin' ? 'Hacer integrante' : 'Hacer administrador'}</button>}
              <button type="button" className="btn btn-ghost btn-sm danger" disabled={busy} onClick={() => {
                if (window.confirm(`¿Retirar a ${name} del hogar?`)) void run(() => api.del(`/api/admin/users/${account.id}`, { householdId: id }));
              }}>Quitar</button>
            </div>}
          </article>;
        })}
        {unassigned && <article className="member" style={accent('#94a3b8')}><h3>Sin asignar</h3>{stats(unassigned.spent, unassigned.count)}</article>}
      </div>
      {requestToJoin}
      {manager && <>
        <div className="household-row"><div><h3>Invitar con un código</h3><p className="sub">{codeAvailable ? `Vence el ${new Date(home.activeInvite!.expiresAt).toLocaleString('es-CO')} · ${home.activeInvite!.uses}/${home.activeInvite!.maxUses} solicitudes usadas.` : 'Válido por 48 horas y hasta 25 solicitudes.'}</p></div>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(async () => {
            await api.post('/api/household/code', {});
            setCopied(null);
          })}>{codeAvailable ? 'Renovar código' : 'Generar código'}</button>
        </div>
        {code && <div className="actions household-code"><input className="input mono" aria-label="Código generado" value={code} readOnly onFocus={(event) => event.currentTarget.select()} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(code, 'code')}>{copied === 'code' ? 'Copiado' : 'Copiar código'}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy(inviteLink, 'link')}>{copied === 'link' ? 'Enlace copiado' : 'Copiar enlace de invitación'}</button>
          <button type="button" className="btn btn-ghost btn-sm danger" disabled={busy} onClick={() => {
            if (window.confirm('¿Revocar este enlace? Ya no aceptará nuevas solicitudes.')) void run(() => api.del('/api/household/code'));
          }}>Revocar</button></div>}
        <h3>Solicitudes pendientes</h3>
        {home.requests.length ? <ul className="household-list">{home.requests.map((request) => <li key={request.id}>
          <span className="household-person"><Avatar name={request.name} value={request.avatar} size={42} showDefault /><span><b>{request.name}</b></span></span><div className="actions">
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(() => api.post(`/api/household/requests/${request.id}`, { accept: true }))}>Aceptar</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => api.post(`/api/household/requests/${request.id}`, { accept: false }))}>Rechazar</button>
        </div></li>)}</ul> : <p className="sub">No hay solicitudes pendientes.</p>}
      </>}
    </section>
    {budget.data && settings && <HouseholdBudgetPanel summary={budget.data} settings={settings} canEdit={home.role === 'owner' || home.role === 'admin'}
      onSaved={refreshFinancialFamily} />}
    {budget.error && <ErrorView message={budget.error} />}
    {activity.data?.settlement && <HouseholdSettlementPanel settlement={activity.data.settlement} currency={currency} canEdit={manager} onSaved={refreshFinancialFamily} />}
    {recurring.data && <RecurringExpensesPanel recurring={recurring.data.recurring} categories={categories} members={members} currency={currency}
      period={recurring.data.period} canEdit={manager} onChanged={refreshFinancialFamily} />}
    {recurring.error && <ErrorView message={recurring.error} />}
    {activity.error ? <ErrorView message={activity.error} /> : activity.data
      ? <FamilyActivity movements={movements} range={activity.data.period ?? periodRange(period!, { cutoffDay })} categories={categories} currency={currency}
        refresh={refreshFinancialFamily} /> : <Loading />}
    {avatar && <AvatarEditor name={accounts.get(avatar.accountId ?? '')?.name ?? avatar.name} avatar={avatar.accountId === user?.id ? pickAvatar(user?.avatar, avatar.avatar) : avatar.avatar} color={avatar.color} onClose={() => setAvatar(null)}
      save={async (value) => {
        await api.patch(avatar.accountId === user?.id ? '/api/auth/me/avatar' : `/api/members/${avatar.id}/avatar`, value);
        await refresh();
      }} />}
    {editor && <MemberEditor member={editor === 'new' ? undefined : editor} busy={busy} error={error} close={() => { setError(''); setEditor(null); }} save={saveProfile} />}
    {linking && <Dialog title="Vincular cuenta" busy={busy} onClose={() => { setError(''); setLinking(null); }}>
      <p className="msg">Selecciona la cuenta de la misma persona que el perfil «{linking.name}». Se conservarán los movimientos asignados al perfil y a la cuenta.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <form onSubmit={(event) => {
        event.preventDefault();
        const accountId = new FormData(event.currentTarget).get('accountId');
        void run(() => api.put(`/api/members/${linking.id}/account`, { accountId, householdId: id }), () => setLinking(null));
      }}>
        <label className="field">Cuenta<select className="select" name="accountId" required><option value="">Elige una cuenta</option>{linkCandidates.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setError(''); setLinking(null); }}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Vincular</button></div>
      </form>
    </Dialog>}
  </>;
}

function MemberEditor({ member, close, save, busy, error }: {
  member?: Member; close: () => void; save: (data: FormData) => Promise<void>; busy: boolean; error: string;
}) {
  const title = member ? 'Editar integrante' : 'Nuevo integrante';
  return <Dialog title={title} busy={busy} onClose={close}>
    <form onSubmit={(event) => { event.preventDefault(); void save(new FormData(event.currentTarget)); }}>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-grid">
        <label className="field">Nombre<input className="input" name="name" defaultValue={member?.name} required maxLength={60} /></label>
        <label className="field">Rol<input className="input" name="role" defaultValue={member?.role ?? 'Adulto'} required maxLength={30} /></label>
        <label className="field">Emoji<input className="input" name="emoji" defaultValue={member?.emoji ?? '👤'} required maxLength={12} /></label>
        <label className="field">Color<input className="input" name="color" type="color" defaultValue={member?.color ?? '#4fd1a5'} required /></label>
      </div>
      <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Guardar integrante</button></div>
    </form>
  </Dialog>; 
}
