import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api';
import { Dialog } from '../components/Dialog';
import { InstallmentSelect } from '../components/InstallmentSelect';
import { Icon } from '../components/Icon';
import { debtMethods, debtPaymentMethods, paymentEntityOptions, PaymentEntityField, paymentLabels, usePaymentEntities, usePaymentSchedules } from '../components/PaymentDetails';
import { useAuth } from '../contexts/AuthContext';
import { useApi } from '../hooks/useApi';
import { dateLabel, money, today } from '../lib';
import type { Debt, DebtList, DebtPayment, DebtStatus, PaymentSchedule } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';

type Action = { mode: 'create' } | { mode: 'payment' | 'full' | 'history' | 'calendar' | 'remove'; debt: Debt }
  | { mode: 'schedule'; entityName?: string; paymentMethod?: PaymentSchedule['paymentMethod'] } | { mode: 'due'; debt: Debt }
  | { mode: 'cardPayment'; entityName: string; remainingAmountCents: number; full?: boolean };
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
  const selectedEntity = byEntity.find((item) => item.entityName.trim().toLocaleLowerCase('es') === entity.trim().toLocaleLowerCase('es'));
  const selectedDueThisMonth = summary?.dueThisMonthByEntity?.filter((item) => item.entityName.trim().toLocaleLowerCase('es') === entity.trim().toLocaleLowerCase('es'))
    .reduce((total, item) => total + item.amount, 0) ?? 0;
  const selectedMethodSections = debtMethods.map((method) => ({
    paymentMethod: method,
    totals: summary?.byEntityMethod?.find((item) => item.paymentMethod === method
      && item.entityName.trim().toLocaleLowerCase('es') === entity.trim().toLocaleLowerCase('es')),
    debts: (request.data?.items ?? []).filter((debt) => debt.paymentMethod === method),
  })).filter((section) => section.totals && section.totals.totalOriginal > 0 && (!paymentMethod || paymentMethod === section.paymentMethod));
  const upcoming = useMemo(() => {
    const grouped = new Map<string, { entityName: string; paymentMethod: Debt['paymentMethod']; dueDate: string; amountCents: number; paymentCount: number; debt: Debt; overdue: boolean }>();
    for (const debt of request.data?.items ?? []) {
      if (!debt.dueDate || debt.status === 'paid') continue;
      const key = `${debt.entityName.trim().toLocaleLowerCase('es')}:${debt.paymentMethod}:${debt.dueDate}`;
      const current = grouped.get(key);
      const amountCents = debt.nextPaymentAmountCents ?? debt.remainingAmountCents;
      if (current) {
        current.amountCents += amountCents;
        current.paymentCount++;
        current.overdue ||= debt.dueStatus === 'overdue';
      } else grouped.set(key, { entityName: debt.entityName, paymentMethod: debt.paymentMethod, dueDate: debt.dueDate,
        amountCents, paymentCount: 1, debt, overdue: debt.dueStatus === 'overdue' });
    }
    return [...grouped.values()].sort((left, right) => left.dueDate.localeCompare(right.dueDate)).slice(0, 4);
  }, [request.data?.items]);
  const openEntity = (name: string) => {
    setStatus(''); setPaymentMethod(''); setSort(''); setSearch(''); setQuery(''); setEntity(name);
  };
  const returnToDebts = () => {
    setEntity(''); setStatus(''); setPaymentMethod(''); setSort(''); setSearch(''); setQuery('');
  };

  return <>
    <div className="page-head">
      {entity ? <div><button type="button" className="btn btn-ghost btn-sm debt-back" onClick={returnToDebts}>← Volver a Deudas</button><h1>{selectedEntity?.entityName ?? entity}</h1><p>Historial de la entidad · {currency}</p></div>
        : <div><h1>Deudas</h1><p>Solo tú · {currency}</p></div>}
      <div className="actions"><button type="button" className="btn btn-ghost" onClick={() => setAction(entity ? { mode: 'schedule', entityName: selectedEntity?.entityName ?? entity } : { mode: 'schedule' })}>Configurar fechas</button>
        <button type="button" className="btn btn-primary" onClick={() => setAction({ mode: 'create' })}><Icon name="plus" />Nueva deuda manual</button></div>
    </div>
    {message && <p className="form-ok" role="status">{message}</p>}
    {request.error ? <ErrorView message={request.error} onRetry={request.reload} /> : !summary ? <Loading /> : <>
      {!entity ? <>
        <dl className="kpis debt-kpis">
          <div className="kpi"><dt>Por pagar este mes</dt><dd>{money(summary.dueThisMonth ?? 0, currency)}</dd></div>
          <div className="kpi"><dt>Vencido de meses anteriores</dt><dd>{money(summary.overdueFromPreviousMonths ?? 0, currency)}</dd></div>
          <div className="kpi"><dt>Saldo total pendiente</dt><dd>{money(summary.totalRemaining, currency)}</dd></div>
        </dl>
        {!!summary.dueThisMonthByEntity?.length && <p className="sub debt-monthly-breakdown">Este mes: {summary.dueThisMonthByEntity.map((item) => `${item.entityName} · ${paymentLabels[item.paymentMethod]} ${money(item.amount, currency)}`).join(' · ')}</p>}
        {upcoming.length > 0 && <section className="panel debt-upcoming"><div className="panel-head"><h2>Próximos pagos</h2></div>
          <div className="debt-upcoming-list">{upcoming.map((payment) => <button type="button" key={`${payment.entityName}:${payment.paymentMethod}:${payment.dueDate}`} className={`debt-upcoming-row ${payment.overdue ? 'is-overdue' : ''}`}
            aria-label={`Abrir historial de ${payment.entityName}, ${paymentLabels[payment.paymentMethod]}, ${payment.paymentCount} ${payment.paymentCount === 1 ? 'compra' : 'compras'}, próximo pago ${dateLabel(payment.dueDate)}`} onClick={() => openEntity(payment.entityName)}>
            <span className="debt-upcoming-date"><small>Próximo pago</small><time dateTime={payment.dueDate}>{dateLabel(payment.dueDate)}</time></span><span className="debt-upcoming-entity"><b>{payment.entityName}</b><small>{paymentLabels[payment.paymentMethod]} · {payment.paymentCount} {payment.paymentCount === 1 ? 'compra' : 'compras'}</small></span><strong>{money(payment.amountCents / 100, currency)}</strong><Icon name="right" />
          </button>)}</div></section>}
        {byEntity.length > 0 && <section className="panel">
          <div className="panel-head"><h2>Por entidad</h2></div>
          <div className="debt-entities">{byEntity.map((item) => <article key={item.entityName} className="debt-entity-card">
            <div className="debt-entity-header"><button className="debt-entity-head" type="button" aria-label={`Abrir historial de ${item.entityName}`} onClick={() => openEntity(item.entityName)}>
              <b>{item.entityName}</b><Icon name="right" />
            </button><div className="debt-entity-summary"><span><small>Saldo pendiente</small><strong>{money(item.totalRemaining, currency)}</strong></span>
              <button className="btn btn-link debt-entity-config" type="button" aria-label={`Configurar fechas de ${item.entityName}`} onClick={() => setAction({ mode: 'schedule', entityName: item.entityName })}><Icon name="calendar" />Configurar fechas</button>
            </div></div>
            <div className="debt-entity-methods">{item.schedules?.map((schedule) => {
              const methodTotals = summary.byEntityMethod?.find((totals) => totals.entityName === item.entityName && totals.paymentMethod === schedule.paymentMethod);
              const dueThisMonth = summary.dueThisMonthByEntity?.find((due) => due.entityName === item.entityName && due.paymentMethod === schedule.paymentMethod)?.amount ?? 0;
              return <div className="debt-entity-method" key={schedule.paymentMethod}>
                <div><b>{paymentLabels[schedule.paymentMethod]}</b><p>{schedule.paymentMethod === 'credit_card' ? `Corte día ${schedule.cutoffDay} · Pago día ${schedule.paymentDay}` : `Pago día ${schedule.paymentDay}`}</p></div>
                <div className="debt-entity-method-amounts">
                  <p><span>{schedule.paymentMethod === 'credit_card' ? 'Saldo usado de la tarjeta' : 'Saldo pendiente'}</span><strong>{money(methodTotals?.totalRemaining ?? 0, currency)}</strong></p>
                  <p><span>Por pagar este mes</span><strong>{money(dueThisMonth, currency)}</strong></p>
                </div>
              </div>;
            })}</div>
          </article>)}</div>
        </section>}
      </> : <section aria-label={`Historial de ${selectedEntity?.entityName ?? entity}`}>
        <dl className="kpis debt-kpis debt-entity-kpis">
          <div className="kpi"><dt>Saldo pendiente</dt><dd>{money(selectedEntity?.totalRemaining ?? 0, currency)}</dd></div>
          <div className="kpi"><dt>Por pagar este mes</dt><dd>{money(selectedDueThisMonth, currency)}</dd></div>
        </dl>
        <div className="toolbar debt-filters debt-detail-filters">
          <label className="debt-filter-search">Buscar en {selectedEntity?.entityName ?? entity}<input className="input" type="search" placeholder="Descripción" aria-label="Buscar deudas"
            value={search} maxLength={120} onChange={(event) => setSearch(event.target.value)} /></label>
          <label>Estado<select className="select" aria-label="Estado" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">Todas</option><option value="active">Pendientes</option><option value="paid">Pagadas</option>
          </select></label>
          <label>Medio de pago<select className="select" aria-label="Medio de pago" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
            <option value="">Todos los medios</option>
            {debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
          </select></label>
        </div>
        <div aria-busy={request.loading}>{request.loading ? <Loading /> : selectedMethodSections.length ? <div className="debt-method-sections">{selectedMethodSections.map((section) => <section key={section.paymentMethod} className="panel debt-method-history" aria-label={`${paymentLabels[section.paymentMethod]} de ${selectedEntity?.entityName ?? entity}`}>
          <div className="panel-head"><div><h2>{paymentLabels[section.paymentMethod]}</h2><p className="sub">Historial de {selectedEntity?.entityName ?? entity}</p></div></div>
          <dl className="kpis debt-method-kpis">
            <div className="kpi"><dt>Por pagar este mes</dt><dd>{money(section.totals!.dueThisMonth, currency)}</dd></div>
            <div className="kpi"><dt>Saldo total pendiente</dt><dd>{money(section.totals!.totalRemaining, currency)}</dd></div>
            {section.totals!.overdueFromPreviousMonths > 0 && <div className="kpi"><dt>Vencido de meses anteriores</dt><dd>{money(section.totals!.overdueFromPreviousMonths, currency)}</dd></div>}
          </dl>
          {section.paymentMethod === 'credit_card' && section.totals!.totalRemaining > 0 && <div className="debt-actions debt-card-total-actions"><button type="button" className="btn btn-primary btn-sm" onClick={() => setAction({ mode: 'cardPayment', entityName: selectedEntity?.entityName ?? entity, remainingAmountCents: Math.round(section.totals!.totalRemaining * 100) })}>Registrar abono a tarjeta</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => setAction({ mode: 'cardPayment', entityName: selectedEntity?.entityName ?? entity, remainingAmountCents: Math.round(section.totals!.totalRemaining * 100), full: true })}>Pagar total de tarjeta</button></div>}
          {section.totals!.withoutPaymentDate > 0 && <p className="sub debt-no-payment-date">Sin fecha de pago: {money(section.totals!.withoutPaymentDate, currency)} incluido en el saldo total.</p>}
          {section.debts.length ? <div className="debt-grid">{section.debts.map((debt) => <DebtCard key={debt.id} debt={debt} currency={currency} onAction={setAction} />)}</div>
            : <p className="sub debt-method-empty">No hay movimientos con los filtros seleccionados.</p>}
        </section>)}</div> : <div className="panel empty"><h3>No hay deudas de esta entidad con estos filtros</h3></div>}</div>
      </section>}
    </>}
    {action && action.mode !== 'schedule' && action.mode !== 'due' && action.mode !== 'cardPayment' && <DebtDialog action={action} currency={currency} onClose={() => setAction(undefined)} onSaved={request.reload} />}
    {action?.mode === 'schedule' && <ScheduleDialog action={action} schedules={request.data?.schedules ?? []} onClose={() => setAction(undefined)} onSaved={() => { request.reload(); setMessage('Fechas de pago guardadas.'); }} />}
    {action?.mode === 'due' && <DueDateDialog debt={action.debt} onClose={() => setAction(undefined)} onSaved={request.reload} />}
    {action?.mode === 'cardPayment' && <CardPaymentDialog action={action} currency={currency} onClose={() => setAction(undefined)} onSaved={request.reload} />}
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
    <p className="sub">{dateLabel(debt.occurredOn)}</p>
    <p className="sub"><span className="pill info">{(debt.installmentCount ?? 1) === 1 ? '1 cuota' : `Cuota ${debt.nextInstallmentNumber ?? 1} de ${debt.installmentCount}`}</span>{debt.dueDate ? <> · Próximo pago {dateLabel(debt.dueDate)} · {format(debt.nextPaymentAmountCents ?? debt.remainingAmountCents)}</> : <> · Sin fecha de pago</>}</p>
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
      {debt.remainingAmountCents > 0 && debt.paymentMethod !== 'credit_card' && <button type="button" className="btn btn-primary btn-sm" onClick={() => onAction({ mode: 'payment', debt })}>Registrar abono</button>}
      <button type="button" className="btn btn-danger btn-sm" onClick={() => onAction({ mode: 'remove', debt })}>Eliminar deuda</button>
    </div>
  </article>;
}

