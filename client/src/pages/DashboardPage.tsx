import { Link } from 'react-router-dom';
import type * as React from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { money, periodQuery, periodRange, today } from '../lib';
import { useApi } from '../hooks/useApi';
import type { Summary, Transaction } from '../types';
import { TransactionModal } from '../components/TransactionModal';
import { useState } from 'react';

export function DashboardPage() {
  const { period, settings, categories, members, hasTransactions, demoEnabled, refresh } = useAuth();
  const [add, setAdd] = useState(false);
  const summary = useApi(
    (signal) => api.get<Summary>('/api/reports/summary', { ...periodQuery(period!), today: today() }, { signal }),
    [period?.year, period?.month]
  );
  const recent = useApi(
    (signal) => api.get<{ items: Transaction[] }>('/api/transactions', { ...periodRange(period!, settings!), limit: 8 }, { signal }),
    [period?.year, period?.month]
  );
  if (summary.loading || recent.loading) return <Loading />;
  if (summary.error || recent.error) return <Error message={summary.error || recent.error} />;
  const data = summary.data!;
  const seedDemo = async () => {
    await api.post('/api/data/demo', { today: today() });
    await refresh();
    summary.reload();
    recent.reload();
  };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Resumen</h1>
          <p>Estado de tus finanzas en el período seleccionado</p>
        </div>
        <button className="btn btn-primary" onClick={() => setAdd(true)}>
          ＋ Agregar gasto
        </button>
      </div>
      {!hasTransactions && (
        <section className="panel mb">
          <div className="empty">
            <div className="em">👋</div>
            <h3>Empieza registrando tu primer movimiento</h3>
            <p>Anota un gasto o ingreso para ver tu presupuesto y reportes.</p>
            <div className="actions">
              <button className="btn btn-primary" onClick={() => setAdd(true)}>
                Registrar movimiento
              </button>
              {demoEnabled && (
                <button className="btn btn-ghost" onClick={seedDemo}>
                  Cargar datos de ejemplo
                </button>
              )}
            </div>
          </div>
        </section>
      )}
      {data.antTotal > 0 && (
        <div className="alert info" role="status">
          🐜 Gastos hormiga del período: <b>{money(data.antTotal, settings!.currency)}</b> en {data.antCount} compra(s).
        </div>
      )}
      <section className="hero">
        <div className="hero-top">
          <div>
            <div className="label">{data.budgetTotal ? 'Disponible del presupuesto' : 'Sin presupuesto configurado'}</div>
            <div className={`figure ${data.available < 0 ? 'bad' : ''}`}>{money(Math.abs(data.available), settings!.currency)}</div>
            <div className="caption">
              {data.budgetTotal ? `${data.pct}% usado de ${money(data.budgetTotal, settings!.currency)}` : <Link to="/config">Configúralo aquí</Link>}
            </div>
          </div>
          <dl className="mini-stats">
            <Stat name="Gastado" value={money(data.spent, settings!.currency)} negative />
            <Stat name="Ingresos" value={money(data.income, settings!.currency)} positive />
            <Stat name="Balance" value={money(data.balance, settings!.currency)} positive={data.balance >= 0} negative={data.balance < 0} />
            <Stat name="Movimientos" value={String(data.txCount)} />
          </dl>
        </div>
      </section>
      <div className="grid-2 wide-left">
        <section className="panel">
          <div className="panel-head">
            <h2>Presupuesto por categoría</h2>
            <Link className="sub" to="/reportes">
              Ver detalle
            </Link>
          </div>
          {data.byCategory
            .filter((x) => x.spent || x.budget)
            .slice(0, 8)
            .map((category) => (
              <div className="cat-row" key={category.id}>
                <div className="top">
                  <span className="name">
                    <span className="dot" style={{ '--c': category.color } as React.CSSProperties} />
                    {category.emoji} {category.name}
                  </span>
                  <span className="nums">
                    <b>{money(category.spent, settings!.currency)}</b>
                    {category.budget ? ` / ${money(category.budget, settings!.currency)}` : ''}
                  </span>
                </div>
                {category.budget > 0 && (
                  <div className="track" style={{ '--c': category.color } as React.CSSProperties}>
                    <i style={{ width: `${Math.min(100, (category.spent / category.budget) * 100)}%` }} />
                  </div>
                )}
              </div>
            ))}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>Movimientos recientes</h2>
            <Link className="sub" to="/gastos">
              Ver todos
            </Link>
          </div>
          {recent.data!.items.length ? (
            recent.data!.items.map((transaction) => <TransactionRow key={transaction.id} transaction={transaction} currency={settings!.currency} />)
          ) : (
            <p className="muted">Aún no hay movimientos.</p>
          )}
        </section>
      </div>
      {add && (
        <TransactionModal
          categories={categories}
          members={members}
          onClose={() => setAdd(false)}
          onSaved={() => {
            summary.reload();
            recent.reload();
            refresh();
          }}
        />
      )}
    </>
  );
}
export const Loading = () => (
  <div className="stack" role="status">
    <div className="skeleton" style={{ height: 150 }} />
    <div className="skeleton" style={{ height: 260 }} />
  </div>
);
export const Error = ({ message }: { message: string }) => (
  <div className="panel">
    <div className="empty">
      <div className="em">⚠️</div>
      <h3>No pudimos cargar esta sección</h3>
      <p>{message}</p>
    </div>
  </div>
);
function Stat({ name, value, positive, negative }: { name: string; value: string; positive?: boolean; negative?: boolean }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd className={positive ? 'pos' : negative ? 'neg' : ''}>{value}</dd>
    </div>
  );
}
export function TransactionRow({ transaction, currency, onClick }: { transaction: Transaction; currency: string; onClick?: () => void }) {
  const category = transaction.category;
  const member = transaction.member;
  return (
    <button className="tx" onClick={onClick}>
      <span className="tx-ico" style={{ '--c': transaction.categoryColor ?? category?.color ?? '#4fd1a5' } as React.CSSProperties}>
        {transaction.categoryEmoji ?? category?.emoji ?? '•'}
      </span>
      <span className="tx-info">
        <b>
          {transaction.description || transaction.categoryName || category?.name || 'Sin descripción'}{' '}
          {transaction.isAnt && <span className="pill">🐜 hormiga</span>}
        </b>
        <span className="tx-sub">
          {transaction.memberName || member?.name || 'Sin miembro'} · {transaction.date}
        </span>
      </span>
      <span className={`amt ${transaction.type === 'gasto' ? 'neg' : 'pos'}`}>
        {transaction.type === 'gasto' ? '−' : '+'}
        {money(transaction.amount, currency)}
      </span>
    </button>
  );
}
