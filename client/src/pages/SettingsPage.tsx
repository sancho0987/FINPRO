import { FormEvent, useState } from 'react';
import type * as React from 'react';
import { api } from '../api';
import { useAuth } from '../contexts/AuthContext';

export function SettingsPage() {
  const { settings, categories, householdRole, refresh } = useAuth();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const canEdit = !householdRole || householdRole === 'owner' || householdRole === 'admin';
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit) return;
    const f = new FormData(event.currentTarget);
    setError('');
    setMessage('');
    try {
      await api.put('/api/settings', {
        householdName: f.get('householdName'),
        currency: f.get('currency'),
        cutoffDay: Number(f.get('cutoffDay')),
        monthlyBudget: Number(f.get('monthlyBudget')),
        alertPct: Number(f.get('alertPct')),
        antLimit: Number(f.get('antLimit')),
      });
      const budgets = categories.map((category) => ({ id: category.id, budget: Number(f.get(`budget-${category.id}`) ?? 0) }));
      await api.put('/api/categories/budgets', { budgets });
      await refresh();
      setMessage('Cambios guardados.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron guardar los cambios.');
    }
  };
  const demo = async () => {
    await api.post('/api/data/demo', {});
    await refresh();
    setMessage('Datos de ejemplo cargados.');
  };
  const wipe = async () => {
    const password = prompt('Confirma tu contraseña para borrar todos los datos:');
    if (!password) return;
    await api.post('/api/data/wipe', { password });
    await refresh();
    setMessage('Datos eliminados.');
  };
  if (!settings) return null;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Configuración</h1>
          <p>Personaliza tu hogar, presupuestos y alertas.</p>
        </div>
      </div>
      <form onSubmit={save}>
        {error && <p className="form-error">{error}</p>}
        {message && <p className="alert info">{message}</p>}
        <div className="grid-2">
          <section className="panel">
            <div className="panel-head">
              <h2>Tu hogar</h2>
            </div>
            <SettingField name="householdName" label="Nombre del hogar" defaultValue={settings.householdName} disabled={!canEdit} />
            <div className="field">
              <label>Moneda</label>
              <select className="select" name="currency" defaultValue={settings.currency} disabled={!canEdit}>
                {['COP', 'USD', 'EUR', 'MXN', 'ARS'].map((currency) => (
                  <option key={currency}>{currency}</option>
                ))}
              </select>
            </div>
            <SettingField name="cutoffDay" label="Día de corte mensual" type="number" min="1" max="28" defaultValue={settings.cutoffDay} disabled={!canEdit} />
            <SettingField
              name="monthlyBudget"
              label="Presupuesto mensual total"
              type="number"
              min="0"
              step="0.01"
              defaultValue={settings.monthlyBudget}
              disabled={!canEdit}
            />
          </section>
          <section className="panel">
            <div className="panel-head">
              <h2>Alertas</h2>
            </div>
            <SettingField
              name="alertPct"
              label="Avisarme al llegar al (%)"
              type="number"
              min="50"
              max="100"
              defaultValue={settings.alertPct}
              disabled={!canEdit}
            />
            <SettingField
              name="antLimit"
              label="Gasto hormiga: límite por compra"
              type="number"
              min="0"
              step="0.01"
              defaultValue={settings.antLimit}
              disabled={!canEdit}
            />
          </section>
        </div>
        <section className="panel mb">
          <div className="panel-head">
            <h2>Presupuesto por categoría</h2>
          </div>
          {categories.map((category) => (
            <div className="cat-edit" key={category.id}>
              <span className="tx-ico" style={{ '--c': category.color } as React.CSSProperties}>
                {category.emoji}
              </span>
              <span className="nm">
                {category.name}
                {category.isAnt && <small> 🐜 hormiga</small>}
              </span>
              <input className="input" name={`budget-${category.id}`} type="number" min="0" step="0.01" defaultValue={category.budget} disabled={!canEdit} />
            </div>
          ))}
        </section>
        {canEdit && (
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-primary">Guardar cambios</button>
          </div>
        )}
      </form>
      <section className="panel mb">
        <div className="panel-head">
          <h2>Tus datos</h2>
        </div>
        <div className="action-row">
          <div>
            <b>Exportar movimientos</b>
            <span>Descarga tus datos como CSV o JSON.</span>
          </div>
          <div className="actions">
            <a className="btn btn-ghost btn-sm" download href="/api/transactions/export.csv">
              CSV
            </a>
            <a className="btn btn-ghost btn-sm" download href="/api/data/export.json">
              JSON
            </a>
          </div>
        </div>
        <div className="action-row">
          <div>
            <b>Datos de ejemplo</b>
            <span>Carga una familia y movimientos de muestra.</span>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={demo}>
            Cargar ejemplo
          </button>
        </div>
      </section>
      {canEdit && (
        <section className="panel danger-zone">
          <div className="panel-head">
            <h2>Zona de peligro</h2>
          </div>
          <div className="action-row">
            <div>
              <b>Borrar todos mis datos</b>
              <span>Esta operación no se puede deshacer.</span>
            </div>
            <button className="btn btn-danger" onClick={wipe}>
              Borrar todo
            </button>
          </div>
        </section>
      )}
    </>
  );
}
function SettingField(props: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const { label, ...input } = props;
  return (
    <div className="field">
      <label htmlFor={String(input.name)}>{label}</label>
      <input className="input" id={String(input.name)} {...input} required />
    </div>
  );
}
