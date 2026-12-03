import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Avatar } from '../components/Avatar';
import { FinanceChart } from '../components/FinanceChart';
import { Icon } from '../components/Icon';
import { PersonalFinancePanel } from '../components/PersonalFinancePanel';
import { TransactionModal } from '../components/TransactionModal';
import { PaymentPill } from '../components/PaymentDetails';
import { useAuth } from '../contexts/AuthContext';
import { accent, allBudgetCategories, budgetStatus } from '../finance';
import { useApi } from '../hooks/useApi';
import { dateLabel, money, periodLabel, periodQuery, periodRange, today } from '../lib';
import type { MonthlyTotal, Summary, Transaction } from '../types';

export function DashboardPage() {
  const { period, cutoffDay, settings, categories, sharedHouseholds, hasTransactions, demoEnabled, refresh, revision } = useAuth();
  const [editor, setEditor] = useState<Transaction | 'new' | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [demoError, setDemoError] = useState('');
  const financial = sharedHouseholds ? { visibility: 'personal' } : {};
  const query = { ...periodQuery(period!), ...financial };
  const deps = [period?.year, period?.month, cutoffDay, sharedHouseholds, revision];
  const summary = useApi((signal) => api.get<Summary>('/api/reports/summary', { ...query, today: today() }, { signal }), deps);
  const recent = useApi((signal) => api.get<{ items: Transaction[] }>('/api/transactions', { ...periodRange(period!, { cutoffDay }), ...financial, limit: 8 }, { signal }), deps);
  const monthly = useApi((signal) => api.get<{ months: MonthlyTotal[] }>('/api/reports/monthly', query, { signal }), deps);
  const error = summary.error || recent.error || monthly.error;
  if (error) return <Error message={error} onRetry={() => { summary.reload(); recent.reload(); monthly.reload(); }} />;
  if (!summary.data || !recent.data || !monthly.data) return <Loading />;

  const data = summary.data;
  const currency = data.settings?.currency ?? settings?.currency ?? 'COP';
  const alert = data.settings?.alertPct ?? settings?.alertPct ?? 80;
  const amount = (value: number) => money(value, currency);
  const hasBudget = data.budgetTotal > 0;
  const used = data.pct ?? 0;
  const over = hasBudget && data.spent > data.budgetTotal;
  const label = periodLabel(period!, cutoffDay);
  const all = allBudgetCategories(data, categories, sharedHouseholds).sort((left, right) =>
    right.spent - left.spent || right.budget - left.budget);
  const spent = all.filter((category) => category.spent > 0);
  const exceeded = all.filter((category) => category.budget > 0 && category.spent > category.budget);
  const denominator = Math.max(data.budgetTotal, data.spent) || 1;
  const seedDemo = async () => {
    setSeeding(true);
    setDemoError('');
    try {
      await api.post('/api/data/demo', { today: today() });
      await refresh();
    } catch (cause) {
      setDemoError(cause instanceof globalThis.Error ? cause.message : 'No se pudieron cargar los datos de ejemplo.');
    } finally { setSeeding(false); }
  };

  return <>
    <div className="page-head"><div><h1>Resumen</h1><p>Personal · {label} · {currency}</p></div>
      <div className="actions">
        {sharedHouseholds && <PersonalFinancePanel compact onSaved={summary.reload} />}
        <button type="button" className="btn btn-primary hide-mobile" onClick={() => setEditor('new')}><Icon name="plus" />Nuevo movimiento</button>
      </div>
    </div>
    {data.txCount === 0 && <div className="panel mb"><div className="empty"><div className="em">👋</div><h3>Sin movimientos personales en este período</h3>
      <p>Anota un gasto o un ingreso y verás aquí tu presupuesto, gráficos y alertas.</p>
      <div className="actions centered-actions"><button type="button" className="btn btn-primary" onClick={() => setEditor('new')}><Icon name="plus" />Registrar movimiento</button>
        {demoEnabled && !hasTransactions && <button type="button" className="btn btn-ghost" disabled={seeding} onClick={() => void seedDemo()}>Cargar datos de ejemplo</button>}
      </div>{demoError && <p className="form-error" role="alert">{demoError}</p>}
    </div></div>}
    {hasBudget && used > 100 ? <div className="alert bad" role="alert"><Icon name="alert" /><span>Superaste el presupuesto del período: llevas el <b>{used}%</b> ({amount(data.spent - data.budgetTotal)} de más).</span></div>
      : hasBudget && used >= alert && <div className="alert warn" role="alert"><Icon name="alert" /><span>Atención: ya usaste el <b>{used}%</b> del presupuesto del período.</span></div>}
    {exceeded.length > 0 && <div className="alert warn"><Icon name="alert" /><span>Categorías excedidas: {exceeded.map(({ emoji, name }) => `${emoji} ${name}`).join(', ')}.</span></div>}
    {data.antTotal > 0 && <div className="alert info"><Icon name="info" /><span>🐜 Gastos hormiga del período: <b>{amount(data.antTotal)}</b> en {data.antCount} compra(s).</span></div>}
    <section className="hero" aria-label="Estado del presupuesto">
      <div className="hero-top">
        <div><div className="label">{!hasBudget ? 'Sin presupuesto configurado' : over ? 'Excedido sobre el presupuesto' : 'Disponible del presupuesto'}</div>
          <div className={`figure ${over ? 'bad' : ''}`}>{amount(hasBudget ? Math.abs(data.available ?? 0) : 0)}</div>
          <div className="caption">{hasBudget ? <>{used}% usado de <span className="mono">{amount(data.budgetTotal)}</span> presupuestados{(data.monthlyBudget ?? 0) > 0 ? ' este mes' : ' por categorías'}</>
            : <>Aún no defines presupuesto.{!sharedHouseholds && <> <Link to="/config">Configúralo aquí</Link>.</>}</>}</div>
        </div>
        <dl className="mini-stats">
          <Stat name="Gastado" value={amount(data.spent)} tone="neg" />
          <Stat name="Ingresos" value={amount(data.income)} tone="pos" />
          <Stat name="Balance" value={money(data.balance, currency, true)} tone={data.balance >= 0 ? 'pos' : 'neg'} />
          <Stat name="Movimientos" value={String(data.txCount)} />
        </dl>
      </div>
      {hasBudget && data.spent > 0 ? <div className="budget-bar"><div className="budget-track-wrap">
        {alert < 100 && <span className="alert-tick" style={{ left: `${alert * data.budgetTotal / denominator}%` }} data-label={`${alert}%`} />}
        <div className="budget-track" role="img" aria-label={`Gastos del período por categoría; ${used}% del presupuesto utilizado`}>
          {spent.map((category) => <span key={category.name} style={{ ...accent(category.color), width: `${category.spent / denominator * 100}%` }} title={`${category.name}: ${amount(category.spent)}`} />)}
        </div>
      </div><div className="bar-legend"><span>Distribución de los gastos:</span>{spent.slice(0, 5).map((category) => <span key={category.name}><i style={accent(category.color)} />{category.name} {Math.round(category.spent / data.spent * 100)}%</span>)}</div></div>
      : !data.spent && <p className="hero-empty">Sin gastos en este período.</p>}
    </section>
    <div className="grid-2 wide-left">
      <section className="panel" aria-label="Presupuesto por categoría">
        <div className="panel-head"><h2>Presupuesto por categoría</h2><Link className="sub" to="/reportes">Ver detalle</Link></div>
        {all.map((category) => {
          const status = budgetStatus(category.spent, category.budget, alert);
          const width = Math.min(100, status.percent ?? 0);
          return <div className="cat-row" key={category.id ?? category.name}>
            <div className="top"><span className="name"><span className="dot" style={accent(category.color)} /><span className="t">{category.emoji} {category.name}</span></span>
              <span className="nums"><b>{amount(category.spent)}</b>{category.budget ? ` / ${amount(category.budget)}` : ' · Sin presupuesto'}</span></div>
            {category.budget > 0 && <div className={`track ${status.track}`} style={accent(category.color)} role="progressbar" aria-valuenow={width} aria-valuemin={0} aria-valuemax={100} aria-label={category.name}><i style={{ width: `${width}%` }} /></div>}
          </div>;
        })}
      </section>
      <section className="panel"><div className="panel-head"><h2>Gasto diario</h2><span className="sub">Últimos 14 días</span></div>
        <FinanceChart id="daily-chart" label="Gasto diario de los últimos 14 días" data={{ kind: 'daily', values: data.daily ?? [], currency }} />
      </section>
    </div>
    <section className="panel mb"><div className="panel-head"><h2>Evolución mensual</h2><span className="sub">Últimos 6 meses</span></div>
      <FinanceChart id="personal-monthly-chart" label="Ingresos y gastos personales por mes" data={{ kind: 'monthly', values: monthly.data.months, cutoffDay, currency }} />
    </section>
    <section className="panel"><div className="panel-head"><h2>Últimos movimientos</h2><Link className="sub" to="/gastos">Ver todos</Link></div>
      <div className="tx-list">{recent.data.items.length ? recent.data.items.map((transaction) =>
        <TransactionRow key={transaction.id} transaction={transaction} currency={currency} onClick={transaction.canEdit === false ? undefined : () => setEditor(transaction)} />)
        : <div className="empty"><p>Sin movimientos en este período.</p></div>}</div>
    </section>
    {editor && <TransactionModal transaction={editor === 'new' ? undefined : editor} onClose={() => setEditor(null)} onSaved={refresh} />}
  </>;
}

