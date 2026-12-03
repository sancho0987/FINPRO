import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';
import { accent } from '../finance';
import { calculateFamily, familyPeople } from '../legacy/pages/family-data.mjs';
import { dateLabel, money } from '../lib';
import type { Category, FamilyMovement, MonthlyTotal } from '../types';
import { FinanceChart, percentLabel } from './FinanceChart';
import { Icon } from './Icon';
import { Dialog } from './Dialog';
import { TransactionModal } from './TransactionModal';

const familyFilters = new Map<string, { member: string; category: string }>();

export function FamilyActivity({ movements, range, categories, currency, refresh }: {
  movements: FamilyMovement[]; range: Pick<MonthlyTotal, 'from' | 'to'>;
  categories: Category[]; currency: string; refresh: () => void;
}) {
  const { user, householdId, period, setPeriod, members } = useAuth();
  const filterKey = `${user?.id}:${householdId}`;
  const [member, setMember] = useState(() => familyFilters.get(filterKey)?.member ?? '');
  const [category, setCategory] = useState(() => familyFilters.get(filterKey)?.category ?? '');
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<FamilyMovement | null>(null);
  const [editing, setEditing] = useState<FamilyMovement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { familyFilters.set(filterKey, { member, category }); }, [filterKey, member, category]);
  const people = familyPeople(movements, members, false);
  const memberMap = new Map(members.map((entry) => [entry.id, entry.accountName || entry.name]));
  const categoryMap = new Map(categories.map((entry) => [entry.id, entry]));
  for (const movement of movements) {
    const id = movement.categoryId ?? 'uncategorized';
    if (!categoryMap.has(id)) categoryMap.set(id, { id, name: 'Sin categoría', color: '#94a3b8', emoji: '', budget: 0 });
  }
  const selectedMember = people.has(member) ? member : '';
  const selectedCategory = categoryMap.has(category) ? category : '';
  const data = calculateFamily(movements, people, categoryMap, { member: selectedMember, category: selectedCategory, byAuthor: false });
  const amount = (cents: number) => money(cents / 100, currency);
  const pages = Math.max(1, Math.ceil(data.history.length / 12));
  const currentPage = Math.min(page, pages);
  const deletable = data.history.some((movement) => movement.canDelete);
  const editable = data.history.some((movement) => movement.canEdit);
  const months = Array.from({ length: 12 }, (_, index) => new Date(2000, index, 1).toLocaleDateString('es-CO', { month: 'long' }));
  const changePeriod = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPage(1);
    setPeriod({ year: Number(form.get('year')), month: Number(form.get('month')) });
  };
  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true); setError('');
    try { await api.del(`/api/transactions/${removing.id}`); setRemoving(null); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo eliminar el gasto.'); }
    finally { setBusy(false); }
  };
  return <>
    <section className="panel family-filter-panel" aria-label="Resumen familiar">
      <div className="panel-head family-filter-head"><div><h2>Resumen familiar</h2><p className="sub">{dateLabel(range.from)} – {dateLabel(range.to)}</p></div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>Actualizar</button></div>
      <form className="family-filters" aria-label="Filtros del resumen familiar" key={`${period?.year}:${period?.month}`} onSubmit={changePeriod}>
        <div><label htmlFor="family-month">Mes</label><select className="select" id="family-month" name="month" defaultValue={period?.month} onChange={(event) => event.currentTarget.form?.requestSubmit()}>{months.map((name, index) => <option value={index} key={name}>{name[0].toUpperCase() + name.slice(1)}</option>)}</select></div>
        <div><label htmlFor="family-year">Año</label><input className="input" id="family-year" name="year" type="number" min="1990" max="2100" step="1" defaultValue={period?.year} required onBlur={(event) => { if (Number(event.target.value) !== period?.year) event.currentTarget.form?.requestSubmit(); }} /></div>
        <div><label htmlFor="family-person">Responsable</label><select className="select" id="family-person" value={selectedMember} onChange={(event) => { setMember(event.target.value); setPage(1); }}><option value="">Todos los responsables</option>{[...people].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></div>
        <div><label htmlFor="family-category">Categoría</label><select className="select" id="family-category" value={selectedCategory} onChange={(event) => { setCategory(event.target.value); setPage(1); }}><option value="">Todas las categorías</option>{[...categoryMap].map(([id, entry]) => <option key={id} value={id}>{entry.name}</option>)}</select></div>
      </form>
    </section>
    <dl className="kpis family-kpis" aria-label="Totales familiares" aria-live="polite">
      <div className="kpi"><dt>Gastos del hogar</dt><dd>{amount(data.spent)}</dd></div><div className="kpi"><dt>Ingresos familiares</dt><dd className="pos">{amount(data.income)}</dd></div>
      <div className="kpi"><dt>Balance</dt><dd className={data.balance < 0 ? 'neg' : 'pos'}>{amount(data.balance)}</dd></div><div className="kpi"><dt>Movimientos familiares</dt><dd>{data.count}</dd></div>
    </dl>
    <div className="grid-2 family-charts">
      <section className="panel"><div className="panel-head"><h2>Gastos por responsable</h2></div>
        {data.spent > 0 && <div className="family-bar-scroll"><FinanceChart id="family-author-chart" className="family-bars" label="Gráfico de barras de gastos por responsable"
          style={{ '--family-chart-height': `${Math.max(166, data.members.length * 32 + 38)}px` } as CSSProperties} data={{ kind: 'members', values: data.members, currency }} /></div>}
        {data.members.length ? <Breakdown entries={data.members} currency={currency} color="var(--brand)" /> : <div className="empty"><p>No hay integrantes con gastos en este período.</p></div>}
      </section>
      <section className="panel"><div className="panel-head"><h2>Gastos por categoría</h2></div>
        {data.spent ? <><FinanceChart id="family-category-chart" className="family-pie" label="Gráfico circular de gastos por categoría" data={{ kind: 'categories', values: data.categories, currency }} />
          <Breakdown entries={data.categories} currency={currency} /></> : <div className="empty"><p>No hay gastos por categoría para estos filtros.</p></div>}
      </section>
    </div>
    <section className="panel"><div className="panel-head"><h2>Historial familiar</h2></div>
      {data.history.length ? <>
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Tabla de movimientos familiares">
          <table className="table family-table family-history"><thead><tr><th>Descripción</th><th>Categoría</th><th className="r">Valor</th><th>Fecha</th><th>Responsable</th>{(deletable || editable) && <th className="r">Acciones</th>}</tr></thead>
            <tbody>{data.history.slice((currentPage - 1) * 12, currentPage * 12).map((movement) => {
              const description = movement.description || 'Sin descripción';
              const responsible = movement.memberId ? memberMap.get(movement.memberId) ?? 'Integrante anterior' : 'Sin asignar';
              const attribution = movement.authorName && movement.authorName !== responsible ? `${responsible} · reg. por ${movement.authorName}` : responsible;
              return <tr key={movement.id}><td>{description}</td><td>{categoryMap.get(movement.categoryId ?? '')?.name ?? 'Sin categoría'}</td>
                <td className={`r mono ${movement.type === 'ingreso' ? 'pos' : 'neg'}`}>{movement.type === 'ingreso' ? '+' : '−'}{amount(movement.cents)}</td>
                <td><time dateTime={movement.date}>{dateLabel(movement.date)}</time></td><td>{attribution}</td>
                {(deletable || editable) && <td className="r"><div className="row-actions">{movement.canEdit && <button type="button" className="btn btn-icon" aria-label={`Editar ${description}`} onClick={() => { setError(''); setEditing(movement); }}><Icon name="edit" /></button>}{movement.canDelete && <button type="button" className="btn btn-icon danger" aria-label={`Eliminar gasto ${description}`} onClick={() => { setError(''); setRemoving(movement); }}><Icon name="trash" /></button>}</div></td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
        {pages > 1 && <div className="pager"><span>Página {currentPage} de {pages} · {data.history.length} movimientos</span><div className="btns">
          <button type="button" className="btn btn-ghost btn-sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Anterior</button><button type="button" className="btn btn-ghost btn-sm" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Siguiente</button>
        </div></div>}
      </> : <div className="empty"><p>No hay movimientos para estos filtros.</p></div>}
    </section>
    {removing && <Dialog title="Eliminar gasto familiar" busy={busy} onClose={() => setRemoving(null)}>
      <p className="msg">Se eliminará el gasto «{removing.description || 'Sin descripción'}» por {amount(removing.cents)}.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setRemoving(null)}>Cancelar</button><button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>Eliminar gasto</button></div>
    </Dialog>}
    {editing && <TransactionModal transaction={{
      id: editing.id, type: editing.type, amount: editing.cents / 100, date: editing.date, description: editing.description,
      note: editing.note, categoryId: editing.categoryId ?? undefined, memberId: editing.memberId, visibility: 'shared', canEdit: editing.canEdit,
    }} onClose={() => setEditing(null)} onSaved={async () => { await refresh(); }} />}
  </>;
}

function Breakdown({ entries, currency, color }: { entries: Array<{ id: string; name: string; cents: number; color?: string; share: number }>; currency: string; color?: string }) {
  return <ul className="family-breakdown">{entries.map((entry) => <li key={entry.id}><span><i className="dot" style={accent(color ?? entry.color ?? '#94a3b8')} aria-hidden="true" />{entry.name}</span><b>{money(entry.cents / 100, currency)}</b><small>{percentLabel(entry.share)}</small></li>)}</ul>;
}
