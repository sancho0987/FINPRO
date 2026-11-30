import { useState } from 'react';
import { api } from '../api';
import { useApi } from '../hooks/useApi';
import { Error, Loading } from './DashboardPage';

type UserRow = { id: string; name: string; email: string; role: string; createdAt?: string };
type AdminStats = { users: number; transactions: number; households?: number };
type UsersResponse = { items: UserRow[]; total: number };

export function UsersPage() {
  const [page, setPage] = useState(1);
  const users = useApi((signal) => api.get<UsersResponse>('/api/admin/users', { page, limit: 20 }, { signal }), [page]);
  const stats = useApi((signal) => api.get<{ stats: AdminStats }>('/api/admin/stats', undefined, { signal }), []);
  const changeRole = async (user: UserRow, role: string) => {
    await api.patch(`/api/admin/users/${user.id}`, { role });
    users.reload();
  };
  if (users.loading || stats.loading) return <Loading />;
  if (users.error || stats.error) return <Error message={users.error || stats.error} />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Usuarios</h1>
          <p>Administración de cuentas.</p>
        </div>
      </div>
      <div className="grid-3 mb">
        <section className="kpi">
          <dt>Usuarios</dt>
          <dd>{stats.data!.stats.users}</dd>
        </section>
        <section className="kpi">
          <dt>Movimientos</dt>
          <dd>{stats.data!.stats.transactions}</dd>
        </section>
        <section className="kpi">
          <dt>Hogares</dt>
          <dd>{stats.data!.stats.households ?? '—'}</dd>
        </section>
      </div>
      <section className="panel">
        <table className="table stack-m">
          <thead>
            <tr>
              <th>Usuario</th>
              <th>Correo</th>
              <th>Rol</th>
            </tr>
          </thead>
          <tbody>
            {users.data!.items.map((user) => (
              <tr key={user.id}>
                <td data-label="Usuario">{user.name}</td>
                <td data-label="Correo">{user.email}</td>
                <td data-label="Rol">
                  <select className="select" value={user.role} onChange={(event) => changeRole(user, event.target.value)}>
                    <option value="user">Usuario</option>
                    <option value="admin">Administrador</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="pager">
          <button className="btn btn-sm btn-ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Anterior
          </button>
          <span>Página {page}</span>
          <button className="btn btn-sm btn-ghost" disabled={users.data!.items.length < 20} onClick={() => setPage(page + 1)}>
            Siguiente
          </button>
        </div>
      </section>
    </>
  );
}
