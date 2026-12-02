import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { FinanceChart } from '../components/FinanceChart';
import { Icon } from '../components/Icon';
import { ReportExport } from '../components/ReportExport';
import { useAuth } from '../contexts/AuthContext';
import { accent, allBudgetCategories, budgetStatus } from '../finance';
import { useApi } from '../hooks/useApi';
import { money, periodLabel, periodQuery, today } from '../lib';
import type { MonthlyTotal, Summary } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';

const historyMonths = new Map<string, number>();

export function ReportsPage() {
  const { scope, householdId } = useAuth();
  return <ReportsView key={`${scope}:${householdId ?? ''}`} />;
}

function ReportsView() {
  const { user, period, settings, categories, cutoffDay, householdId, scope, sharedHouseholds, revision } = useAuth();
  const [months, setMonths] = useState(() => historyMonths.get(user?.id ?? '') ?? 6);
  const [exporting, setExporting] = useState(false);
  const personal = !sharedHouseholds || scope === 'personal';
  const query = { ...periodQuery(period!), ...(sharedHouseholds ? { visibility: scope, householdId: scope === 'shared' ? householdId : undefined } : {}) };
  const deps = [period?.year, period?.month, scope, householdId, revision];
  const summary = useApi((signal) => api.get<Summary>('/api/reports/summary', { ...query, today: today() }, { signal }), deps);
  const monthly = useApi((signal) => api.get<{ months: MonthlyTotal[] }>('/api/reports/monthly', { ...query, months }, { signal }), [...deps, months]);
  const error = summary.error || monthly.error;
  if (error) return <ErrorView message={error} onRetry={() => { summary.reload(); monthly.reload(); }} />;
  if (!summary.data || !monthly.data) return <Loading />;

  const data = summary.data;
  const currency = data.settings?.currency ?? settings?.currency ?? 'COP';
  const alert = data.settings?.alertPct ?? settings?.alertPct ?? 80;
  const amount = (value: number) => money(value, currency);
  const label = periodLabel(period!, cutoffDay);
  const context = personal ? 'Personal' : 'Del hogar';
  const all = allBudgetCategories(data, categories, sharedHouseholds && personal);
  const ranked = all.filter((category) => category.spent > 0).sort((left, right) => right.spent - left.spent).slice(0, 6);
  const maximum = ranked[0]?.spent || 1;
  return <>
    <div className="page-head"><div><h1>Reportes</h1><p>{context} · {label} · {currency}</p></div>
      <div className="actions"><button type="button" className="btn btn-ghost" aria-haspopup="dialog" disabled={summary.loading || monthly.loading} onClick={() => setExporting(true)}><Icon name="download" />Exportar período</button></div>
    </div>
    {sharedHouseholds && householdId && <nav className="household-scope mb" aria-label="Contexto financiero">
      <Link to="/reportes" className={`btn ${personal ? 'btn-primary' : 'btn-ghost'}`} aria-current={personal ? 'page' : undefined}>Personal</Link>
      <Link to="/reportes?visibility=shared" className={`btn ${personal ? 'btn-ghost' : 'btn-primary'}`} aria-current={personal ? undefined : 'page'}>Del hogar</Link>
    </nav>}
    <div className="kpis">
      <Kpi label="Presupuesto mensual" value={amount((data.monthlyBudget ?? 0) > 0 ? data.monthlyBudget! : data.categoryBudgetTotal ?? data.budgetTotal)} />
      <Kpi label="Gastado" value={amount(data.spent)} tone="danger" />
      <Kpi label="Ingresos" value={amount(data.income)} tone="brand" />
      <Kpi label="Balance" value={money(data.balance, currency, true)} tone={data.balance >= 0 ? 'brand' : 'danger'} />
      <Kpi label="Gastos hormiga" value={amount(data.antTotal)} />
    </div>
    <div className="grid-2 wide-left">
      <section className="panel"><div className="panel-head"><h2>Evolución mensual</h2>
        <label className="sr-only" htmlFor="report-months">Meses a mostrar</label>
        <select className="select inline-select" id="report-months" value={months} onChange={(event) => {
          const next = Number(event.target.value);
          if (user) historyMonths.set(user.id, next);
          setMonths(next);
        }}>{[6, 12].map((n) => <option key={n} value={n}>Últimos {n} meses</option>)}</select>
      </div><FinanceChart id="monthly-chart" className="tall" label="Gastos e ingresos por mes" data={{ kind: 'monthly', values: monthly.data.months, currency, cutoffDay }} /></section>
      <section className="panel"><div className="panel-head"><h2>Top categorías</h2><span className="sub">{label}</span></div>
        {ranked.length ? ranked.map((category) => <div className="cat-row" key={category.id ?? category.name}>
          <div className="top"><span className="name"><span className="dot" style={accent(category.color)} /><span className="t">{category.emoji} {category.name}</span></span><span className="nums"><b>{amount(category.spent)}</b></span></div>
          <div className="track" style={accent(category.color)}><i style={{ width: `${category.spent / maximum * 100}%` }} /></div>
        </div>) : <div className="empty"><p>Sin gastos en este período.</p></div>}
      </section>
    </div>
    <section className="panel"><div className="panel-head"><h2>Resumen comparativo</h2><span className="sub">Presupuesto vs. gasto real</span></div>
      <div className="table-wrap"><table className="table stack-m">
        <thead><tr><th>Categoría</th><th className="r">Presupuesto</th><th className="r">Gastado</th><th className="r">Restante</th><th className="r">Uso</th><th>Estado</th></tr></thead>
        <tbody>{all.map((category) => {
          const status = budgetStatus(category.spent, category.budget, alert);
          const rest = category.budget - category.spent;
          return <tr key={category.id ?? category.name}>
            <td className="full"><span className="cellflex"><span className="dot" style={accent(category.color)} />{category.emoji} {category.name}</span></td>
            <td className="r sub mono" data-label="Presupuesto">{amount(category.budget)}</td>
            <td className="r mono neg" data-label="Gastado">{amount(category.spent)}</td>
            <td className={`r mono ${rest >= 0 ? 'pos' : 'neg'}`} data-label="Restante">{category.budget ? amount(rest) : '—'}</td>
            <td className="r mono" data-label="Uso">{status.percent === null ? '—' : `${status.percent}%`}</td>
            <td className="full"><span className={`pill ${status.tone}`}>{status.label}</span></td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>
    {exporting && <ReportExport title="Exportar período" label={`${context} · ${label}`} params={{ ...query, months }} onClose={() => setExporting(false)} />}
  </>;
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: 'brand' | 'danger' }) {
  return <dl className="kpi"><dt>{label}</dt><dd style={tone ? { color: `var(--${tone})` } : undefined}>{value}</dd></dl>; 
}
