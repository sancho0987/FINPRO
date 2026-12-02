import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { money } from '../lib';
import type { Category, Member, RecurringExpense } from '../types';
import { Dialog } from './Dialog';

export function RecurringExpensesPanel({ recurring, categories, members, currency, period, canEdit, onChanged }: {
  recurring: RecurringExpense[]; categories: Category[]; members: Member[]; currency: string; period: { year: number; month: number }; canEdit: boolean; onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<RecurringExpense | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const apply = async (item: RecurringExpense) => {
    setBusy(true); setError('');
    try { await api.post(`/api/household/recurring/${item.id}/apply`, { year: period.year, month: period.month }); await onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo registrar el gasto fijo.'); }
    finally { setBusy(false); }
  };
  const remove = async (item: RecurringExpense) => {
    if (!window.confirm(`¿Eliminar «${item.description}»?`)) return;
    setBusy(true); setError('');
    try { await api.del(`/api/household/recurring/${item.id}`); await onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo eliminar el gasto fijo.'); }
    finally { setBusy(false); }
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); const item = editing;
    setBusy(true); setError('');
    const body = { categoryId: String(form.get('categoryId')), memberId: String(form.get('memberId') || '') || null,
      description: String(form.get('description')), amount: Number(form.get('amount')), dueDay: Number(form.get('dueDay')), isActive: form.get('isActive') === 'on' };
    try { if (item === 'new') await api.post('/api/household/recurring', body); else if (item) await api.put(`/api/household/recurring/${item.id}`, body); await onChanged(); setEditing(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo guardar el gasto fijo.'); }
    finally { setBusy(false); }
  };
  const categoryName = (id: string) => categories.find((category) => category.id === id)?.name ?? 'Categoría anterior';
  return <>
    <section className="panel recurring-expenses" aria-label="Gastos fijos del mes"><div className="panel-head"><div><h2>Gastos fijos del mes</h2><p className="sub">Se registran solo cuando alguien los confirma.</p></div>{canEdit && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setError(''); setEditing('new'); }}>Añadir gasto fijo</button>}</div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {recurring.length ? <ul className="recurring-list">{recurring.map((item) => <li key={item.id}><div><b>{item.description}</b><span>{categoryName(item.categoryId)} · Día {item.dueDay} · {money(item.amount, currency)}</span></div><div className="actions"><em className={`pill ${item.applied ? 'pos' : 'warn'}`}>{item.applied ? 'Registrado ✓' : item.isActive ? 'Pendiente' : 'Inactivo'}</em>
        {canEdit && item.isActive && !item.applied && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void apply(item)}>Registrar ahora</button>}
        {canEdit && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { setError(''); setEditing(item); }}>Editar</button>}
        {canEdit && <button type="button" className="btn btn-ghost btn-sm danger" disabled={busy} onClick={() => void remove(item)}>Eliminar</button>}</div></li>)}</ul> : <p className="sub">No hay gastos fijos configurados para este hogar.</p>}
    </section>
    {editing && <Dialog title={editing === 'new' ? 'Nuevo gasto fijo' : 'Editar gasto fijo'} busy={busy} onClose={() => setEditing(null)}><form onSubmit={(event) => void save(event)}>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="field"><label>Descripción<input className="input" name="description" maxLength={120} defaultValue={editing === 'new' ? '' : editing.description} required /></label></div>
      <div className="form-grid"><label className="field">Monto<input className="input mono" name="amount" type="number" min="0.01" step="0.01" defaultValue={editing === 'new' ? '' : editing.amount} required /></label><label className="field">Día<input className="input mono" name="dueDay" type="number" min="1" max="28" defaultValue={editing === 'new' ? 1 : editing.dueDay} required /></label></div>
      <div className="form-grid"><label className="field">Categoría<select className="select" name="categoryId" defaultValue={editing === 'new' ? categories[0]?.id : editing.categoryId}>{categories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}</select></label><label className="field">Responsable<select className="select" name="memberId" defaultValue={editing === 'new' ? '' : editing.memberId ?? ''}><option value="">Sin asignar</option>{members.filter((member) => member.assignable !== false).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label></div>
      <label className="check"><input name="isActive" type="checkbox" defaultChecked={editing === 'new' || editing.isActive} /> Activo</label>
      <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Guardar</button></div>
    </form></Dialog>}
  </>;
}
