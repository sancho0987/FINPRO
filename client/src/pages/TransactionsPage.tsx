import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Avatar } from '../components/Avatar';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/Icon';
import { PaymentPill } from '../components/PaymentDetails';
import { ReportExport } from '../components/ReportExport';
import { TransactionModal } from '../components/TransactionModal';
import { useAuth } from '../contexts/AuthContext';
import { accent } from '../finance';
import { useApi } from '../hooks/useApi';
import { dateLabel, money, periodLabel, periodQuery, periodRange } from '../lib';
import type { Transaction } from '../types';
import { Error as ErrorView, Loading } from './DashboardPage';

type Sort = 'description' | 'date' | 'amount';
type Order = { sort: Sort; dir: 'asc' | 'desc' };
type SavedFilters = { context: string; search: string; type: string; categoryId: string; memberId: string; allDates: boolean; order: Order; page: number };
type TransactionResponse = { items: Transaction[]; total: number; pages: number; totals: { income: number; expense: number } };
const savedFilters = new Map<string, SavedFilters>();

export function TransactionsPage() {
  const { scope, householdId } = useAuth();
  return <TransactionsView key={`${scope}:${householdId ?? ''}`} />;
}

function TransactionsView() {
  const { user, period, cutoffDay, currency, categories, members, refresh, scope, householdId, sharedHouseholds, revision } = useAuth();
  const context = `${scope}:${householdId ?? ''}`;
  const saved = savedFilters.get(user?.id ?? '');
  const sameContext = saved?.context === context;
  const [, setLocation] = useSearchParams();
  const [search, setSearch] = useState(saved?.search ?? '');
  const [query, setQuery] = useState(saved?.search ?? '');
  const [type, setType] = useState(saved?.type ?? '');
  const [categoryId, setCategoryId] = useState(sameContext ? saved.categoryId : '');
  const [memberId, setMemberId] = useState(sameContext ? saved.memberId : '');
  const [allDates, setAllDates] = useState(saved?.allDates ?? false);
  const [order, setOrder] = useState<Order>(saved?.order ?? { sort: 'date', dir: 'desc' });
  const [page, setPage] = useState(sameContext ? saved.page : 1);
  const [editor, setEditor] = useState<Transaction | 'new'>();
  const [removing, setRemoving] = useState<Transaction>();
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const personal = sharedHouseholds && scope === 'personal';
  useEffect(() => {
    if (search.trim() === query) return;
    const delay = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(delay);
  }, [search, query]);
  useEffect(() => {
    if (user) savedFilters.set(user.id, { context, search: query, type, categoryId, memberId, allDates, order, page });
  }, [user, context, query, type, categoryId, memberId, allDates, order, page]);
  const filters = useMemo(() => ({
    ...(sharedHouseholds ? { visibility: scope, householdId: scope === 'shared' ? householdId : undefined } : {}),
    ...(!allDates ? periodRange(period!, { cutoffDay }) : {}),
    q: query || undefined, type: type || undefined, categoryId: categoryId || undefined, memberId: memberId || undefined, ...order,
  }), [sharedHouseholds, scope, householdId, allDates, period?.year, period?.month, cutoffDay, query, type, categoryId, memberId, order]);
  const request = useApi((signal) => api.get<TransactionResponse>('/api/transactions', { ...filters, page, limit: 15 }, { signal }), [filters, page, revision]);
  const result = request.data;
  const pages = result?.pages ?? 1;
  useEffect(() => {
    if (result && page > result.pages) setPage(result.pages);
  }, [result, page]);

  const remove = async () => {
    if (!removing) return;
    setError(''); setBusy(true);
    try {
      await api.del(`/api/transactions/${removing.id}`);
      setRemoving(undefined);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo eliminar el movimiento.');
    } finally { setBusy(false); }
  };

  const clear = () => { setSearch(''); setQuery(''); setType(''); setCategoryId(''); setMemberId(''); setPage(1); };
  const hasFilters = Boolean(search || type || categoryId || memberId);
  const label = periodLabel(period!, cutoffDay);
  const sort = (id: Sort, name: string) =>
    <button type="button" className="sort-btn" aria-label={`Ordenar por ${name}`} onClick={() => {
      setPage(1);
      setOrder((current) => ({ sort: id, dir: current.sort === id && current.dir === 'desc' ? 'asc' : 'desc' }));
    }}>{name}{order.sort === id && <Icon name={order.dir === 'asc' ? 'up' : 'down'} />}</button>;
  return <>
    <div className="page-head"><div><h1>Movimientos</h1><p>{allDates ? 'Todo el historial' : label}{personal ? ' · Solo tú · COP' : ''}</p></div>
      <div className="actions"><button type="button" className="btn btn-ghost" aria-haspopup="dialog" disabled={request.loading || search.trim() !== query} onClick={() => setExporting(true)}><Icon name="download" />Exportar</button>
        <button type="button" className="btn btn-primary hide-mobile" aria-label="Nuevo movimiento" onClick={() => setEditor('new')}><Icon name="plus" />Nuevo</button></div>
    </div>
    <section className="panel">
      {sharedHouseholds && householdId && <div className="household-scope" role="group" aria-label="Visibilidad">
        <button type="button" className={`btn ${personal ? 'btn-ghost' : 'btn-primary'}`} aria-pressed={!personal} onClick={() => setLocation({ visibility: 'shared' })}>Del hogar</button>
        <button type="button" className={`btn ${personal ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={personal} onClick={() => setLocation({ visibility: 'personal' })}>Personales</button>
      </div>}
      <form className="toolbar" role="search" aria-label="Filtros" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); }}>
        <div className="search"><Icon name="search" /><input type="search" className="input" aria-label="Buscar" placeholder="Buscar por descripción o nota" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
        <select className="select" aria-label="Tipo" value={type} onChange={(event) => { setType(event.target.value); setPage(1); }}><option value="">Todos los tipos</option><option value="gasto">Gastos</option><option value="ingreso">Ingresos</option></select>
        {!personal && <>
          <select className="select" aria-label="Categoría" value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setPage(1); }}><option value="">Todas las categorías</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.emoji} {category.name}</option>)}</select>
          <select className="select" aria-label="Miembro" value={memberId} onChange={(event) => { setMemberId(event.target.value); setPage(1); }}><option value="">Todos los miembros</option>{members.map((member) => <option key={member.id} value={member.id}>{member.emoji} {member.accountName ?? member.name}</option>)}<option value="none">Sin asignar</option></select>
        </>}
        <select className="select" aria-label="Rango" value={allDates ? 'all' : 'period'} onChange={(event) => { setAllDates(event.target.value === 'all'); setPage(1); }}><option value="period">Este período</option><option value="all">Todo el historial</option></select>
      </form>
      {request.error ? <ErrorView message={request.error} onRetry={request.reload} /> : !result ? <Loading /> : <>
        <div className="summary-line"><span><b>{result.total}</b> movimiento(s)</span><span>Ingresos <b style={{ color: 'var(--brand)' }}>{money(result.totals?.income ?? 0, currency)}</b></span><span>Gastos <b style={{ color: 'var(--danger)' }}>{money(result.totals?.expense ?? 0, currency)}</b></span>
          {hasFilters && <button type="button" className="btn btn-sm btn-ghost" onClick={clear}>Limpiar filtros</button>}</div>
        {result.items.length ? <>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Tabla de movimientos"><table className="table stack-m tx-table"><thead><tr>
            <th>{sort('description', 'Descripción')}</th><th>Categoría</th><th>{personal ? 'Visibilidad' : 'Miembro'}</th><th>{sort('date', 'Fecha')}</th><th className="r">{sort('amount', 'Monto')}</th><th><span className="sr-only">Acciones</span></th>
          </tr></thead><tbody>{result.items.map((transaction) => {
            const description = transaction.description || 'Sin descripción';
            return <tr key={transaction.id}>
              <td className="c-desc"><div className="cellflex"><span>{description}</span>{transaction.isAnt && <span className="pill" title="Gasto hormiga">🐜 hormiga</span>}</div>
                <PaymentPill transaction={transaction} />
                {transaction.note && <div className="faint">{transaction.note}</div>}{transaction.authorName && <div className="sub">Registrado por {transaction.authorName}</div>}</td>
              <td className="sub c-cat"><span className="cellflex"><span className="dot" style={accent(transaction.category?.color ?? '#64748b')} />{transaction.category?.emoji} {transaction.category?.name ?? 'Sin categoría'}</span></td>
              <td className="sub c-mem">{personal ? 'Solo tú' : transaction.member ? <span className="member-cell"><Avatar name={transaction.member.name} value={transaction.member.avatar} size={25} color={transaction.member.color} showDefault />{transaction.member.name}</span> : <span className="faint">Sin asignar</span>}</td>
              <td className="sub c-date">{dateLabel(transaction.date, { day: '2-digit', month: 'short', year: 'numeric' })}</td>
              <td className={`r c-amt amt ${transaction.type === 'gasto' ? 'neg' : 'pos'}`}>{transaction.type === 'gasto' ? '−' : '+'}{money(transaction.amount, currency)}</td>
              <td className="full c-act">{transaction.canEdit !== false && <div className="row-actions">
                <button type="button" className="btn btn-icon" aria-label={`Editar ${description}`} onClick={() => setEditor(transaction)}><Icon name="edit" /></button>
                <button type="button" className="btn btn-icon danger" aria-label={`Eliminar ${description}`} onClick={() => { setError(''); setRemoving(transaction); }}><Icon name="trash" /></button>
              </div>}</td>
            </tr>;
          })}</tbody></table></div>
          <div className="pager"><span>Página {page} de {pages}</span><div className="btns"><button type="button" className="btn btn-sm btn-ghost" disabled={request.loading || page <= 1} onClick={() => setPage(page - 1)}>Anterior</button><button type="button" className="btn btn-sm btn-ghost" disabled={request.loading || page >= pages} onClick={() => setPage(page + 1)}>Siguiente</button></div></div>
        </> : <div className="empty"><div className="em">📋</div><h3>{hasFilters ? 'Sin resultados' : 'No hay movimientos'}</h3><p>{hasFilters ? 'Prueba con otros filtros o límpialos para ver todo.' : 'Registra tu primer gasto o ingreso de este período.'}</p>
          <button type="button" className={`btn ${hasFilters ? 'btn-ghost' : 'btn-primary'}`} onClick={hasFilters ? clear : () => setEditor('new')}>{hasFilters ? 'Limpiar filtros' : 'Nuevo movimiento'}</button></div>}
      </>}
    </section>
    {editor && <TransactionModal transaction={editor === 'new' ? undefined : editor} onClose={() => setEditor(undefined)} onSaved={refresh} />}
    {removing && <Dialog title="Eliminar movimiento" busy={busy} onClose={() => setRemoving(undefined)}>
      <p>Se eliminará «{removing.description}» por {money(removing.amount, currency)}.</p>
      {removing.debtId && <p className="msg">También se eliminarán la deuda vinculada y su historial de abonos.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setRemoving(undefined)}>Cancelar</button><button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>Eliminar</button></div>
    </Dialog>}
    {exporting && <ReportExport title="Exportar movimientos" label={label} params={{ ...filters, ...periodQuery(period!), months: 1 }} csvParams={filters}
      rangeNote={allDates ? 'PDF y Excel incluyen este período. CSV incluye todo el historial filtrado.' : undefined} onClose={() => setExporting(false)} />}
  </>; 
}
