import { useEffect, useId, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { personalCategories } from '../legacy/personal-categories.mjs';
import { dateLabel, money, today } from '../lib';
import type { FinancialScope, PaymentMethod, PaymentSchedule, Transaction } from '../types';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import { Dialog } from './Dialog';
import { debtMethods, debtPaymentMethods, PaymentEntityField, paymentLabels, usePaymentEntities, usePaymentSchedules } from './PaymentDetails';

const cardCycle = (date: string, cutoffDay: number, paymentDay: number) => {
  const [year, month, day] = date.split('-').map(Number);
  const days = (y: number, m: number) => new Date(y, m, 0).getDate();
  const stamp = (y: number, m: number, value: number) => `${y}-${String(m).padStart(2, '0')}-${String(Math.min(value, days(y, m))).padStart(2, '0')}`;
  let cutoffYear = year; let cutoffMonth = month;
  if (day > Math.min(cutoffDay, days(year, month))) { cutoffMonth++; if (cutoffMonth === 13) { cutoffMonth = 1; cutoffYear++; } }
  let paymentYear = cutoffYear; let paymentMonth = cutoffMonth;
  if (paymentDay <= cutoffDay) { paymentMonth++; if (paymentMonth === 13) { paymentMonth = 1; paymentYear++; } }
  return { cutoffDate: stamp(cutoffYear, cutoffMonth, cutoffDay), dueDate: stamp(paymentYear, paymentMonth, paymentDay) };
};
const monthlyDue = (date: string, paymentDay: number) => {
  const [year, month, day] = date.split('-').map(Number);
  const days = (y: number, m: number) => new Date(y, m, 0).getDate();
  let dueYear = year; let dueMonth = month;
  if (day > Math.min(paymentDay, days(year, month))) {
    dueMonth++; if (dueMonth === 13) { dueMonth = 1; dueYear++; }
  }
  return `${dueYear}-${String(dueMonth).padStart(2, '0')}-${String(Math.min(paymentDay, days(dueYear, dueMonth))).padStart(2, '0')}`;
};
const addMonths = (date: string, count: number) => {
  const [year, month, day] = date.split('-').map(Number); const target = year * 12 + month - 1 + count;
  const y = Math.floor(target / 12); const m = target % 12 + 1;
  return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(day, new Date(y, m, 0).getDate())).padStart(2, '0')}`;
};

export function TransactionModal({ transaction, onClose, onSaved }: {
  transaction?: Transaction; onClose: () => void; onSaved: () => void | Promise<void>;
}) {
  const { user, scope, sharedHouseholds, householdId, categories, members, settings } = useAuth();
  const id = useId();
  const [visibility, setVisibility] = useState<FinancialScope>(transaction?.visibility ?? (sharedHouseholds && !householdId ? 'personal' : scope));
  const [type, setType] = useState(transaction?.type ?? 'gasto');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(transaction?.paymentMethod ?? 'cash');
  const [paymentEntity, setPaymentEntity] = useState(transaction?.paymentEntity ?? '');
  const [debtPaymentDay, setDebtPaymentDay] = useState(transaction?.debtPaymentDay ?? '');
  const [occurredOn, setOccurredOn] = useState(transaction?.date.slice(0, 10) ?? today());
  const [amount, setAmount] = useState(transaction?.amount?.toString() ?? '');
  const [installmentCount, setInstallmentCount] = useState(transaction?.installmentCount ?? 1);
  const [firstInstallmentDueOn, setFirstInstallmentDueOn] = useState(transaction?.firstInstallmentDueOn ?? '');
  const [memberId, setMemberId] = useState(() => String(
    transaction?.memberId ?? transaction?.member?.id ?? members.find((member) => member.accountId === user?.id && member.assignable !== false)?.id ?? ''
  ));
  const income = categories.find(({ name }) => name.toLowerCase() === 'ingresos');
  const expense = categories.find((category) => category.id !== income?.id);
  const [categoryId, setCategoryId] = useState(String(transaction?.categoryId ?? transaction?.category?.id ?? (type === 'ingreso' ? income?.id : expense?.id) ?? categories[0]?.id ?? ''));
  const [personalCategory, setPersonalCategory] = useState(transaction?.personalCategory ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [configureSchedule, setConfigureSchedule] = useState(false);
  const [savedSchedule, setSavedSchedule] = useState<PaymentSchedule>();
  const personal = sharedHouseholds && visibility === 'personal';
  const paymentScope = !sharedHouseholds || personal;
  const entities = usePaymentEntities(paymentScope && paymentMethod !== 'cash');
  const schedules = usePaymentSchedules(paymentScope && (paymentMethod === 'credit' || paymentMethod === 'credit_card'));
  const changePaymentMethod = (method: PaymentMethod) => {
    setPaymentMethod(method);
    if (method === 'cash') setPaymentEntity('');
  };
  const savedScheduleMatches = savedSchedule?.paymentMethod === paymentMethod
    && savedSchedule.entityName.trim().toLocaleLowerCase('es') === paymentEntity.trim().toLocaleLowerCase('es');
  const schedule = (savedScheduleMatches ? savedSchedule : undefined) ?? schedules.find((item) => item.paymentMethod === paymentMethod
    && item.entityName.trim().toLocaleLowerCase('es') === paymentEntity.trim().toLocaleLowerCase('es'));
  const debtPurchase = paymentScope && type === 'gasto' && (paymentMethod === 'credit' || paymentMethod === 'credit_card');
  useEffect(() => {
    if (!debtPurchase) return;
    if (!schedule) { setDebtPaymentDay(''); setFirstInstallmentDueOn(''); return; }
    if (paymentMethod === 'credit') {
      setDebtPaymentDay(schedule.paymentDay);
      setFirstInstallmentDueOn(monthlyDue(occurredOn, schedule.paymentDay));
    } else if (schedule.cutoffDay) {
      setFirstInstallmentDueOn(cardCycle(occurredOn, schedule.cutoffDay, schedule.paymentDay).dueDate);
    }
  }, [debtPurchase, paymentMethod, paymentEntity, occurredOn, schedule]);
  const firstDue = firstInstallmentDueOn;
  const cents = Math.round(Number(amount || 0) * 100);
  const planPreview = debtPurchase && cents > 0 && firstDue ? Array.from({ length: installmentCount }, (_, index) => ({
    dueOn: addMonths(firstDue, index), amountCents: index === installmentCount - 1 ? cents - Math.floor(cents / installmentCount) * (installmentCount - 1) : Math.floor(cents / installmentCount),
  })) : [];
  const assignments = members.filter((member) => member.assignable !== false || String(member.id) === memberId);
  const assigned = assignments.find((member) => String(member.id) === memberId);
  const responsible = assigned;
  const responsibleName = assigned?.accountName ?? assigned?.name;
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
      ...(paymentScope ? { paymentMethod, paymentEntity: paymentMethod === 'cash' ? null : paymentEntity.trim() } : {}),
      ...(paymentScope && paymentMethod === 'credit' ? { debtPaymentDay: debtPaymentDay === '' ? null : Number(debtPaymentDay) } : {}),
      ...(debtPurchase ? { installmentCount, firstInstallmentDueOn: firstDue || null } : {}),
      ...(personal ? { personalCategory: personalCategory || undefined } : {
        categoryId, memberId: memberId || null,
      }),
    };
    void run(() => transaction ? api.put(`/api/transactions/${transaction.id}`, body) : api.post('/api/transactions', body));
  };
  const changeType = (next: Transaction['type']) => {
    setType(next);
    if (next === 'ingreso' && (paymentMethod === 'credit' || paymentMethod === 'credit_card')) changePaymentMethod('cash');
    const target = next === 'ingreso' ? income?.id : expense?.id;
    if (target) setCategoryId(String(target));
    setPersonalCategory(next === 'ingreso' ? 'Ingresos' : '');
  };

  const title = transaction ? 'Editar movimiento' : 'Nuevo movimiento';
  return <><Dialog title={confirmDelete ? 'Eliminar movimiento' : title} busy={busy} onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {confirmDelete && transaction ? <>
      <p className="msg">Se eliminará «{transaction.description}» por {money(transaction.amount, currency)}. Esta acción no se puede deshacer.</p>
      {transaction.debtId && <p className="msg">También se eliminarán la deuda vinculada y su historial de abonos.</p>}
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
        : <input id={`${id}-visibility`} className="input" value={paymentScope ? 'Personal · solo yo' : 'Compartido con el hogar'} readOnly />}</div>
      <div className="field"><label htmlFor={`${id}-amount`}>Monto</label><input id={`${id}-amount`} className="input mono" name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="0" value={amount} onChange={(event) => setAmount(event.target.value)} required />
        <span className="hint">Moneda {personal ? 'personal' : 'del hogar'} · {currency}</span></div>
      <div className="field"><label htmlFor={`${id}-description`}>Descripción</label><input id={`${id}-description`} className="input" name="description" maxLength={120} placeholder="Ej: Mercado de la semana" defaultValue={transaction?.description ?? ''} required /></div>
      {paymentScope && <div className="form-row">
        <div className="field"><label htmlFor={`${id}-payment`}>Medio de pago</label>
          <select id={`${id}-payment`} className="select" value={paymentMethod} onChange={(event) => changePaymentMethod(event.target.value as PaymentMethod)}>
            {debtPaymentMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
            {type === 'gasto' && debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
          </select>
        </div>
        {paymentMethod !== 'cash' && <PaymentEntityField entities={entities} value={paymentEntity} onChange={setPaymentEntity} paymentMethod={paymentMethod} />}
      </div>}
      {paymentScope && type === 'gasto' && paymentMethod === 'credit' && <div className="field"><label htmlFor={`${id}-debt-payment-day`}>Día de pago (opcional)</label>
        <input id={`${id}-debt-payment-day`} className="input" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 15" value={debtPaymentDay} onChange={(event) => { const value = event.target.value === '' ? '' : Number(event.target.value); setDebtPaymentDay(value); setFirstInstallmentDueOn(value === '' ? '' : monthlyDue(occurredOn, value)); }} />
        <span className="hint">{schedule ? `Según la configuración de ${schedule.entityName}. Puedes ajustarlo solo para este movimiento.` : 'Se repetirá cada mes; se ajusta al último día en meses cortos.'}</span></div>}
      {debtPurchase && firstDue && <div className="payment-cycle-summary"><span>{schedule ? `Según la configuración de ${schedule.entityName}` : 'Calendario de este movimiento'}</span>{paymentMethod === 'credit_card' && schedule?.cutoffDay ? <><strong>Corte día {schedule.cutoffDay} · Pago día {schedule.paymentDay}</strong><p>Este gasto cierra el {dateLabel(cardCycle(occurredOn, schedule.cutoffDay, schedule.paymentDay).cutoffDate)} y su primer pago es el {dateLabel(firstDue)}.</p></> : <><strong>Primer pago: {dateLabel(firstDue)}</strong><p>El día {debtPaymentDay} será el mismo para cada cuota.</p></>}</div>}
      {paymentScope && type === 'gasto' && paymentMethod === 'credit_card' && !schedule && <p className="hint">No hay fechas configuradas para esta tarjeta. Puedes continuar o <button type="button" className="btn btn-link" onClick={() => setConfigureSchedule(true)}>configurarlas ahora</button>.</p>}
      {debtPurchase && <><label className="field">Número de cuotas<input className="input" type="number" min="1" step="1" inputMode="numeric" value={installmentCount} onChange={(event) => setInstallmentCount(Math.max(1, Number(event.target.value) || 1))} required /></label>
        {installmentCount > 1 && !firstDue && <label className="field">Fecha del primer pago<input className="input" type="date" value={firstInstallmentDueOn} onChange={(event) => setFirstInstallmentDueOn(event.target.value)} required /><span className="hint">Necesaria mientras no definas un día de pago.</span></label>}
        {planPreview.length > 0 && <details className="installment-preview"><summary>Primera cuota: {money(planPreview[0].amountCents / 100, currency)} · {dateLabel(planPreview[0].dueOn)} · {installmentCount} mes(es)</summary><p className="hint">El total se distribuye desde el monto registrado; intereses o cargos solo se incluyen si ya forman parte de ese monto.</p><ol>{planPreview.map((item, index) => <li key={item.dueOn}>Cuota {index + 1}: {money(item.amountCents / 100, currency)} · {dateLabel(item.dueOn)}</li>)}</ol></details>}</>}
      <div className="form-row">
        {personal ? <div className="field"><label htmlFor={`${id}-category`}>Categoría personal</label><select id={`${id}-category`} className="select" value={personalCategory} onChange={(event) => setPersonalCategory(event.target.value)}><option value="">Sin categoría</option>{categoryNames.map((name) => <option value={name} key={name}>{personalCategories.get(name)?.emoji ?? '🏷️'} {name}</option>)}</select></div>
          : <><div className="field"><label htmlFor={`${id}-category`}>Categoría familiar</label><select id={`${id}-category`} className="select" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} required>{!categories.length && <option value="">Elige una categoría</option>}{categories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}</select></div>
          <div className="field"><label htmlFor={`${id}-member`}>Miembro</label><select className="select" id={`${id}-member`} value={memberId} onChange={(event) => setMemberId(event.target.value)}><option value="">Sin asignar</option>{assignments.map((member) => <option key={member.id} value={member.id}>{member.emoji} {member.accountName ?? member.name}</option>)}</select></div></>}
      </div>
      {!personal && <div className="tx-member-preview" aria-live="polite">{responsible && responsibleName ? <><span>Responsable</span><Avatar value={responsible.avatar} name={responsibleName} size={28} color={assigned?.color} showDefault /><b>{responsibleName}</b></> : <span>Movimiento sin integrante asignado</span>}</div>}
      <div className="field"><label htmlFor={`${id}-date`}>Fecha</label><input id={`${id}-date`} className="input" name="date" type="date" min="1990-01-01" max="2100-12-31" value={occurredOn} onChange={(event) => setOccurredOn(event.target.value)} required /></div>
      <div className="field"><label htmlFor={`${id}-note`}>Nota (opcional)</label><input id={`${id}-note`} className="input" name="note" maxLength={300} placeholder="Detalles adicionales" defaultValue={transaction?.note ?? ''} /></div>
      <div className="modal-actions">
        {transaction && <button type="button" className="btn btn-danger" aria-label="Eliminar movimiento" disabled={busy} onClick={() => { setError(''); setConfirmDelete(true); }}><Icon name="trash" /></button>}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Guardando…' : transaction ? 'Guardar cambios' : 'Guardar'}</button>
      </div>
    </form>
  </Dialog>{configureSchedule && <ScheduleFromTransaction entityName={paymentEntity} onClose={() => setConfigureSchedule(false)} onSaved={(next) => { setSavedSchedule(next); setConfigureSchedule(false); }} />}</>;
}

function ScheduleFromTransaction({ entityName, onClose, onSaved }: { entityName: string; onClose: () => void; onSaved: (schedule: PaymentSchedule) => void }) {
  const [cutoffDay, setCutoffDay] = useState<number | ''>('');
  const [paymentDay, setPaymentDay] = useState<number | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('');
    const body = { entityName: entityName.trim(), paymentMethod: 'credit_card' as const, cutoffDay: Number(cutoffDay), paymentDay: Number(paymentDay) };
    void api.put<{ schedule: PaymentSchedule }>('/api/debts/schedules', body).then((result) => {
      onSaved(result.schedule ?? { id: '', ...body });
    }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'No se pudieron guardar las fechas.')).finally(() => setBusy(false));
  };
  return <Dialog title="Configurar fechas" busy={busy} onClose={onClose}><form onSubmit={save}>
    {error && <p className="form-error" role="alert">{error}</p>}
    <p className="msg">Tarjeta de crédito · {entityName || 'Indica una entidad antes de guardar'}</p>
    <div className="form-row"><label className="field">Día de corte<input className="input" type="number" min="1" max="31" value={cutoffDay} onChange={(event) => setCutoffDay(event.target.value === '' ? '' : Number(event.target.value))} required /></label>
      <label className="field">Día de pago mensual<input className="input" type="number" min="1" max="31" value={paymentDay} onChange={(event) => setPaymentDay(event.target.value === '' ? '' : Number(event.target.value))} required /></label></div>
    <p className="hint">Se guardan para esta entidad. Si el mes es más corto se utiliza el último día.</p>
    <div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy || !entityName.trim()}>Guardar fechas</button></div>
  </form></Dialog>;
}
