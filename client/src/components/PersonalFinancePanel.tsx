import { useId, useState } from 'react';
import { Dialog } from './Dialog';
import { api, ApiError } from '../api';
import { personalCategories } from '../legacy/personal-categories.mjs';
import type { PersonalFinanceSettings } from '../types';
import { BudgetAmountInput, parseBudgetAmount } from './BudgetAmountInput';

const defaultCategories = [...personalCategories.keys()];

export function PersonalFinancePanel({ compact = false, onSaved }: { compact?: boolean; onSaved?: () => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<PersonalFinanceSettings | null>(null);
  const [names, setNames] = useState<string[]>(defaultCategories);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [saved, setSaved] = useState(false);

  const begin = async () => {
    setError(''); setBusy(true); setSaved(false);
    try {
      const [finance, history] = await Promise.all([
        api.get<{ settings: PersonalFinanceSettings }>('/api/personal-finance'),
        api.get<{ categories: string[] }>('/api/transactions/personal-categories'),
      ]);
      setSettings(finance.settings);
      setNames([...new Set([...defaultCategories, ...history.categories, ...finance.settings.categoryBudgets.map((entry) => entry.name)])]);
      setUnavailable(false);
      setOpen(true);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'DATABASE_MIGRATION_REQUIRED') setUnavailable(true);
      else setError(cause instanceof Error ? cause.message : 'No se pudo cargar el presupuesto personal.');
    } finally { setBusy(false); }
  };

  const save = async (form: HTMLFormElement) => {
    if (!settings) return;
    setError(''); setBusy(true);
    const data = new FormData(form);
    const categoryBudgets = names.map((name) => ({ name, budget: parseBudgetAmount(data.get(`category-${name}`)) })).filter((entry) => entry.budget > 0);
    try {
      const result = await api.put<{ settings: PersonalFinanceSettings }>('/api/personal-finance', {
        monthlyBudget: parseBudgetAmount(data.get('monthlyBudget')), antLimit: parseBudgetAmount(data.get('antLimit')), categoryBudgets,
      });
      setSettings(result.settings); setOpen(false); setSaved(true);
      onSaved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el presupuesto personal.');
    } finally { setBusy(false); }
  };

  const numericProps = { className: 'input mono', required: true } as const;
  const budget = (name: string) => settings?.categoryBudgets.find((entry) => entry.name === name)?.budget ?? 0;
  const edit = <button type="button" className={`btn btn-ghost ${compact ? '' : 'btn-sm'}`} disabled={busy} onClick={begin}>{compact ? 'Presupuesto personal' : 'Editar presupuesto personal'}</button>;
  return <>
    {compact ? edit : <section className="panel mb"><div className="panel-head"><h2>Presupuesto personal</h2></div><div className="action-row"><span>Presupuesto mensual, categorías y límite de gastos hormiga en COP.</span>{edit}</div></section>}
    {saved && <p className="form-ok" role="status">Presupuesto personal guardado.</p>}
    {error && !open && !unavailable && <p className="form-error" role="alert">{error}</p>}
    {unavailable && <Dialog title="Presupuesto personal no disponible" busy={busy} onClose={() => setUnavailable(false)}>
      <p className="msg">La base de datos necesita una actualización para guardar tu presupuesto personal. Puedes seguir consultando tus movimientos.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setUnavailable(false)}>Cerrar</button><button type="button" className="btn btn-primary" disabled={busy} onClick={begin}>Reintentar</button></div>
    </Dialog>}
    {open && settings && <Dialog title="Presupuesto personal" busy={busy} onClose={() => setOpen(false)}>
      <form onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="field"><label htmlFor={`${id}-budget`}>Presupuesto mensual (COP)</label><BudgetAmountInput {...numericProps} id={`${id}-budget`} name="monthlyBudget" defaultValue={settings.monthlyBudget} /><span className="hint">Usa 0 para tomar la suma de los presupuestos por categoría.</span></div>
        <div className="field"><label htmlFor={`${id}-limit`}>Límite por gasto hormiga (COP)</label><BudgetAmountInput {...numericProps} id={`${id}-limit`} name="antLimit" defaultValue={settings.antLimit} /><span className="hint">Con 0 se desactiva la sugerencia automática. Solo se cuentan los gastos guardados en la categoría Gastos Hormiga.</span></div>
        <h3>Presupuesto por categoría</h3>
        {names.map((name, index) => <div className="field" key={name}><label htmlFor={`${id}-category-${index}`}>{personalCategories.get(name)?.emoji ?? '🏷️'} {name}</label><BudgetAmountInput {...numericProps} id={`${id}-category-${index}`} name={`category-${name}`} defaultValue={budget(name)} /></div>)}
        <div className="modal-actions"><button className="btn btn-ghost" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar cambios'}</button></div>
      </form>
    </Dialog>}
  </>;
}
