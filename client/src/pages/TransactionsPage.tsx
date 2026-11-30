import { useMemo, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { money, periodRange } from '../lib';
import { useApi } from '../hooks/useApi';
import type { Transaction } from '../types';
import { Error as ErrorView, Loading, TransactionRow } from './DashboardPage';
import { TransactionModal } from '../components/TransactionModal';

type TransactionResponse = { items: Transaction[]; total: number };
export function TransactionsPage() {
  const { period, settings, categories, members, refresh } = useAuth();
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [scope, setScope] = useState('period');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Transaction | undefined>();
  const [adding, setAdding] = useState(false);
  const params = useMemo(
    () => ({
      ...(scope === 'period' ? periodRange(period!, settings!) : {}),
      q: search || undefined,
      type: type || undefined,
      categoryId: categoryId || undefined,
      memberId: memberId || undefined,
      page,
      limit: 20,
    }),
    [period, settings, search, type, categoryId, memberId, scope, page]
  );
  const request = useApi((signal) => api.get<TransactionResponse>('/api/transactions', params, { signal }), [params]);
  const remove = async (transaction: Transaction) => {
    if (!confirm('¿Eliminar este movimiento?')) return;
    await api.del(`/api/transactions/${transaction.id}`);
    request.reload();
    refresh();
  };
  if (request.loading) return <Loading />;
  if (request.error) return <ErrorView message={request.error} />;
  const result = request.data!;
  const pages = Math.max(1, Math.ceil(result.total / 20));
  const clear = () => {
    setSearch('');
    setType('');
    setCategoryId('');
    setMemberId('');
    setPage(1);
  };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Movimientos</h1>
          <p>{scope === 'period' ? 'Período seleccionado' : 'Todo el historial'}</p>
        </div>
        <div className="actions">
          <a className="btn btn-ghost" download href={api.url('/api/transactions/export.csv', { ...params, page: undefined, limit: undefined })}>
            Exportar CSV
          </a>
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            ＋ Nuevo movimiento
          </button>
        </div>
      </div>
      <section className="panel mb">
        <div className="filters">
          <input
            className="input"
            placeholder="Buscar por descripción o nota"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <select
            className="select"
            value={type}
            onChange={(event) => {
              setType(event.target.value);
              setPage(1);
            }}
          >
            <option value="">Todos los tipos</option>
            <option value="gasto">Gastos</option>
            <option value="ingreso">Ingresos</option>
          </select>
          <select
            className="select"
            value={categoryId}
            onChange={(event) => {
              setCategoryId(event.target.value);
              setPage(1);
            }}
          >
            <option value="">Todas las categorías</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.emoji} {category.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            value={memberId}
            onChange={(event) => {
              setMemberId(event.target.value);
              setPage(1);
            }}
          >
            <option value="">Todos los miembros</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.emoji} {member.name}
              </option>
            ))}
            <option value="none">Sin asignar</option>
          </select>
          <select
            className="select"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value);
              setPage(1);
            }}
          >
            <option value="period">Este período</option>
            <option value="all">Todo el historial</option>
          </select>
        </div>
        {(search || type || categoryId || memberId) && (
          <div className="summary-line">
            <button className="btn btn-sm btn-ghost" onClick={clear}>
              Limpiar filtros
            </button>
          </div>
        )}
        {result.items.length ? (
          <div>
            {result.items.map((transaction) => (
              <div className="tx-wrap" key={transaction.id}>
                <TransactionRow transaction={transaction} currency={settings!.currency} onClick={() => setEditing(transaction)} />
                <button className="btn btn-icon danger" aria-label="Eliminar movimiento" onClick={() => remove(transaction)}>
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">
            <div className="em">▤</div>
            <h3>Sin movimientos</h3>
            <p>No encontramos resultados para estos filtros.</p>
          </div>
        )}
        <div className="pager">
          <span>
            {result.total} movimiento{result.total === 1 ? '' : 's'}
          </span>
          <span>
            <button className="btn btn-sm btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Anterior
            </button>{' '}
            <b>
              {page} / {pages}
            </b>{' '}
            <button className="btn btn-sm btn-ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Siguiente
            </button>
          </span>
        </div>
      </section>
      {(adding || editing) && (
        <TransactionModal
          categories={categories}
          members={members}
          transaction={editing}
          onClose={() => {
            setAdding(false);
            setEditing(undefined);
          }}
          onSaved={() => {
            request.reload();
            refresh();
          }}
        />
      )}
    </>
  );
}