function CardPaymentDialog({ action, currency, onClose, onSaved }: { action: Extract<Action, { mode: 'cardPayment' }>; currency: string; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const total = action.remainingAmountCents / 100;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('');
    const fields = new FormData(event.currentTarget);
    try { await api.post('/api/debts/card-payments', { entityName: action.entityName, amount: Number(fields.get('amount')), paidOn: fields.get('date'), paymentMethod: fields.get('paymentMethod'), note: fields.get('note'), full: Boolean(action.full) }); onSaved(); onClose(); }
    catch (err) { setError(err instanceof Error ? err.message : 'No se pudo registrar el pago.'); } finally { setBusy(false); }
  };
  return <Dialog title={action.full ? `Pagar total · ${action.entityName}` : `Abonar a tarjeta · ${action.entityName}`} onClose={onClose} busy={busy}>
    <p className="sub">El pago se distribuye desde la cuota pendiente más próxima entre todas las compras de esta tarjeta.</p>
    <form className="form-grid" onSubmit={submit}>
      <p className="payment-cycle-summary"><span>Saldo total de la tarjeta</span><strong>{money(total, currency)}</strong></p>
      <label className="field">Monto del abono<input className="input" name="amount" type="number" min="0.01" step="0.01" defaultValue={action.full ? total : ''} readOnly={action.full} required /></label>
      <div className="form-row"><label className="field">Fecha del abono<input className="input" name="date" type="date" defaultValue={today()} required /></label><label className="field">Medio de pago<select className="select" name="paymentMethod" defaultValue="transfer">{debtPaymentMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}</select></label></div>
      <label className="field">Nota (opcional)<input className="input" name="note" maxLength={300} /></label>
      {error && <p className="form-error">{error}</p>}<div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{action.full ? 'Pagar total de tarjeta' : 'Registrar abono'}</button></div>
    </form>
  </Dialog>;
}

