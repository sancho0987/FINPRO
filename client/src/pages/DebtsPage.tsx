import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { debtMethods, debtPaymentMethods, paymentEntityOptions, PaymentEntityField, paymentLabels, usePaymentEntities, usePaymentSchedules } from '../components/PaymentDetails';
import { useAuth } from '../contexts/AuthContext';
import { useApi } from '../hooks/useApi';
import { dateLabel, money, today } from '../lib';
import type { Debt, DebtList, DebtPayment, DebtStatus, PaymentSchedule } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';

type Action = { mode: 'create' } | { mode: 'payment' | 'full' | 'history' | 'calendar' | 'remove'; debt: Debt }
  | { mode: 'schedule'; entityName?: string; paymentMethod?: PaymentSchedule['paymentMethod'] } | { mode: 'due'; debt: Debt };
const statuses: Record<DebtStatus, { name: string; tone: string }> = {
  pending: { name: 'Pendiente', tone: 'info' },
  partial: { name: 'Parcial', tone: 'warn' },
  paid: { name: 'Pagada', tone: 'ok' },
};
const debtPath = (debt: Debt) => `/api/debts/${debt.id}`;
const paymentPath = (debt: Debt) => `${debtPath(debt)}/payments`;
const monthPaymentDate = (date: string, day: number) => {
  const [year, month, occurredDay] = date.split('-').map(Number);
  const days = (y: number, m: number) => new Date(y, m, 0).getDate();
  let dueYear = year; let dueMonth = month;
  if (occurredDay > Math.min(day, days(year, month))) {
    dueMonth++; if (dueMonth === 13) { dueMonth = 1; dueYear++; }
  }
  return `${dueYear}-${String(dueMonth).padStart(2, '0')}-${String(Math.min(day, days(dueYear, dueMonth))).padStart(2, '0')}`;
};
const cardPaymentDate = (date: string, cutoffDay: number, paymentDay: number) => {
  const [year, month, day] = date.split('-').map(Number); const days = (y: number, m: number) => new Date(y, m, 0).getDate();
  let cutoffMonth = month; let cutoffYear = year;
  if (day > Math.min(cutoffDay, days(year, month))) { cutoffMonth++; if (cutoffMonth === 13) { cutoffMonth = 1; cutoffYear++; } }
  let dueMonth = cutoffMonth; let dueYear = cutoffYear;
  if (paymentDay <= cutoffDay) { dueMonth++; if (dueMonth === 13) { dueMonth = 1; dueYear++; } }
  return { cutoffDate: `${cutoffYear}-${String(cutoffMonth).padStart(2, '0')}-${String(Math.min(cutoffDay, days(cutoffYear, cutoffMonth))).padStart(2, '0')}`,
    dueDate: `${dueYear}-${String(dueMonth).padStart(2, '0')}-${String(Math.min(paymentDay, days(dueYear, dueMonth))).padStart(2, '0')}` };
};

