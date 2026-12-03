import { useState, type CSSProperties, type FormEvent } from 'react';
import { api } from '../api';
import { accent, budgetStatus } from '../finance';
import { money } from '../lib';
import type { Settings, Summary } from '../types';
import { Dialog } from './Dialog';
import { BudgetAmountInput, parseBudgetAmount } from './BudgetAmountInput';

type Props = {
  summary: Summary;
  settings: Settings;
  canEdit: boolean;
  onSaved: () => Promise<void>;
};

export function HouseholdBudgetPanel({ summary, settings, canEdit, onSaved }: Props) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alert = settings.alertPct;
  const status = budgetStatus(summary.spent, summary.budgetTotal, alert);
  const used = Math.min(status.percent ?? 0, 100);
  const available = summary.available ?? 0;
  const source = summary.monthlyBudget && summary.monthlyBudget > 0 ? 'límite mensual global' : 'suma de categorías';

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(''); setBusy(true);
    try {
      await api.put('/api/settings', {
        householdName: settings.householdName, currency: settings.currency, cutoffDay: settings.cutoffDay,
        antLimit: settings.antLimit, monthlyBudget: parseBudgetAmount(form.get('monthlyBudget')), alertPct: Number(form.get('alertPct')),
      });
      await api.put('/api/categories/budgets', {
        year: summary.period.year, month: summary.period.month,
        budgets: summary.byCategory.map((category) => ({ id: category.id, budget: parseBudgetAmount(form.get(`budget-${category.id}`) ?? category.budget) })),
      });
      await onSaved();
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el presupuesto familiar.');
    } finally { setBusy(false); }
  };

  return <>
    <section className="hero" aria-label="Presupuesto familiar">
      <div className="hero-top"><div><span className="label">Presupuesto familiar del período</span>
        <div className={`figure ${summary.available !== null && available < 0 ? 'bad' : ''}`}>{summary.available === null ? 'Sin presupuesto' : money(Math.abs(available), settings.currency)}</div>
        <p className="caption">{summary.available === null ? 'Define un límite global o presupuestos por categoría.' : available < 0 ? 'excedido del presupuesto' : 'disponible'} · Basado en {source}</p>
      </div><dl className="mini-stats"><div><dt>Presupuesto</dt><dd>{money(summary.budgetTotal, settings.currency)}</dd></div><div><dt>Gastado</dt><dd className={status.tone === 'bad' ? 'neg' : ''}>{money(summary.spent, settings.currency)}</dd></div><div><dt>Alerta</dt><dd>{alert}%</dd></div></dl></div>
      {summary.budgetTotal > 0 && <div className="budget-bar"><div className="budget-track-wrap"><div className="budget-track"><span style={{ width: `${used}%`, '--c': status.tone === 'bad' ? 'var(--danger)' : status.tone === 'warn' ? 'var(--warn)' : 'var(--brand)' } as CSSProperties} /></div><i className="alert-tick" style={{ left: `${alert}%` }} data-label={`${alert}%`} /></div>
        <div className="bar-legend"><span><i style={accent(status.tone === 'bad' ? 'var(--danger)' : status.tone === 'warn' ? 'var(--warn)' : 'var(--brand)')} />{status.label} · {status.percent}%</span><span>Global: {money(summary.monthlyBudget ?? 0, settings.currency)}</span><span>Categorías: {money(summary.categoryBudgetTotal ?? 0, settings.currency)}</span></div></div>}
      {canEdit ? <button type="button" className="btn btn-primary btn-sm" onClick={() => { setError(''); setEditing(true); }}>{summary.budgetTotal ? 'Editar presupuesto' : 'Definir presupuesto familiar'}</button>
        : <p className="hero-empty">El presupuesto familiar lo administra el titular o un administrador.</p>}
    </section>
    <section className="panel"><div className="panel-head"><div><h2>Presupuesto por categoría</h2><p className="sub">Gastos del hogar para este período</p></div></div>
      {summary.byCategory.map((category) => {
        const categoryStatus = budgetStatus(category.spent, category.budget, alert);
        return <div className="cat-row" key={category.id}><div className="top"><span className="name"><i className="dot" style={accent(category.color)} aria-hidden="true" /><span className="t">{category.emoji} {category.name}</span></span>
          <span className="nums"><b>{money(category.spent, settings.currency)}</b> / {category.budget ? money(category.budget, settings.currency) : 'Sin presupuesto'}</span></div>
          <div className={`track ${categoryStatus.track}`}><i style={{ width: `${Math.min(categoryStatus.percent ?? 0, 100)}%`, '--c': category.color } as CSSProperties} /></div></div>;
      })}</section>
    {editing && <Dialog title="Presupuesto familiar" busy={busy} onClose={() => setEditing(false)}>
      <form onSubmit={(event) => void save(event)}>
        {error && <p className="form-error" role="alert">{error}</p>}
        <p className="msg">Los presupuestos por categoría se guardan para este período. Los meses nuevos heredarán este plan hasta que definas uno propio.</p>
        <div className="form-grid"><label className="field">Presupuesto mensual total<BudgetAmountInput className="input mono" name="monthlyBudget" defaultValue={summary.monthlyBudget ?? 0} required /></label>
          <label className="field">Alerta (%)<input className="input mono" name="alertPct" type="number" min="50" max="100" step="1" defaultValue={alert} required /></label></div>
        <div className="stack">{summary.byCategory.map((category) => <label className="field" key={category.id}>{category.emoji} {category.name}<BudgetAmountInput className="input mono" name={`budget-${category.id}`} defaultValue={category.budget} required /></label>)}</div>
        <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setEditing(false)}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Guardar presupuesto</button></div>
      </form>
    </Dialog>}
  </>;
}