function DebtDialog({ action, currency, onClose, onSaved }: { action: Exclude<Action, { mode: 'schedule' } | { mode: 'due' } | { mode: 'cardPayment' }>; currency: string; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removingPayment, setRemovingPayment] = useState<DebtPayment>();
  const [manualPaymentMethod, setManualPaymentMethod] = useState<PaymentSchedule['paymentMethod']>('credit');
  const [manualEntity, setManualEntity] = useState('');
  const [manualPaymentDay, setManualPaymentDay] = useState<number | ''>('');
  const [manualCutoffDay, setManualCutoffDay] = useState<number | ''>('');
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
    if (!manualSchedule) { setManualPaymentDay(''); setManualCutoffDay(''); setManualFirstDueOn(''); return; }
    if (manualPaymentMethod === 'credit') {
      setManualPaymentDay(manualSchedule.paymentDay);
    } else if (manualSchedule.cutoffDay) {
      setManualCutoffDay(manualSchedule.cutoffDay); setManualPaymentDay(manualSchedule.paymentDay);
    }
  }, [action.mode, manualPaymentMethod, manualEntity, manualSchedule]);
  useEffect(() => {
    if (action.mode !== 'create') return;
    if (manualPaymentMethod === 'credit') setManualFirstDueOn(manualPaymentDay === '' ? '' : monthPaymentDate(manualOccurredOn, manualPaymentDay));
    else setManualFirstDueOn(manualCutoffDay === '' || manualPaymentDay === '' ? '' : cardPaymentDate(manualOccurredOn, manualCutoffDay, manualPaymentDay).dueDate);
  }, [action.mode, manualPaymentMethod, manualOccurredOn, manualCutoffDay, manualPaymentDay]);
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
      void run(async () => {
        const newSchedule = !manualSchedule && manualEntity.trim();
        if (newSchedule && manualPaymentMethod === 'credit_card' && (manualCutoffDay === '') !== (manualPaymentDay === '')) {
          throw new Error('Indica los días de corte y pago para guardar esta configuración.');
        }
        return api.post('/api/debts', { ...common, description: fields.get('description'), entityName: manualEntity, occurredOn: manualOccurredOn,
          paymentDay: manualPaymentDay === '' ? null : manualPaymentDay, installmentCount: manualInstallmentCount,
          firstInstallmentDueOn: manualFirstDueOn || null,
          ...(newSchedule && manualPaymentDay !== '' ? { newPaymentSchedule: {
            cutoffDay: manualPaymentMethod === 'credit_card' ? manualCutoffDay : null, paymentDay: manualPaymentDay,
          } } : {}),
        });
      });
    } else if (action.mode === 'payment') {
      void run(() => api.post(paymentPath(action.debt), { ...common, paidOn: fields.get('date') }));
    }
  };

  return <Dialog title={titles[action.mode]} busy={busy} onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {action.mode === 'create' && <form onSubmit={submit}>
      <label className="field">Descripción<input className="input" name="description" required maxLength={120} /></label>
      <div className="form-row">
        <label className="field">Medio de pago<select className="select" name="paymentMethod" value={manualPaymentMethod} onChange={(event) => { const method = event.target.value as PaymentSchedule['paymentMethod']; setManualPaymentMethod(method); setManualInstallmentCount((current) => Math.min(current, method === 'credit_card' ? 36 : 48)); }}>
          {debtMethods.map((method) => <option key={method} value={method}>{paymentLabels[method]}</option>)}
        </select></label>
        <PaymentEntityField entities={entities} value={manualEntity} onChange={setManualEntity} paymentMethod={manualPaymentMethod} />
      </div>
      {manualPaymentMethod === 'credit' && <label className="field">Día de pago de esta deuda<input className="input" name="paymentDay" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 15" value={manualPaymentDay} onChange={(event) => setManualPaymentDay(event.target.value === '' ? '' : Number(event.target.value))} /><span className="hint">{manualSchedule ? `Según la configuración de ${manualSchedule.entityName}. Puedes ajustarlo solo para esta deuda.` : 'Al guardar, se usará como predeterminado para futuros movimientos de esta entidad.'}</span></label>}
      {manualPaymentMethod === 'credit_card' && !manualSchedule && <><div className="form-row"><label className="field">Día de corte<input className="input" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 20" value={manualCutoffDay} onChange={(event) => setManualCutoffDay(event.target.value === '' ? '' : Number(event.target.value))} /></label>
        <label className="field">Día de pago<input className="input" type="number" min="1" max="31" inputMode="numeric" placeholder="Ej. 5" value={manualPaymentDay} onChange={(event) => setManualPaymentDay(event.target.value === '' ? '' : Number(event.target.value))} /></label></div><p className="hint">Al guardar ambos días, quedarán como predeterminados para esta tarjeta.</p></>}
      {manualFirstDueOn && <div className="payment-cycle-summary"><span>{manualSchedule ? `Según la configuración de ${manualSchedule.entityName}` : 'Calendario de esta deuda'}</span>{manualPaymentMethod === 'credit_card' && manualCutoffDay !== '' ? <><strong>Corte día {manualCutoffDay} · Pago día {manualPaymentDay}</strong><p>Este gasto cierra el {dateLabel(cardPaymentDate(manualOccurredOn, manualCutoffDay, manualPaymentDay as number).cutoffDate)} y su primer pago es el {dateLabel(manualFirstDueOn)}.</p></> : <><strong>Primer pago: {dateLabel(manualFirstDueOn)}</strong><p>El día {manualPaymentDay} será el mismo para cada cuota.</p></>}</div>}
      {manualPaymentMethod === 'credit_card' && !manualSchedule && <p className="hint">Si no indicas ambos días, puedes continuar sin guardar una configuración.</p>}
      <InstallmentSelect method={manualPaymentMethod} value={manualInstallmentCount} onChange={setManualInstallmentCount} />
      {manualInstallmentCount > 1 && (manualPaymentDay === '' || (manualPaymentMethod === 'credit_card' && manualCutoffDay === '')) && <label className="field">Fecha del primer pago<input className="input" name="firstInstallmentDueOn" type="date" min="1990-01-01" max="2100-12-31" value={manualFirstDueOn} onChange={(event) => setManualFirstDueOn(event.target.value)} required /><span className="hint">Necesaria mientras no definas un día de pago.</span></label>}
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
