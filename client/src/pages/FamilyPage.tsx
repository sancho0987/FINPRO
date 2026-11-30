import { FormEvent, useState } from 'react';
import type * as React from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { money, periodQuery } from '../lib';
import { useApi } from '../hooks/useApi';
import type { Summary } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';

export function FamilyPage() {
  const { period, settings, members, refresh, householdRole } = useAuth();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<(typeof members)[number] | null>(null);
  const [error, setError] = useState('');
  const canEdit = !householdRole || householdRole === 'owner' || householdRole === 'admin';
  const summary = useApi((signal) => api.get<Summary>('/api/reports/summary', periodQuery(period!), { signal }), [period?.year, period?.month]);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    setError('');
    try {
      const body = { name: f.get('name'), role: f.get('role'), emoji: f.get('emoji'), color: f.get('color') };
      if (editing) await api.put(`/api/members/${editing.id}`, body);
      else await api.post('/api/members', body);
      setAdding(false);
      setEditing(null);
      refresh();
      summary.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el miembro.');
    }
  };
  const remove = async (id: string) => {
    if (confirm('¿Eliminar este miembro? Sus movimientos se conservarán.')) {
      await api.del(`/api/members/${id}`);
      refresh();
      summary.reload();
    }
  };
  if (summary.loading) return <Loading />;
  if (summary.error) return <ErrorView message={summary.error} />;
  const totals = new Map((summary.data!.byMember ?? []).map((x) => [x.id, x.spent]));
  const unassigned = summary.data!.unassigned;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Familia</h1>
          <p>Distribuye los movimientos entre las personas de tu hogar.</p>
        </div>
        {canEdit && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            ＋ Agregar miembro
          </button>
        )}
      </div>
      <div className="member-grid">
        {members.map((member) => (
          <section className="member" key={member.id}>
            <span className="m-ava" style={{ '--c': member.color } as React.CSSProperties}>
              {member.emoji}
            </span>
            <b>{member.name}</b>
            <span className="role">{member.role}</span>
            <span className="m-amt">{money(totals.get(member.id) ?? 0, settings!.currency)}</span>
            <span className="m-sub">Gastado en el período</span>
            {canEdit && (
              <div className="row-actions">
                <button className="btn btn-icon" onClick={() => setEditing(member)} aria-label="Editar">
                  ✎
                </button>
                <button className="btn btn-icon danger" onClick={() => remove(member.id)} aria-label="Eliminar">
                  ×
                </button>
              </div>
            )}
          </section>
        ))}
        {unassigned?.count ? (
          <section className="member">
            <span className="m-ava">👥</span>
            <b>Sin asignar</b>
            <span className="role">Gastos sin miembro</span>
            <span className="m-amt">{money(unassigned.spent, settings!.currency)}</span>
            <span className="m-sub">{unassigned.count} gasto(s)</span>
          </section>
        ) : null}
      </div>
      {(adding || editing) && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div className="panel-head">
              <h2>{editing ? 'Editar miembro' : 'Nuevo miembro'}</h2>
              <button
                className="btn btn-icon"
                onClick={() => {
                  setAdding(false);
                  setEditing(null);
                }}
              >
                ×
              </button>
            </div>
            <form onSubmit={save}>
              <div className="form-grid">
                {error && <p className="form-error full">{error}</p>}
                <div className="field">
                  <label>Nombre</label>
                  <input className="input" name="name" defaultValue={editing?.name} required maxLength={60} />
                </div>
                <div className="field">
                  <label>Rol</label>
                  <input className="input" name="role" defaultValue={editing?.role ?? 'Adulto'} required />
                </div>
                <div className="field">
                  <label>Emoji</label>
                  <input className="input" name="emoji" defaultValue={editing?.emoji ?? '👤'} required />
                </div>
                <div className="field">
                  <label>Color</label>
                  <input className="input" name="color" type="color" defaultValue={editing?.color ?? '#4fd1a5'} required />
                </div>
              </div>
              <div className="actions" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
                <button className="btn btn-primary">Guardar</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
