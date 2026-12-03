import { useEffect, useState } from 'react';
import { api } from '../api';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { Dialog } from '../components/Dialog';
import { useAuth } from '../contexts/AuthContext';
import { useApi } from '../hooks/useApi';
import { dateLabel } from '../lib';
import { Error as ErrorView, Loading } from './DashboardPage';

type UserRow = { id: string; name: string; email: string; role: string; isOwner?: boolean; isActive: boolean; createdAt: string; txCount: number; avatar?: unknown };
type UserList = { items: UserRow[]; total: number; page: number; pages: number; canManageAdmins?: boolean };
type UserStats = { users: number; activeUsers: number; admins: number; newLast7Days: number };
type Action = { kind: 'role' | 'status' | 'delete'; user: UserRow; role?: string };

export function UsersPage() {
  const { householdId, user } = useAuth();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [action, setAction] = useState<Action>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  const users = useApi((signal) => api.get<UserList>('/api/admin/users', { page, limit: 15, q: query, role, status }, { signal }), [page, householdId, query, role, status]);
  const stats = useApi((signal) => api.get<{ stats: UserStats }>('/api/admin/stats', undefined, { signal }), [householdId]);
  const target = householdId ? { householdId } : undefined;
  const run = async (operation: () => Promise<unknown>, success: string) => {
    setBusy(true); setError(''); setMessage('');
    try { await operation(); setAction(undefined); users.reload(); stats.reload(); setMessage(success); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo completar la acción.'); }
    finally { setBusy(false); }
  };
  const confirm = () => {
    if (!action) return;
    const route = `/api/admin/users/${action.user.id}`;
    if (action.kind === 'role') void run(() => api.patch(route, { ...target, role: action.role }), 'Rol actualizado');
    else if (action.kind === 'status') void run(() => api.patch(route, { ...target, isActive: !action.user.isActive }), 'Estado actualizado');
    else void run(() => api.del(route, target), householdId ? 'Integrante retirado' : 'Usuario eliminado');
  };
  const start = (next: Action) => { setError(''); setAction(next); };
  const counts = stats.data?.stats;
  const list = users.data;
  if (users.error || stats.error) return <ErrorView message={users.error || stats.error} onRetry={() => { users.reload(); stats.reload(); }} />;
  if (!counts || !list) return <Loading />;
  const manageAdmins = list.canManageAdmins ?? true;
  const title = action?.kind === 'role' ? 'Cambiar rol' : action?.kind === 'status' ? (action.user.isActive ? 'Desactivar' : 'Activar') : householdId ? 'Quitar del hogar' : 'Eliminar usuario';

  return <>
    <div className="page-head"><div><h1>Usuarios</h1><p>{householdId ? 'Administra el acceso y los roles del hogar. Los movimientos personales son privados.' : 'Administra las cuentas de FINPRO y controla sus permisos.'}</p></div></div>
    {error && !action && <p className="form-error" role="alert">{error}</p>}{message && <p className="form-ok" role="status">{message}</p>}
    <dl className="kpis"><div className="kpi"><dt>Usuarios</dt><dd>{counts.users}</dd></div><div className="kpi"><dt>Activos</dt><dd>{counts.activeUsers}</dd></div>
      <div className="kpi"><dt>Administradores</dt><dd>{counts.admins}</dd></div><div className="kpi"><dt>{householdId ? 'Ingresos al hogar (7 días)' : 'Nuevos (7 días)'}</dt><dd>{counts.newLast7Days}</dd></div></dl>
    <section className="panel">
      <form className="toolbar user-filters" role="search" onSubmit={(event) => { event.preventDefault(); setPage(1); setQuery(search.trim()); }}>
        <div className="search"><Icon name="search" /><input className="input" type="search" placeholder="Buscar por nombre o correo" aria-label="Buscar usuarios" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
        <select className="select" aria-label="Rol" value={role} onChange={(event) => { setRole(event.target.value); setPage(1); }}><option value="">Todos los roles</option><option value="admin">Administradores</option><option value="user">Usuarios</option></select>
        <select className="select" aria-label="Estado" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">Todos los estados</option><option value="active">Activos</option><option value="inactive">Desactivados</option></select>
      </form>
      {list.items.length ? <><div className="table-wrap" tabIndex={0} role="region" aria-label="Tabla de usuarios"><table className="table stack-m"><thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th><th>Registro</th><th className="r">Movimientos</th><th><span className="sr-only">Acciones</span></th></tr></thead>
        <tbody>{list.items.map((entry) => {
          const isMe = entry.id === user?.id;
          const canManage = !isMe && !entry.isOwner && (manageAdmins || entry.role === 'user');
          return <tr key={entry.id}>
            <td className="full"><div className="cellflex"><Avatar value={entry.avatar} name={entry.name} showDefault /><div><div>{entry.name}{isMe && <> <span className="pill ok">Tú</span></>}</div><div className="faint account-email">{entry.email}</div></div></div></td>
            <td data-label="Rol">{canManage ? <select className="select inline-select" aria-label={`Rol de ${entry.name}`} value={entry.role} disabled={busy} onChange={(event) => start({ kind: 'role', user: entry, role: event.target.value })}><option value="user">Usuario</option>{manageAdmins && <option value="admin">Administrador</option>}</select>
              : <span className={`pill ${entry.isOwner ? 'info' : ''}`}>{entry.isOwner ? 'Titular' : entry.role === 'admin' ? 'Administrador' : 'Usuario'}</span>}</td>
            <td data-label="Estado"><span className={`pill ${entry.isActive ? 'ok' : 'bad'}`}>{entry.isActive ? 'Activo' : 'Desactivado'}</span></td>
            <td className="sub" data-label="Registro">{entry.createdAt ? dateLabel(entry.createdAt) : '—'}</td><td className="r mono sub" data-label="Movimientos">{entry.txCount ?? 0}</td>
            <td className="full"><div className="row-actions">
              <button type="button" className="btn btn-icon" disabled={busy} aria-label={`Enviar enlace de recuperación a ${entry.name}`} onClick={() => void run(() => api.post(`/api/admin/users/${entry.id}/send-reset`, target), 'Enlace enviado')}><Icon name="key" /></button>
              {canManage && <><button type="button" className={`btn btn-sm ${entry.isActive ? 'btn-ghost' : 'btn-primary'}`} disabled={busy} onClick={() => start({ kind: 'status', user: entry })}>{entry.isActive ? 'Desactivar' : 'Activar'}</button>
                <button type="button" className="btn btn-icon danger" disabled={busy} aria-label={`${householdId ? 'Quitar del hogar a' : 'Eliminar a'} ${entry.name}`} onClick={() => start({ kind: 'delete', user: entry })}><Icon name="trash" /></button></>}
            </div></td>
          </tr>;
        })}</tbody></table></div>
        <div className="pager"><span>{list.total} usuario(s) · Página {page} de {list.pages}</span><div className="btns"><button type="button" className="btn btn-sm btn-ghost" disabled={page === 1 || users.loading} onClick={() => setPage(page - 1)}>Anterior</button><button type="button" className="btn btn-sm btn-ghost" disabled={page >= list.pages || users.loading} onClick={() => setPage(page + 1)}>Siguiente</button></div></div>
      </> : <div className="empty"><div className="em">🔎</div><h3>Sin resultados</h3><p>No hay usuarios con esos filtros.</p></div>}
    </section>
    {action && <Dialog title={title} busy={busy} onClose={() => { setAction(undefined); setError(''); }}>
      <p>{action.kind === 'role' ? `${action.user.name} pasará a ser ${action.role === 'admin' ? 'administrador' : 'usuario'}.`
        : action.kind === 'status' ? `¿${action.user.isActive ? 'Desactivar' : 'Activar'} a ${action.user.name}?`
          : householdId ? `${action.user.name} perderá el acceso al hogar. Su cuenta y el historial se conservan.` : `Se eliminará la cuenta de ${action.user.name}. Esta acción no se puede deshacer.`}</p>
      {error && <p className="form-error" role="alert">{error}</p>}<div className="modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setAction(undefined); setError(''); }}>Cancelar</button><button type="button" className={`btn ${action.kind === 'role' ? 'btn-primary' : 'btn-danger'}`} disabled={busy} onClick={confirm}>{title}</button></div>
    </Dialog>}
  </>; 
}
