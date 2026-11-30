import { Bar, Doughnut, Line } from 'react-chartjs-2';
import { ArcElement, BarElement, CategoryScale, Chart as ChartJS, Legend, LineElement, LinearScale, PointElement, Tooltip } from 'chart.js';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { money, periodQuery } from '../lib';
import { useApi } from '../hooks/useApi';
import type { Summary } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';
import { useState } from 'react';
import type * as React from 'react';
ChartJS.register(ArcElement, BarElement, CategoryScale, Legend, LineElement, LinearScale, PointElement, Tooltip);

export function ReportsPage() {
  const { period, settings } = useAuth();
  const [months, setMonths] = useState(6);
  const summary = useApi((signal) => api.get<Summary>('/api/reports/summary', periodQuery(period!), { signal }), [period?.year, period?.month]);
  const monthly = useApi(
    (signal) =>
      api.get<{ months: Array<{ label?: string; month?: number; year?: number; spent: number; income: number }> }>(
        '/api/reports/monthly',
        { ...periodQuery(period!), months },
        { signal }
      ),
    [period?.year, period?.month, months]
  );
  if (summary.loading || monthly.loading) return <Loading />;
  if (summary.error || monthly.error) return <ErrorView message={summary.error || monthly.error} />;
  const data = summary.data!;
  const chartColors = data.byCategory.map((x) => x.color);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Reportes</h1>
          <p>Entiende en qué se va el dinero de tu hogar.</p>
        </div>
        <a className="btn btn-ghost" download href="/api/transactions/export.csv">
          Exportar CSV
        </a>
      </div>
      <div className="kpis mb">
        <dl className="kpi">
          <dt>Presupuesto</dt>
          <dd>{money(data.budgetTotal, settings!.currency)}</dd>
        </dl>
        <dl className="kpi">
          <dt>Gastado</dt>
          <dd className="neg">{money(data.spent, settings!.currency)}</dd>
        </dl>
        <dl className="kpi">
          <dt>Ingresos</dt>
          <dd className="pos">{money(data.income, settings!.currency)}</dd>
        </dl>
        <dl className="kpi">
          <dt>Balance</dt>
          <dd className={data.balance >= 0 ? 'pos' : 'neg'}>{money(data.balance, settings!.currency)}</dd>
        </dl>
        <dl className="kpi">
          <dt>Gastos hormiga</dt>
          <dd>{money(data.antTotal, settings!.currency)}</dd>
        </dl>
      </div>
      <div className="grid-2">
        <section className="panel">
          <div className="panel-head">
            <h2>Gasto por categoría</h2>
          </div>
          <Doughnut
            data={{
              labels: data.byCategory.map((x) => x.name),
              datasets: [{ data: data.byCategory.map((x) => x.spent), backgroundColor: chartColors, borderWidth: 0 }],
            }}
          />
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>Presupuesto vs. gasto</h2>
          </div>
          <Bar
            data={{
              labels: data.byCategory.map((x) => x.name),
              datasets: [
                { label: 'Gastado', data: data.byCategory.map((x) => x.spent), backgroundColor: '#f5827a' },
                { label: 'Presupuesto', data: data.byCategory.map((x) => x.budget), backgroundColor: '#4fd1a5' },
              ],
            }}
          />
        </section>
      </div>
      <section className="panel mb">
        <div className="panel-head">
          <h2>Evolución mensual</h2>
          <select className="select inline-select" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value="6">Últimos 6 meses</option>
            <option value="12">Últimos 12 meses</option>
          </select>
        </div>
        <Line
          data={{
            labels: monthly.data!.months.map((x) => x.label ?? `${x.month}/${x.year}`),
            datasets: [
              { label: 'Gastos', data: monthly.data!.months.map((x) => x.spent), borderColor: '#f5827a', backgroundColor: '#f5827a' },
              { label: 'Ingresos', data: monthly.data!.months.map((x) => x.income), borderColor: '#4fd1a5', backgroundColor: '#4fd1a5' },
            ],
          }}
        />
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2>Detalle por categoría</h2>
        </div>
        {data.byCategory.map((category) => (
          <div className="cat-row" key={category.id}>
            <div className="top">
              <span className="name">
                <span className="dot" style={{ '--c': category.color } as React.CSSProperties} />
                {category.emoji} {category.name}
              </span>
              <span>{money(category.spent, settings!.currency)}</span>
            </div>
            {category.budget > 0 && (
              <div className="track" style={{ '--c': category.color } as React.CSSProperties}>
                <i style={{ width: `${Math.min(100, (category.spent / category.budget) * 100)}%` }} />
              </div>
            )}
          </div>
        ))}
      </section>
    </>
  );
}
