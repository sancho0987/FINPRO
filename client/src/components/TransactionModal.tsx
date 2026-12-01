import { useId, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { personalCategories } from '../legacy/personal-categories.mjs';
import { money, today } from '../lib';
import type { FinancialScope, Transaction } from '../types';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import { Dialog } from './Dialog';

export function TransactionModal({ transaction, onClose, onSaved }: {
  transaction?: Transaction; onClose: () => void; onSaved: () => void | Promise<void>;
}) {
  const { user, scope, sharedHouseholds, householdId, categories, members, settings } = useAuth();
  const id = useId();
  const [visibility, setVisibility] = useState<FinancialScope>(transaction?.visibility ?? (sharedHouseholds && !householdId ? 'personal' : scope));
  const [type, setType] = useState(transaction?.type ?? 'gasto');
  const [memberId, setMemberId] = useState(String(transaction?.memberId ?? transaction?.member?.id ?? ''));
  const income = categories.find(({ name }) => name.toLowerCase() === 'ingresos');
  const expense = categories.find((category) => category.id !== income?.id);
  const [categoryId, setCategoryId] = useState(String(transaction?.categoryId ?? transaction?.category?.id ?? (type === 'ingreso' ? income?.id : expense?.id) ?? categories[0]?.id ?? ''));
  const [personalCategory, setPersonalCategory] = useState(transaction?.personalCategory ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const personal = sharedHouseholds && visibility === 'personal';
  const automaticMember = sharedHouseholds && !personal && !transaction;
  const assignments = members.filter((member) => member.assignable !== false || String(member.id) === memberId);
  const assigned = assignments.find((member) => String(member.id) === memberId);
  const responsible = automaticMember ? user : assigned;
  const responsibleName = automaticMember ? user?.name : assigned?.accountName ?? assigned?.name;
  const categoryNames = [...new Set([...personalCategories.keys(), ...(transaction?.personalCategory ? [transaction.personalCategory] : [])])];
  const currency = personal ? 'COP' : settings?.currency ?? 'COP';

  const run = async (request: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try {
      await request();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo completar la operación.');
      setBusy(false);
      return;
    }
    onClose(); await onSaved();
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const body = {
      type, amount: Number(fields.get('amount')), date: fields.get('date'),
      description: fields.get('description'), note: fields.get('note'),
      ...(sharedHouseholds ? { visibility } : {}),
      ...(personal ? { personalCategory: personalCategory || undefined } : {
        categoryId, ...(automaticMember ? {} : { memberId: memberId || null }),
      }),
    };
    void run(() => transaction ? api.put(`/api/transactions/${transaction.id}`, body) : api.post('/api/transactions', body));
  };
  const changeType = (next: Transaction['type']) => {
    setType(next);
    const target = next === 'ingreso' ? income?.id : expense?.id;
    if (target) setCategoryId(String(target));
    setPersonalCategory(next === 'ingreso' ? 'Ingresos' : '');
  };

  const title = transaction ? 'Editar movimiento' : 'Nuevo movimiento';
  return <Dialog title={confirmDelete ? 'Eliminar movimiento' : title} busy={busy} onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {confirmDelete && transaction ? <>
      <p className="msg">Se eliminará «{transaction.description}» por {money(transaction.amount, currency)}. Esta acción no se puede deshacer.</p>
      <div className="modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setError(''); setConfirmDelete(false); }}>Cancelar</button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run(() => api.del(`/api/transactions/${transaction.id}`))}>Eliminar</button></div>
    </> : null}
    <form onSubmit={submit} hidden={confirmDelete}>
      <div className="field"><span className="label">Tipo</span><div className="segmented" role="radiogroup" aria-label="Tipo de movimiento">
        <label><input type="radio" name="type" className="is-gasto" value="gasto" checked={type === 'gasto'} onChange={() => changeType('gasto')} />Gasto</label>
        <label><input type="radio" name="type" className="is-ingreso" value="ingreso" checked={type === 'ingreso'} onChange={() => changeType('ingreso')} />Ingreso</label>
      </div></div>
      <div className="field"><label htmlFor={`${id}-visibility`}>Visibilidad</label>{sharedHouseholds && householdId && !transaction
        ? <select id={`${id}-visibility`} className="select" value={visibility} onChange={(event) => setVisibility(event.target.value as FinancialScope)}><option value="shared">Compartido con el hogar</option><option value="personal">Personal · solo yo</option></select>
        : <input id={`${id}-visibility`} className="input" value={personal ? 'Personal · solo yo' : 'Compartido con el hogar'} readOnly />}</div>
      <div className="field"><label htmlFor={`${id}-amount`}>Monto</label><input id={`${id}-amount`} className="input mono" name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="0" defaultValue={transaction?.amount} required />
        <span className="hint">Moneda {personal ? 'personal' : 'del hogar'} · {currency}</span></div>
      <div className="field"><label htmlFor={`${id}-description`}>Descripción</label><input id={`${id}-description`} className="input" name="description" maxLength={120} placeholder="Ej: Mercado de la semana" defaultValue={transaction?.description ?? ''} required /></div>
      <div className="form-row">
        {personal ? <div className="field"><label htmlFor={`${id}-category`}>Categoría personal</label><select id={`${id}-category`} className="select" value={personalCategory} onChange={(event) => setPersonalCategory(event.target.value)}><option value="">Sin categoría</option>{categoryNames.map((name) => <option value={name} key={name}>{personalCategories.get(name)?.emoji ?? '🏷️'} {name}</option>)}</select></div>
          : <><div className="field"><label htmlFor={`${id}-category`}>Categoría familiar</label><select id={`${id}-category`} className="select" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} required>{!categories.length && <option value="">Elige una categoría</option>}{categories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}</select></div>
          <div className="field"><label htmlFor={`${id}-member`}>Miembro</label>{automaticMember
            ? <input className="input" id={`${id}-member`} value={user?.name ?? ''} readOnly />
            : <select className="select" id={`${id}-member`} value={memberId} onChange={(event) => setMemberId(event.target.value)}><option value="">Sin asignar</option>{assignments.map((member) => <option key={member.id} value={member.id}>{member.emoji} {member.accountName ?? member.name}</option>)}</select>}</div></>}
      </div>
      {!personal && <div className="tx-member-preview" aria-live="polite">{responsible && responsibleName ? <><span>Responsable</span><Avatar value={responsible.avatar} name={responsibleName} size={28} color={assigned?.color} showDefault /><b>{responsibleName}</b></> : <span>Movimiento sin integrante asignado</span>}</div>}
      <div className="field"><label htmlFor={`${id}-date`}>Fecha</label><input id={`${id}-date`} className="input" name="date" type="date" min="1990-01-01" max="2100-12-31" defaultValue={transaction?.date.slice(0, 10) ?? today()} required /></div>
      <div className="field"><label htmlFor={`${id}-note`}>Nota (opcional)</label><input id={`${id}-note`} className="input" name="note" maxLength={300} placeholder="Detalles adicionales" defaultValue={transaction?.note ?? ''} /></div>
      <div className="modal-actions">
        {transaction && <button type="button" className="btn btn-danger" aria-label="Eliminar movimiento" disabled={busy} onClick={() => { setError(''); setConfirmDelete(true); }}><Icon name="trash" /></button>}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Guardando…' : transaction ? 'Guardar cambios' : 'Guardar'}</button>
      </div>
    </form>
  </Dialog>;
}
