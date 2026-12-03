import { useEffect, useId, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { personalCategories } from '../legacy/personal-categories.mjs';
import { dateLabel, money, today } from '../lib';
import type { FinancialScope, Household, PaymentMethod, PersonalFinanceSettings, Transaction } from '../types';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import { Dialog } from './Dialog';
import { InstallmentSelect } from './InstallmentSelect';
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
const formatAmountInput = (value: string) => {
  const cleaned = value.replace(/[^\d,]/g, '');
  const [integer, ...decimals] = cleaned.split(',');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return decimals.length ? `${grouped},${decimals.join('').slice(0, 2)}` : grouped;
};
const parseAmountInput = (value: string) => Number(value.replace(/\./g, '').replace(',', '.'));

export function TransactionModal({ transaction, onClose, onSaved }: {
  transaction?: Transaction; onClose: () => void; onSaved: () => void | Promise<void>;
}) {
  const { user, scope, sharedHouseholds, householdId, categories, members, settings, revision } = useAuth();
  const id = useId();
  const [visibility, setVisibility] = useState<FinancialScope>(transaction?.visibility ?? (sharedHouseholds && !householdId ? 'personal' : scope));
  const [type, setType] = useState(transaction?.type ?? 'gasto');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(transaction?.paymentMethod ?? 'cash');
  const [paymentEntity, setPaymentEntity] = useState(transaction?.paymentEntity ?? '');
  const [debtPaymentDay, setDebtPaymentDay] = useState(transaction?.debtPaymentDay ?? '');
  const [debtCutoffDay, setDebtCutoffDay] = useState<number | ''>('');
  const [calendarEdited, setCalendarEdited] = useState(false);
  const [occurredOn, setOccurredOn] = useState(transaction?.date.slice(0, 10) ?? today());
  const [amount, setAmount] = useState(() => formatAmountInput(transaction?.amount?.toString().replace('.', ',') ?? ''));
  const [installmentCount, setInstallmentCount] = useState(transaction?.installmentCount ?? 1);
  const [firstInstallmentDueOn, setFirstInstallmentDueOn] = useState(transaction?.firstInstallmentDueOn ?? '');
  const [memberId, setMemberId] = useState(() => String(
    transaction?.memberId ?? transaction?.member?.id ?? members.find((member) => member.accountId === user?.id && member.assignable !== false)?.id ?? ''
  ));
  const income = categories.find(({ name }) => name.toLowerCase() === 'ingresos');
  const expense = categories.find((category) => category.id !== income?.id);
  const [categoryId, setCategoryId] = useState(String(transaction?.categoryId ?? transaction?.category?.id ?? (type === 'ingreso' ? income?.id : expense?.id) ?? categories[0]?.id ?? ''));
  const [personalCategory, setPersonalCategory] = useState(transaction?.personalCategory ?? '');
  const [categoryOverridden, setCategoryOverridden] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [personalAntLimit, setPersonalAntLimit] = useState<number | null>(null);
  const [personalLimitError, setPersonalLimitError] = useState(false);
  const [householdAccounts, setHouseholdAccounts] = useState<{ householdId: string; members: Household['members'] } | null>(null);
  const personal = sharedHouseholds && visibility === 'personal';
  const paymentScope = !sharedHouseholds || personal;
  const entities = usePaymentEntities(paymentScope && paymentMethod !== 'cash');
  const schedules = usePaymentSchedules(paymentScope && (paymentMethod === 'credit' || paymentMethod === 'credit_card'));
  const changePaymentMethod = (method: PaymentMethod) => {
    setCalendarEdited(true);
    setPaymentMethod(method);
    if (method === 'credit' || method === 'credit_card') setInstallmentCount((current) => Math.min(current, method === 'credit_card' ? 36 : 48));
    if (method === 'cash') setPaymentEntity('');
  };
  const schedule = schedules.find((item) => item.paymentMethod === paymentMethod
    && item.entityName.trim().toLocaleLowerCase('es') === paymentEntity.trim().toLocaleLowerCase('es'));
  const debtPurchase = paymentScope && type === 'gasto' && (paymentMethod === 'credit' || paymentMethod === 'credit_card');
  useEffect(() => {
    if (!sharedHouseholds || !householdId || personal) return;
    const controller = new AbortController();
    api.get<Household>('/api/household', undefined, { signal: controller.signal })
      .then((home) => { if (!controller.signal.aborted && home.id === householdId) setHouseholdAccounts({ householdId, members: home.members }); })
      .catch(() => { if (!controller.signal.aborted) setHouseholdAccounts(null); });
    return () => controller.abort();
  }, [sharedHouseholds, householdId, personal, revision]);
  useEffect(() => {
    if (!personal) return;
    let cancelled = false;
    setPersonalAntLimit(null); setPersonalLimitError(false);
    api.get<{ settings: PersonalFinanceSettings }>('/api/personal-finance')
      .then((result) => { if (!cancelled) setPersonalAntLimit(result.settings.antLimit); })
      .catch(() => { if (!cancelled) setPersonalLimitError(true); });
    return () => { cancelled = true; };
  }, [personal]);
  const antCategory = categories.find((category) => category.isAnt);
  const antLimit = personal ? personalAntLimit : settings?.antLimit ?? 0;
  const autoAnt = !transaction && !categoryOverridden && type === 'gasto' && !debtPurchase && antLimit !== null && antLimit > 0
    && parseAmountInput(amount) > 0 && parseAmountInput(amount) < antLimit && (personal || Boolean(antCategory));
  const keepStoredCalendar = Boolean(transaction?.firstInstallmentDueOn) && !calendarEdited;
  useEffect(() => {
    if (!debtPurchase || keepStoredCalendar) return;
    if (!schedule) { setDebtPaymentDay(''); setDebtCutoffDay(''); setFirstInstallmentDueOn(''); return; }
    if (paymentMethod === 'credit') {
      setDebtPaymentDay(schedule.paymentDay);
    } else if (schedule.cutoffDay) {
      setDebtCutoffDay(schedule.cutoffDay); setDebtPaymentDay(schedule.paymentDay);
    }
  }, [debtPurchase, paymentMethod, paymentEntity, schedule, keepStoredCalendar]);
  useEffect(() => {
    if (!debtPurchase || keepStoredCalendar) return;
    if (paymentMethod === 'credit') setFirstInstallmentDueOn(debtPaymentDay === '' ? '' : monthlyDue(occurredOn, debtPaymentDay as number));
    else setFirstInstallmentDueOn(debtCutoffDay === '' || debtPaymentDay === '' ? '' : cardCycle(occurredOn, debtCutoffDay as number, debtPaymentDay as number).dueDate);
  }, [debtPurchase, paymentMethod, occurredOn, debtCutoffDay, debtPaymentDay, keepStoredCalendar]);
  const firstDue = firstInstallmentDueOn;
  const cents = Math.round(parseAmountInput(amount || '0') * 100);
  const planPreview = debtPurchase && cents > 0 && firstDue ? Array.from({ length: installmentCount }, (_, index) => ({
    dueOn: addMonths(firstDue, index), amountCents: index === installmentCount - 1 ? cents - Math.floor(cents / installmentCount) * (installmentCount - 1) : Math.floor(cents / installmentCount),
  })) : [];
  const assignments = members.filter((member) => member.assignable !== false || String(member.id) === memberId);
  const assigned = assignments.find((member) => String(member.id) === memberId);
  const responsible = assigned;
  const responsibleName = assigned?.accountName ?? assigned?.name;
  const account = householdAccounts?.householdId === householdId ? householdAccounts.members.find((entry) => entry.id === assigned?.accountId) : undefined;
  const responsibleAvatar = assigned?.accountId && assigned.accountId === user?.id ? user.avatar : assigned?.accountId ? account?.avatar : assigned?.avatar;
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
    if (personal && personalAntLimit === null && !transaction && type === 'gasto' && !debtPurchase) {
      setError('No se pudo confirmar el límite de gasto hormiga. Cierra y vuelve a abrir el formulario.'); return;
    }
    const fields = new FormData(event.currentTarget);
    const body = {
      type, amount: parseAmountInput(amount), date: fields.get('date'),
      description: fields.get('description'), note: fields.get('note'),
      ...(sharedHouseholds ? { visibility } : {}),
      ...(paymentScope ? { paymentMethod, paymentEntity: paymentMethod === 'cash' ? null : paymentEntity.trim() } : {}),
      ...(paymentScope && paymentMethod === 'credit' ? { debtPaymentDay: debtPaymentDay === '' ? null : Number(debtPaymentDay) } : {}),
      ...(debtPurchase ? { installmentCount, firstInstallmentDueOn: firstDue || null } : {}),
      ...(personal ? { personalCategory: autoAnt ? 'Gastos Hormiga' : personalCategory || undefined } : {
        categoryId: autoAnt ? String(antCategory!.id) : categoryId, memberId: memberId || null,
      }),
    };
    void run(async () => {
      const newSchedule = debtPurchase && !schedule && paymentEntity.trim() && !keepStoredCalendar;
      if (newSchedule && paymentMethod === 'credit_card' && (debtCutoffDay === '') !== (debtPaymentDay === '')) {
        throw new Error('Indica los días de corte y pago para guardar esta configuración.');
      }
      const data = newSchedule && debtPaymentDay !== '' ? {
        ...body, newPaymentSchedule: { cutoffDay: paymentMethod === 'credit_card' ? debtCutoffDay : null, paymentDay: debtPaymentDay },
      } : body;
      return transaction ? api.put(`/api/transactions/${transaction.id}`, data) : api.post('/api/transactions', data);
    });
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
      <div className="field"><label htmlFor={`${id}-amount`}>Monto</label><input id={`${id}-amount`} className="input mono" name="amount" type="text" inputMode="decimal" placeholder="0" value={amount} onKeyDown={(event) => {
        const input = event.currentTarget; const start = input.selectionStart; const end = input.selectionEnd;
        if (start === null || end === null || start !== end) return;
        if (event.key === 'Backspace' && start > 1 && input.value[start - 1] === '.') input.setSelectionRange(start - 2, start);
        if (event.key === 'Delete' && input.value[start] === '.') input.setSelectionRange(start, Math.min(start + 2, input.value.length));
      }} onChange={(event) => {
        const input = event.currentTarget; const position = input.selectionStart ?? input.value.length;
        const significantBeforeCursor = input.value.slice(0, position).replace(/[^\d,]/g, '').length;
        const formatted = formatAmountInput(input.value); setAmount(formatted);
        requestAnimationFrame(() => { let cursor = 0; let seen = 0; while (cursor < formatted.length && seen < significantBeforeCursor) { if (/[\d,]/.test(formatted[cursor])) seen++; cursor++; } input.setSelectionRange(cursor, cursor); });
      }} required />
        <span className="hint">Moneda {personal ? 'personal' : 'del hogar'} · {currency}</span></div>
      <div className="field"><label htmlFor={`${id}-description`}>Descripción</label><input id={`${id}-description`} className="input" name="description" maxLength={120} placeholder="Ej: Mercado de la semana" defaultValue={transaction?.description ?? ''} required /></div>
      {paymentScope && <div className="form-row">
        <div className="field"><label htmlFor={`${id}-payment`}>Medio de pago</label>
          <select id={`${id}-payment`} className="select" value={paymentMethod} onChange={(event) => changePaymentMethod(event.target.value as PaymentMethod)}>
            {debtPaymentMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
            {type === 'gasto' && debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
          </select>
        </div>
        {paymentMethod !== 'cash' && <PaymentEntityField entities={entities} value={paymentEntity} onChange={(value) => { setCalendarEdited(true); setPaymentEntity(value); }} paymentMethod={paymentMethod} />}
      </div>}
      {paymentScope && type === 'gasto' && paymentMethod === 'credit' && <div className="field"><label htmlFor={`${id}-debt-payment-day`}>Día de pago (opcional)</label>
        <input id={`${id}-debt-payment-day`} className="input" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 15" value={debtPaymentDay} onChange={(event) => { setCalendarEdited(true); const value = event.target.value === '' ? '' : Number(event.target.value); setDebtPaymentDay(value); setFirstInstallmentDueOn(value === '' ? '' : monthlyDue(occurredOn, value)); }} />
        <span className="hint">{schedule ? `Según la configuración de ${schedule.entityName}. Puedes ajustarlo solo para este movimiento.` : 'Al guardar, se usará como predeterminado para futuros movimientos de esta entidad.'}</span></div>}
      {paymentScope && type === 'gasto' && paymentMethod === 'credit_card' && !schedule && <><div className="form-row"><label className="field">Día de corte<input className="input" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 20" value={debtCutoffDay} onChange={(event) => { setCalendarEdited(true); setDebtCutoffDay(event.target.value === '' ? '' : Number(event.target.value)); }} /></label>
        <label className="field">Día de pago<input className="input" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 5" value={debtPaymentDay} onChange={(event) => { setCalendarEdited(true); setDebtPaymentDay(event.target.value === '' ? '' : Number(event.target.value)); }} /></label></div><p className="hint">Al guardar ambos días, quedarán como predeterminados para esta tarjeta.</p></>}
      {debtPurchase && firstDue && <div className="payment-cycle-summary"><span>{schedule ? `Según la configuración de ${schedule.entityName}` : 'Calendario de este movimiento'}</span>{paymentMethod === 'credit_card' && schedule?.cutoffDay ? <><strong>Corte día {schedule.cutoffDay} · Pago día {schedule.paymentDay}</strong><p>Este gasto cierra el {dateLabel(cardCycle(occurredOn, schedule.cutoffDay, schedule.paymentDay).cutoffDate)} y su primer pago es el {dateLabel(firstDue)}.</p></> : <><strong>Primer pago: {dateLabel(firstDue)}</strong><p>El día {debtPaymentDay} será el mismo para cada cuota.</p></>}</div>}
      {paymentScope && type === 'gasto' && paymentMethod === 'credit_card' && !schedule && <p className="hint">Si no indicas ambos días, puedes continuar sin guardar una configuración.</p>}
      {debtPurchase && <><InstallmentSelect method={paymentMethod as 'credit' | 'credit_card'} value={installmentCount} onChange={setInstallmentCount} historicalCount={transaction?.paymentMethod === paymentMethod ? transaction.installmentCount : undefined} />
        {installmentCount > 1 && (debtPaymentDay === '' || (paymentMethod === 'credit_card' && debtCutoffDay === '')) && <label className="field">Fecha del primer pago<input className="input" type="date" value={firstInstallmentDueOn} onChange={(event) => setFirstInstallmentDueOn(event.target.value)} required /><span className="hint">Necesaria mientras no definas un día de pago.</span></label>}
        {planPreview.length > 0 && <details className="installment-preview"><summary>Primera cuota: {money(planPreview[0].amountCents / 100, currency)} · {dateLabel(planPreview[0].dueOn)} · {installmentCount} mes(es)</summary><p className="hint">El total se distribuye desde el monto registrado; intereses o cargos solo se incluyen si ya forman parte de ese monto.</p><ol>{planPreview.map((item, index) => <li key={item.dueOn}>Cuota {index + 1}: {money(item.amountCents / 100, currency)} · {dateLabel(item.dueOn)}</li>)}</ol></details>}</>}
      <div className="form-row">
        {!debtPurchase && (personal ? <div className="field"><label htmlFor={`${id}-category`}>Categoría personal</label><select id={`${id}-category`} className="select" value={autoAnt ? 'Gastos Hormiga' : personalCategory} onChange={(event) => { setCategoryOverridden(true); setPersonalCategory(event.target.value); }}><option value="">Sin categoría</option>{categoryNames.map((name) => <option value={name} key={name}>{personalCategories.get(name)?.emoji ?? '🏷️'} {name}</option>)}</select>{autoAnt && <span className="hint">Sugerida por el límite de gasto hormiga. Puedes cambiarla.</span>}{personalLimitError && !transaction && type === 'gasto' && <span className="hint">No se pudo cargar el límite de gasto hormiga.</span>}</div>
          : <div className="field"><label htmlFor={`${id}-category`}>Categoría familiar</label><select id={`${id}-category`} className="select" value={autoAnt ? String(antCategory!.id) : categoryId} onChange={(event) => { setCategoryOverridden(true); setCategoryId(event.target.value); }} required>{!categories.length && <option value="">Elige una categoría</option>}{categories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}</select>{autoAnt && <span className="hint">Sugerida por el límite de gasto hormiga. Puedes cambiarla.</span>}</div>)}
        {!personal && <div className="field"><label htmlFor={`${id}-member`}>Miembro</label><select className="select" id={`${id}-member`} value={memberId} onChange={(event) => setMemberId(event.target.value)}><option value="">Sin asignar</option>{assignments.map((member) => <option key={member.id} value={member.id}>{member.emoji} {member.accountName ?? member.name}</option>)}</select></div>}
      </div>
      {!personal && <div className="tx-member-preview" aria-live="polite">{responsible && responsibleName ? <><span>Responsable</span><Avatar value={responsibleAvatar} name={responsibleName} size={28} color={assigned?.color} showDefault /><b>{responsibleName}</b></> : <span>Movimiento sin integrante asignado</span>}</div>}
      <div className="field"><label htmlFor={`${id}-date`}>Fecha</label><input id={`${id}-date`} className="input" name="date" type="date" min="1990-01-01" max="2100-12-31" value={occurredOn} onChange={(event) => { setCalendarEdited(true); setOccurredOn(event.target.value); }} required /></div>
      <div className="field"><label htmlFor={`${id}-note`}>Nota (opcional)</label><input id={`${id}-note`} className="input" name="note" maxLength={300} placeholder="Detalles adicionales" defaultValue={transaction?.note ?? ''} /></div>
      <div className="modal-actions">
        {transaction && <button type="button" className="btn btn-danger" aria-label="Eliminar movimiento" disabled={busy} onClick={() => { setError(''); setConfirmDelete(true); }}><Icon name="trash" /></button>}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Guardando…' : transaction ? 'Guardar cambios' : 'Guardar'}</button>
      </div>
    </form>
  </Dialog></>;
}