export function DebtsPage() {
  const { sharedHouseholds, settings, revision } = useAuth();
  const currency = sharedHouseholds ? 'COP' : settings?.currency ?? 'COP';
  const [action, setAction] = useState<Action>();
  const [status, setStatus] = useState('');
  const [entity, setEntity] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [sort, setSort] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const request = useApi((signal) => api.get<DebtList>('/api/debts', { status, entity, paymentMethod, sort, q: query }, { signal }),
    [status, entity, paymentMethod, sort, query, revision]);
  const summary = request.data?.summary;
  const byEntity = summary?.byEntity ?? [];
  const upcoming = useMemo(() => (request.data?.items ?? []).filter((debt) => debt.dueDate && debt.status !== 'paid')
    .sort((left, right) => String(left.dueDate).localeCompare(String(right.dueDate))).slice(0, 4), [request.data?.items]);

  return <>
    <div className="page-head">
      <div><h1>Deudas</h1><p>Solo tú · {currency}</p></div>
      <div className="actions"><button type="button" className="btn btn-ghost" onClick={() => setAction({ mode: 'schedule' })}>Configurar fechas</button>
        <button type="button" className="btn btn-primary" onClick={() => setAction({ mode: 'create' })}><Icon name="plus" />Nueva deuda manual</button></div>
    </div>
    {message && <p className="form-ok" role="status">{message}</p>}
    {request.error ? <ErrorView message={request.error} onRetry={request.reload} /> : !summary ? <Loading /> : <>
      <dl className="kpis debt-kpis">
        <div className="kpi"><dt>Por pagar este mes</dt><dd>{money(summary.dueThisMonth ?? 0, currency)}</dd></div>
        <div className="kpi"><dt>Vencido de meses anteriores</dt><dd>{money(summary.overdueFromPreviousMonths ?? 0, currency)}</dd></div>
        <div className="kpi"><dt>Saldo total pendiente</dt><dd>{money(summary.totalRemaining, currency)}</dd></div>
      </dl>
      {!!summary.dueThisMonthByEntity?.length && <p className="sub debt-monthly-breakdown">Este mes: {summary.dueThisMonthByEntity.map((item) => `${item.entityName} · ${paymentLabels[item.paymentMethod]} ${money(item.amount, currency)}`).join(' · ')}</p>}
      {upcoming.length > 0 && <section className="panel debt-upcoming"><div className="panel-head"><div><h2>Próximos vencimientos</h2><p className="sub">Lo que debes revisar primero</p></div></div>
        <div className="debt-upcoming-list">{upcoming.map((debt) => <button type="button" key={debt.id} className="btn btn-ghost" onClick={() => setAction({ mode: 'history', debt })}>
          <span><b>{debt.entityName}</b><small>{dateLabel(debt.dueDate!)}</small></span><strong>{money(debt.remainingAmountCents / 100, currency)}</strong>
        </button>)}</div></section>}
      {byEntity.length > 0 && <section className="panel">
        <div className="panel-head"><h2>Por entidad</h2></div>
        <div className="debt-entities">{byEntity.map((item) => <article key={item.entityName} className={`debt-entity-card ${entity === item.entityName ? 'is-selected' : ''}`}>
          <button className="debt-entity-head" type="button" aria-pressed={entity === item.entityName}
            onClick={() => setEntity(entity === item.entityName ? '' : item.entityName)}>
            <span><b>{item.entityName}</b>{entity === item.entityName && <small>Filtro activo</small>}</span><span><small>Saldo pendiente</small><strong>{money(item.totalRemaining, currency)}</strong></span>
          </button>
          <div className="debt-entity-methods">{item.schedules?.map((schedule) => <div className="debt-entity-method" key={schedule.paymentMethod}>
            <b>{paymentLabels[schedule.paymentMethod]}</b>
            {schedule.paymentMethod === 'credit_card' ? <p>Corte: día {schedule.cutoffDay} · Pago: día {schedule.paymentDay}</p> : <p>Pago: día {schedule.paymentDay}</p>}
            {schedule.paymentMethod === 'credit_card' && <p><span>Saldo del corte actual</span><strong>{money(item.cutoffRemaining ?? 0, currency)}</strong></p>}
            {summary.dueThisMonthByEntity?.filter((due) => due.entityName === item.entityName && due.paymentMethod === schedule.paymentMethod).map((due) => <p key="month"><span>Por pagar este mes</span><strong>{money(due.amount, currency)}</strong></p>)}
          </div>)}</div>
          <button className="btn btn-ghost btn-sm debt-entity-config" type="button" onClick={() => setAction({ mode: 'schedule', entityName: item.entityName })}>Configurar fechas</button>
        </article>)}</div>
      </section>}
      <section aria-label="Listado de deudas">
        <div className="toolbar debt-filters">
          <label className="debt-filter-search">Buscar<input className="input" type="search" placeholder="Descripción o entidad" aria-label="Buscar deudas"
            value={search} maxLength={120} onChange={(event) => setSearch(event.target.value)} /></label>
          <label>Estado<select className="select" aria-label="Estado" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">Todas</option><option value="active">Pendientes</option><option value="paid">Pagadas</option>
          </select></label>
          <label>Medio de pago<select className="select" aria-label="Medio de pago" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
            <option value="">Todos los medios</option>
            {debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
          </select></label>
          <label>Orden<select className="select" aria-label="Orden" onChange={(event) => setSort(event.target.value)} value={sort}>
            <option value="">Orden reciente</option><option value="due">Próximos vencimientos</option>
          </select></label>
        </div>
        {entity && <div className="debt-filter-selection"><button type="button" className="btn btn-ghost btn-sm"
          aria-label={`Quitar filtro por ${entity}`} onClick={() => setEntity('')}>Entidad: {entity} <Icon name="x" /></button></div>}
        <div aria-busy={request.loading}>
          {request.loading ? <Loading /> : request.data?.items.length ? <div className="debt-grid">
            {request.data.items.map((debt) => <DebtCard key={debt.id} debt={debt} currency={currency} onAction={setAction} />)}
          </div> : <div className="panel empty"><h3>{byEntity.length ? 'No hay deudas con estos filtros' : 'Aún no tienes deudas'}</h3></div>}
        </div>
      </section>
    </>}
    {action && action.mode !== 'schedule' && action.mode !== 'due' && <DebtDialog action={action} currency={currency} onClose={() => setAction(undefined)} onSaved={request.reload} />}
    {action?.mode === 'schedule' && <ScheduleDialog action={action} schedules={request.data?.schedules ?? []} onClose={() => setAction(undefined)} onSaved={() => { request.reload(); setMessage('Fechas de pago guardadas.'); }} />}
    {action?.mode === 'due' && <DueDateDialog debt={action.debt} onClose={() => setAction(undefined)} onSaved={request.reload} />}
  </>;
}

function DebtCard({ debt, currency, onAction }: { debt: Debt; currency: string; onAction: (action: Action) => void }) {
  const status = statuses[debt.status];
  const format = (cents: number) => money(cents / 100, currency);
  return <article className="panel debt-card">
    <div className="panel-head">
      <div><h2>{debt.description}</h2><p className="sub">{debt.entityName} · {paymentLabels[debt.paymentMethod]}</p></div>
      <span className={`pill ${status.tone}`}>{status.name}</span>
    </div>
    <p className="sub"><span className="pill info">{debt.installmentCount ?? 1} {(debt.installmentCount ?? 1) === 1 ? 'cuota' : 'cuotas'}</span>{debt.dueDate && <> · Próximo pago {dateLabel(debt.dueDate)}</>}</p>
    {debt.note && <p className="sub">{debt.note}</p>}
    <dl className="debt-amounts">
      <div><dt>Monto original</dt><dd>{format(debt.originalAmountCents)}</dd></div>
      <div><dt>Abonado</dt><dd>{format(debt.paidAmountCents)}</dd></div>
      <div><dt>Saldo pendiente</dt><dd><strong>{format(debt.remainingAmountCents)}</strong></dd></div>
    </dl>
    <div className="track" role="progressbar" aria-label="Progreso de pago" aria-valuemin={0} aria-valuemax={debt.originalAmountCents}
      aria-valuenow={debt.paidAmountCents} aria-valuetext={`${format(debt.paidAmountCents)} de ${format(debt.originalAmountCents)}`}>
      <i style={{ width: `${debt.paidAmountCents / debt.originalAmountCents * 100}%` }} />
    </div>
    <div className="debt-actions">
      {debt.remainingAmountCents > 0 && <button type="button" className="btn btn-primary btn-sm" onClick={() => onAction({ mode: 'payment', debt })}>Registrar abono</button>}
      <details className="debt-more-actions"><summary className="btn btn-ghost btn-sm">Más acciones</summary><div>
        {debt.remainingAmountCents > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAction({ mode: 'full', debt })}>Pagar total</button>}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAction({ mode: 'history', debt })}>Ver abonos</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAction({ mode: 'calendar', debt })}>Ver calendario</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAction({ mode: 'schedule', entityName: debt.entityName, paymentMethod: debt.paymentMethod })}>Configurar fechas</button>
        {(debt.paymentMethod === 'credit' || debt.expenseId === null) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAction({ mode: 'due', debt })}>Definir día de pago</button>}
        <button type="button" className="btn btn-danger btn-sm" onClick={() => onAction({ mode: 'remove', debt })}>Eliminar deuda</button>
      </div></details>
    </div>
  </article>;
}

