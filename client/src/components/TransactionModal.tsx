import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';
import { today } from '../lib';
import type { Category, Member, Transaction } from '../types';

export function TransactionModal({
  categories,
  members,
  transaction,
  onClose,
  onSaved,
}: {
  categories: Category[];
  members: Member[];
  transaction?: Transaction;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    const f = new FormData(event.currentTarget);
    const body = {
      type: f.get('type'),
      amount: Number(f.get('amount')),
      date: f.get('date'),
      categoryId: f.get('categoryId'),
      memberId: f.get('memberId') || null,
      description: f.get('description'),
      note: f.get('note'),
    };
    try {
      if (transaction) await api.put(`/api/transactions/${transaction.id}`, body);
      else await api.post('/api/transactions', body);
      onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof ApiError || cause instanceof Error ? cause.message : 'No se pudo guardar el movimiento.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Movimiento">
      <div className="modal-card">
        <div className="panel-head">
          <h2>{transaction ? 'Editar movimiento' : 'Nuevo movimiento'}</h2>
          <button className="btn btn-icon" onClick={onClose}>
            ×
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="form-grid">
            {error && <p className="form-error full">{error}</p>}
            <div className="field">
              <label>Tipo</label>
              <select className="select" name="type" defaultValue={transaction?.type ?? 'gasto'}>
                <option value="gasto">Gasto</option>
                <option value="ingreso">Ingreso</option>
              </select>
            </div>
            <div className="field">
              <label>Monto</label>
              <input className="input" name="amount" type="number" min="0.01" step="0.01" defaultValue={transaction?.amount} required />
            </div>
            <div className="field">
              <label>Fecha</label>
              <input className="input" name="date" type="date" defaultValue={transaction?.date?.slice(0, 10) ?? today()} required />
            </div>
            <div className="field">
              <label>Categoría</label>
              <select className="select" name="categoryId" defaultValue={transaction?.categoryId ?? transaction?.category?.id} required>
                <option value="">Elige una categoría</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.emoji} {category.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Miembro</label>
              <select className="select" name="memberId" defaultValue={transaction?.memberId ?? transaction?.member?.id ?? ''}>
                <option value="">Sin asignar</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.emoji} {member.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Descripción</label>
              <input className="input" name="description" maxLength={160} defaultValue={transaction?.description ?? ''} />
            </div>
            <div className="field full">
              <label>Nota</label>
              <textarea className="input" name="note" rows={3} defaultValue={transaction?.note ?? ''} />
            </div>
          </div>
          <div className="actions" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost" type="button" onClick={onClose}>
              Cancelar
            </button>
            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'Guardando…' : 'Guardar movimiento'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
