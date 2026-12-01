import { useState } from 'react';
import { api } from '../api';
import type { PersonalFinanceSettings } from '../types';

const defaultCategories = ['Alimentación', 'Transporte', 'Vivienda', 'Salud', 'Educación', 'Entretenimiento', 'Ropa', 'Servicios', 'Gastos Hormiga', 'Otros', 'Ingresos'];

export function PersonalFinancePanel() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<PersonalFinanceSettings | null>(null);
  const [names, setNames] = useState<string[]>(defaultCategories);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const begin = async () => {
    setError(''); setBusy(true);
    try {
      const [finance, history] = await Promise.all([
        api.get<{ settings: PersonalFinanceSettings }>('/api/personal-finance'),
        api.get<{ categories: string[] }>('/api/transactions/personal-categories'),
      ]);
      setSettings(finance.settings);
      setNames([...new Set([...defaultCategories, ...history.categories, ...finance.settings.categoryBudgets.map((entry) => entry.name)])]);
      setOpen(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo cargar el presupuesto personal.');
    } finally { setBusy(false); }
  };

  const save = async (form: HTMLFormElement) => {
    if (!settings) return;
    setError(''); setBusy(true);
    const data = new FormData(form);
    const categoryBudgets = names.map((name) => ({ name, budget: Number(data.get(`category-${name}`) ?? 0) })).filter((entry) => entry.budget > 0);
    try {
      const result = await api.put<{ settings: PersonalFinanceSettings }>('/api/personal-finance', {
        monthlyBudget: Number(data.get('monthlyBudget') ?? 0), antLimit: Number(data.get('antLimit') ?? 0), categoryBudgets,
      });
      setSettings(result.settings); setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el presupuesto personal.');
    } finally { setBusy(false); }
  };

  const budget = (name: string) => settings?.categoryBudgets.find((entry) => entry.name === name)?.budget ?? 0;
  return <section className="panel mb"><div className="panel-head"><h2>Presupuesto personal</h2></div><div className="action-row"><div><b>Movimientos privados</b><span>Administra tu presupuesto, categorías y límite de gastos hormiga.</span></div><button className="btn btn-ghost btn-sm" disabled={busy} onClick={begin}>Editar presupuesto personal</button></div>{error && !open && <p className="form-error">{error}</p>}
    {open && settings && <div className="modal-backdrop" role="presentation"><div className="modal-card" role="dialog" aria-modal="true" aria-label="Presupuesto personal"><div className="panel-head"><h2>Presupuesto personal</h2><button className="btn btn-icon" disabled={busy} onClick={() => setOpen(false)} aria-label="Cerrar">×</button></div><form onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}><p className="sub">Estos valores solo aplican a tus movimientos privados.</p>{error && <p className="form-error">{error}</p>}<div className="field"><label htmlFor="personal-monthly-budget">Presupuesto mensual</label><input className="input" id="personal-monthly-budget" name="monthlyBudget" type="number" min="0" step="0.01" defaultValue={settings.monthlyBudget} required /></div><div className="field"><label htmlFor="personal-ant-limit">Límite de gasto hormiga</label><input className="input" id="personal-ant-limit" name="antLimit" type="number" min="0" step="0.01" defaultValue={settings.antLimit} required /></div><h3>Presupuesto por categoría</h3>{names.map((name) => <div className="cat-edit" key={name}><span className="nm">{name}</span><input className="input" name={`category-${name}`} type="number" min="0" step="0.01" defaultValue={budget(name)} /></div>)}<div className="actions" style={{ justifyContent: 'flex-end', marginTop: 20 }}><button className="btn btn-ghost" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar cambios'}</button></div></form></div></div>}</section>;
}