function DebtDialog({ action, currency, onClose, onSaved }: { action: Exclude<Action, { mode: 'schedule' } | { mode: 'due' }>; currency: string; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removingPayment, setRemovingPayment] = useState<DebtPayment>();
  const [manualPaymentMethod, setManualPaymentMethod] = useState<PaymentSchedule['paymentMethod']>('credit');
  const [manualEntity, setManualEntity] = useState('');
  const [manualPaymentDay, setManualPaymentDay] = useState<number | ''>('');
  const [manualOccurredOn, setManualOccurredOn] = useState(today());
  const [manualFirstDueOn, setManualFirstDueOn] = useState('');
  const [manualInstallmentCount, setManualInstallmentCount] = useState(1);
  const debt = action.mode === 'create' ? null : action.debt;
  const entities = usePaymentEntities(action.mode === 'create');
  const schedules = usePaymentSchedules(action.mode === 'create');
  const manualSchedule = schedules.find((item) => item.paymentMethod === manualPaymentMethod
    && item.entityName.trim().toLocaleLowerCase('es') === manualEntity.trim().toLocaleLowerCase('es'));
  useEffect(() => {
    if (action.mode !== 'create') return;
    if (!manualSchedule) { setManualPaymentDay(''); setManualFirstDueOn(''); return; }
    if (manualPaymentMethod === 'credit') {
      setManualPaymentDay(manualSchedule.paymentDay);
      setManualFirstDueOn(monthPaymentDate(manualOccurredOn, manualSchedule.paymentDay));
    } else if (manualSchedule.cutoffDay) {
      setManualPaymentDay(manualSchedule.paymentDay);
      setManualFirstDueOn(cardPaymentDate(manualOccurredOn, manualSchedule.cutoffDay, manualSchedule.paymentDay).dueDate);
    }
  }, [action.mode, manualPaymentMethod, manualEntity, manualOccurredOn, manualSchedule]);
  const history = useApi((signal) => action.mode === 'history'
    ? api.get<{ payments: DebtPayment[] }>(paymentPath(action.debt), undefined, { signal })
    : Promise.resolve({ payments: [] }), [action]);
  const calendar = useApi((signal) => action.mode === 'calendar'
    ? api.get<{ installments: NonNullable<Debt['installments']> }>(`${debtPath(action.debt)}/installments`, undefined, { signal })
    : Promise.resolve({ installments: [] }), [action]);
  const format = (cents: number) => money(cents / 100, currency);
  const [amount, setAmount] = useState(debt ? (debt.remainingAmountCents / 100).toFixed(2) : '');
  const [paymentDate] = useState(today);
  const run = async (operation: () => Promise<unknown>, after = onClose) => {
    setError('');
    setBusy(true);
    try {
      await operation();
      onSaved();
      after();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo completar la operación.');
      if (action.mode === 'full') onSaved();
    } finally {
      setBusy(false);
    }
  };
  const titles = { create: 'Nueva deuda manual', payment: 'Registrar abono', full: 'Pagar total', history: 'Historial de abonos', calendar: 'Calendario de cuotas', remove: 'Eliminar deuda' };
  const cancel = <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancelar</button>;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const common = { amount: Number(fields.get('amount')), note: fields.get('note'), paymentMethod: fields.get('paymentMethod') };
    if (action.mode === 'create') {
      void run(() => api.post('/api/debts', { ...common, description: fields.get('description'), entityName: manualEntity, occurredOn: manualOccurredOn, paymentDay: manualPaymentDay === '' ? null : manualPaymentDay,
        installmentCount: manualInstallmentCount, firstInstallmentDueOn: manualFirstDueOn || null }));
    } else if (action.mode === 'payment') {
      void run(() => api.post(paymentPath(action.debt), { ...common, paidOn: fields.get('date') }));
    }
  };

  return <Dialog title={titles[action.mode]} busy={busy} onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {action.mode === 'create' && <form onSubmit={submit}>
      <label className="field">Descripción<input className="input" name="description" required maxLength={120} /></label>
      <div className="form-row">
        <label className="field">Medio de pago<select className="select" name="paymentMethod" value={manualPaymentMethod} onChange={(event) => setManualPaymentMethod(event.target.value as PaymentSchedule['paymentMethod'])}>
          {debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
        </select></label>
        <PaymentEntityField entities={entities} value={manualEntity} onChange={setManualEntity} paymentMethod={manualPaymentMethod} />
      </div>
      {manualPaymentMethod === 'credit' && <label className="field">Día de pago de esta deuda<input className="input" name="paymentDay" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 15" value={manualPaymentDay} onChange={(event) => { const value = event.target.value === '' ? '' : Number(event.target.value); setManualPaymentDay(value); setManualFirstDueOn(value === '' ? '' : monthPaymentDate(manualOccurredOn, value)); }} /><span className="hint">{manualSchedule ? `Según la configuración de ${manualSchedule.entityName}. Puedes ajustarlo solo para esta deuda.` : 'Se repite cada mes y define la fecha de todas las cuotas.'}</span></label>}
      {manualFirstDueOn && <div className="payment-cycle-summary"><span>{manualSchedule ? `Según la configuración de ${manualSchedule.entityName}` : 'Calendario de esta deuda'}</span>{manualPaymentMethod === 'credit_card' && manualSchedule?.cutoffDay ? <><strong>Corte día {manualSchedule.cutoffDay} · Pago día {manualSchedule.paymentDay}</strong><p>Este gasto cierra el {dateLabel(cardPaymentDate(manualOccurredOn, manualSchedule.cutoffDay, manualSchedule.paymentDay).cutoffDate)} y su primer pago es el {dateLabel(manualFirstDueOn)}.</p></> : <><strong>Primer pago: {dateLabel(manualFirstDueOn)}</strong><p>El día {manualPaymentDay} será el mismo para cada cuota.</p></>}</div>}
      {manualPaymentMethod === 'credit_card' && !manualSchedule && <p className="hint">No hay fechas configuradas para esta tarjeta. Puedes definirlas en Configurar fechas o indicar el primer pago si registras varias cuotas.</p>}
      <label className="field">Número de cuotas<input className="input" name="installmentCount" type="number" min="1" max="360" step="1" inputMode="numeric" value={manualInstallmentCount} onChange={(event) => setManualInstallmentCount(Math.max(1, Number(event.target.value) || 1))} required /></label>
      {manualInstallmentCount > 1 && !manualFirstDueOn && <label className="field">Fecha del primer pago<input className="input" name="firstInstallmentDueOn" type="date" min="1990-01-01" max="2100-12-31" value={manualFirstDueOn} onChange={(event) => setManualFirstDueOn(event.target.value)} required /><span className="hint">Necesaria mientras no definas un día de pago.</span></label>}
      <div className="form-row">
        <label className="field">Monto original<input className="input mono" name="amount" type="number" inputMode="decimal" min="0.01" step="0.01" required /></label>
        <label className="field">Fecha de la deuda<input className="input" name="date" type="date" value={manualOccurredOn} onChange={(event) => setManualOccurredOn(event.target.value)} min="1990-01-01" max="2100-12-31" required /></label>
      </div>
      <label className="field">Nota (opcional)<input className="input" name="note" maxLength={300} /></label>
      <div className="modal-actions">{cancel}<button className="btn btn-primary" disabled={busy}>Guardar deuda</button></div>
    </form>}
    {action.mode === 'payment' && debt && <form onSubmit={submit}>
      <p className="msg">{debt.description} · Saldo {format(debt.remainingAmountCents)}</p>
      <label className="field">Monto del abono<input className="input mono" name="amount" type="number" inputMode="decimal"
        min="0.01" max={debt.remainingAmountCents / 100} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required /></label>
      <button type="button" className="btn btn-ghost btn-sm mb" disabled={busy}
        onClick={() => setAmount((debt.remainingAmountCents / 100).toFixed(2))}>Completar saldo</button>
      <div className="form-row">
        <label className="field">Fecha del abono<input className="input" name="date" type="date" defaultValue={today()} min="1990-01-01" max="2100-12-31" required /></label>
        <label className="field">Medio de pago<select className="select" name="paymentMethod" defaultValue="transfer">
          {debtPaymentMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
        </select></label>
      </div>
      <label className="field">Nota (opcional)<input className="input" name="note" maxLength={300} /></label>
      <div className="modal-actions">{cancel}<button className="btn btn-primary" disabled={busy}>Registrar abono</button></div>
    </form>}
    {action.mode === 'full' && debt && <>
      <p className="msg">Confirma el pago de <strong>{format(debt.remainingAmountCents)}</strong> para «{debt.description}».</p>
      <p className="sub">Transferencia bancaria · {dateLabel(paymentDate)}</p>
      <div className="modal-actions">{cancel}<button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(() =>
        api.post(paymentPath(debt), { amount: debt.remainingAmountCents / 100, paidOn: paymentDate, paymentMethod: 'transfer', full: true }))}>Confirmar pago</button></div>
    </>}
    {action.mode === 'remove' && debt && <>
      <p className="msg">Se eliminará «{debt.description}» junto con su historial de abonos{debt.expenseId !== null ? ' y el movimiento original asociado' : ''}.</p>
      <div className="modal-actions">{cancel}<button type="button" className="btn btn-danger" disabled={busy}
        onClick={() => void run(() => debt.expenseId !== null ? api.del(`/api/transactions/${debt.expenseId}`) : api.del(debtPath(debt)))}>Eliminar deuda</button></div>
    </>}
    {action.mode === 'history' && debt && <>
      <p className="msg">{debt.description}</p>
      {removingPayment ? <>
        <p className="msg">Se eliminará el abono de {format(removingPayment.amountCents)} del {dateLabel(removingPayment.paidOn)} y se recalculará el saldo.</p>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setRemovingPayment(undefined); setError(''); }}>Volver</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run(
            () => api.del(`${paymentPath(debt)}/${removingPayment.id}`),
            () => { setRemovingPayment(undefined); history.reload(); })}>Eliminar abono</button>
        </div>
      </> : history.error ? <ErrorView message={history.error} onRetry={history.reload} /> : history.loading ? <p role="status">Cargando abonos…</p>
        : history.data?.payments.length ? <ul className="debt-history">
          {history.data.payments.map((payment) => <li key={payment.id}>
            <div><b>{format(payment.amountCents)}</b><p className="sub">{dateLabel(payment.paidOn)} · {paymentLabels[payment.paymentMethod]}</p>
              {payment.note && <p className="sub">{payment.note}</p>}</div>
            <button type="button" className="btn btn-icon danger" aria-label={`Eliminar abono de ${format(payment.amountCents)} del ${dateLabel(payment.paidOn)}`}
              onClick={() => setRemovingPayment(payment)}><Icon name="trash" /></button>
          </li>)}
        </ul> : <p className="sub">Todavía no hay abonos.</p>}
    </>}
    {action.mode === 'calendar' && debt && <>
      <p className="msg">{debt.description}</p>
      {calendar.loading ? <p role="status">Cargando calendario…</p> : calendar.error ? <ErrorView message={calendar.error} onRetry={calendar.reload} />
        : <ol className="debt-history">{calendar.data?.installments.map((installment) => <li key={installment.id}><div><b>Cuota {installment.installmentNumber} · {format(installment.amountCents)}</b><p className="sub">{dateLabel(installment.dueOn)} · {installment.status === 'paid' ? 'Pagada' : installment.status === 'partial' ? `Parcial · faltan ${format(installment.remainingAmountCents)}` : installment.dueOn < today() ? 'Vencida' : 'Pendiente'}</p></div></li>)}</ol>}
    </>}
  </Dialog>;
}