export const Loading = () => <div className="stack" role="status" aria-label="Cargando sección"><div className="skeleton" style={{ height: 150 }} /><div className="skeleton" style={{ height: 260 }} /></div>;
export const Error = ({ message, onRetry }: { message: string; onRetry?: () => void }) => <div className="panel"><div className="empty"><div className="em">⚠️</div><h3>No pudimos cargar esta sección</h3><p>{message}</p>{onRetry && <button type="button" className="btn btn-primary" onClick={onRetry}>Reintentar</button>}</div></div>;

function Stat({ name, value, tone }: { name: string; value: string; tone?: 'neg' | 'pos' }) {
  return <div><dt>{name}</dt><dd className={tone}>{value}</dd></div>;
}

export function TransactionRow({ transaction, currency, onClick }: { transaction: Transaction; currency: string; onClick?: () => void }) {
  const { category, member } = transaction;
  const description = transaction.description || transaction.categoryName || category?.name || 'Sin descripción';
  const subtitle = [category?.name, member?.name, dateLabel(transaction.date), transaction.authorName && `Registrado por ${transaction.authorName}`].filter(Boolean).join(' · ');
  const content = <>
    <span className="tx-ico" style={accent(transaction.categoryColor ?? category?.color ?? '#64748b')}>{transaction.categoryEmoji ?? category?.emoji ?? '•'}</span>
    <span className="tx-body"><span className="tx-title"><span className="tx-text">{description}</span>{transaction.isAnt && <span className="pill" title="Gasto hormiga">🐜 hormiga</span>}</span>
      <span className="tx-sub">{member && <Avatar name={member.name} value={member.avatar} size={20} color={member.color} showDefault />}{subtitle}</span>
      <PaymentPill transaction={transaction} /></span>
    <span className={`amt ${transaction.type === 'gasto' ? 'neg' : 'pos'}`}>{transaction.type === 'gasto' ? '−' : '+'}{money(transaction.amount, currency)}</span>
  </>;
  return onClick ? <button className="tx" type="button" aria-label={`Editar ${description}`} onClick={onClick}>{content}</button> : <div className="tx">{content}</div>;
} 