function ScheduleDialog({ action, schedules, onClose, onSaved }: { action: Extract<Action, { mode: 'schedule' }>; schedules: PaymentSchedule[]; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const entities = usePaymentEntities(true);
  const [entityName, setEntityName] = useState(action.entityName ?? '');
  const [paymentMethod, setPaymentMethod] = useState<PaymentSchedule['paymentMethod']>(action.paymentMethod ?? 'credit');
  const [cutoffDay, setCutoffDay] = useState<number | ''>(''); const [paymentDay, setPaymentDay] = useState<number | ''>('');
  const entityOptions = paymentEntityOptions(paymentMethod, entities, entityName);
  const selected = schedules.find((item) => item.paymentMethod === paymentMethod && item.entityName.trim().toLocaleLowerCase('es') === entityName.trim().toLocaleLowerCase('es'));
  useEffect(() => { setCutoffDay(selected?.cutoffDay ?? ''); setPaymentDay(selected?.paymentDay ?? ''); }, [selected, paymentMethod, entityName]);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('');
    void api.put('/api/debts/schedules', { entityName: entityName.trim(), paymentMethod, cutoffDay: paymentMethod === 'credit_card' ? Number(cutoffDay) : null, paymentDay: Number(paymentDay) })
      .then(() => { onSaved(); onClose(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'No se pudieron guardar las fechas.')).finally(() => setBusy(false));
  };
  return <Dialog title="Configurar fechas" busy={busy} onClose={onClose}><form onSubmit={save}>
    {error && <p className="form-error" role="alert">{error}</p>}<div className="form-row"><label className="field">Medio de pago<select className="select" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PaymentSchedule['paymentMethod'])}>
      {debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}</select></label>
      <label className="field">Entidad<select className="select" value={entityName} onChange={(event) => setEntityName(event.target.value)} required><option value="">Elige una entidad</option>{entityOptions.map((item) => <option key={item} value={item}>{item}{['visa', 'mastercard'].includes(item.toLocaleLowerCase('es')) ? ' (histórica)' : ''}</option>)}</select></label></div>
    <div className="form-row">{paymentMethod === 'credit_card' && <label className="field">Día de corte<input className="input" type="number" min="1" max="31" value={cutoffDay} onChange={(event) => setCutoffDay(event.target.value === '' ? '' : Number(event.target.value))} required /></label>}
      <label className="field">Día de pago mensual<input className="input" type="number" min="1" max="31" value={paymentDay} onChange={(event) => setPaymentDay(event.target.value === '' ? '' : Number(event.target.value))} required /></label></div>
    <p className="hint">Si el mes es más corto, se usa su último día.</p><div className="modal-actions"><button className="btn btn-ghost" type="button" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Guardar fechas</button></div>
  </form></Dialog>;
}

function DueDateDialog({ debt, onClose, onSaved }: { debt: Debt; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError(''); const value = new FormData(event.currentTarget).get('paymentDay');
    void api.patch(debtPath(debt), { paymentDay: value ? Number(value) : null }).then(() => { onSaved(); onClose(); })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'No se pudo actualizar el día.')).finally(() => setBusy(false));
  };
  return <Dialog title="Día de pago" busy={busy} onClose={onClose}><form onSubmit={save}>{error && <p className="form-error" role="alert">{error}</p>}
    <label className="field">Día de pago (opcional)<input className="input" name="paymentDay" type="number" defaultValue={debt.paymentDay ?? ''} min="1" max="31" inputMode="numeric" placeholder="Ej. 15" /><span className="hint">Se repite cada mes.</span></label>
    <div className="modal-actions"><button className="btn btn-ghost" type="button" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Guardar</button></div>
  </form></Dialog>;
}
