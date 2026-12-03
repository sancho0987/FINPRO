import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { Icon } from '../components/Icon';
import { Dialog } from '../components/Dialog';
import { PersonalFinancePanel } from '../components/PersonalFinancePanel';
import { BudgetAmountInput, parseBudgetAmount } from '../components/BudgetAmountInput';
import { useAuth } from '../contexts/AuthContext';
import { accent } from '../finance';
import { money, today } from '../lib';
import type { Category } from '../types';

const currencies = {
  COP: 'COP — Peso colombiano', USD: 'USD — Dólar estadounidense', EUR: 'EUR — Euro',
  MXN: 'MXN — Peso mexicano', ARS: 'ARS — Peso argentino',
};
const icons = ['🍽️', '🚌', '🏠', '💊', '📚', '🎬', '👗', '💡', '🐶', '🎁', '✈️', '💰'];
const colors = ['#4fd1a5', '#6b9fff', '#a78bfa', '#f07070', '#f0b84a', '#f472b6', '#38bdf8', '#fb923c', '#94a3b8', '#34d399'];

export function SettingsPage() {
  const { settings, categories, householdId, householdRole, sharedHouseholds, hasTransactions, demoEnabled, refresh, revision } = useAuth();
  const heading = <div className="page-head"><div><h1>Configuración</h1></div></div>;
  if (!settings) return null;
  return <>{heading}{sharedHouseholds && <PersonalFinancePanel />}
    {(!sharedHouseholds || householdId) && <HouseholdSettings key={householdId ?? 'local'} {...{
      settings, categories, householdId, householdRole, sharedHouseholds, hasTransactions, demoEnabled, refresh, revision,
    }} />}
  </>;
}

type SettingsProps = Pick<ReturnType<typeof useAuth>, 'categories' | 'householdId' | 'householdRole' | 'sharedHouseholds' | 'hasTransactions' | 'demoEnabled' | 'refresh' | 'revision'> & {
  settings: NonNullable<ReturnType<typeof useAuth>['settings']>;
};

function HouseholdSettings({ settings, categories, householdId, householdRole, sharedHouseholds, hasTransactions, demoEnabled, refresh, revision }: SettingsProps) {
  const { resetPeriod } = useAuth();
  const canEdit = !sharedHouseholds || householdRole === 'owner' || householdRole === 'admin';
  const [editor, setEditor] = useState<Category | 'new'>();
  const [removing, setRemoving] = useState<Category>();
  const [move, setMove] = useState(false);
  const [wipe, setWipe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [budgetEdits, setBudgetEdits] = useState<{ revision: number; values: Record<string, string> }>({ revision, values: {} });
  const budgets = budgetEdits.revision === revision ? budgetEdits.values : {};
  const target = householdId ? { visibility: 'shared', householdId } : undefined;
  const modal = Boolean(editor || removing || wipe);
  const open = (action: () => void) => { setError(''); setMessage(''); action(); };

  const run = async (action: () => Promise<unknown>, success: string, close?: () => void) => {
    setError(''); setMessage(''); setBusy(true);
    try { await action(); close?.(); await refresh(); setMessage(success); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo completar la acción.'); }
    finally { setBusy(false); }
  };
  const saveSettings = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit) return;
    const form = new FormData(event.currentTarget);
    void run(async () => {
      await api.put('/api/settings', { householdName: form.get('householdName'), currency: form.get('currency'), cutoffDay: Number(form.get('cutoffDay')),
        monthlyBudget: parseBudgetAmount(form.get('monthlyBudget')), alertPct: Number(form.get('alertPct')), antLimit: Number(form.get('antLimit')) });
      await api.put('/api/categories/budgets', { budgets: categories.map(({ id, budget }) => ({ id, budget: parseBudgetAmount(budgets[id] ?? budget) })) });
      resetPeriod('shared');
    }, 'Cambios guardados.');
  };
  const remove = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!removing) return;
    const destination = new FormData(event.currentTarget).get('destination');
    setError(''); setBusy(true);
    try {
      await api.del(api.url(`/api/categories/${removing.id}`, { reassignTo: typeof destination === 'string' ? destination : undefined }));
      setRemoving(undefined); await refresh(); setMessage('Categoría eliminada');
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'CATEGORY_IN_USE') setMove(true);
      setError(cause instanceof Error ? cause.message : 'No se pudo eliminar la categoría.');
    } finally { setBusy(false); }
  };

  return <>
    {error && !modal && <p className="form-error" role="alert">{error}</p>}{message && <p className="form-ok" role="status">{message}</p>}
    <form key={revision} onSubmit={saveSettings}>
      <div className="grid-2">
        <section className="panel"><div className="panel-head"><h2>Tu hogar</h2></div>
          <Setting name="householdName" label="Nombre del hogar" defaultValue={settings.householdName} maxLength={60} disabled={!canEdit} />
          <div className="field"><label htmlFor="household-currency">Moneda</label><select className="select" id="household-currency" name="currency" defaultValue={settings.currency} disabled={!canEdit}>{Object.entries(currencies).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select><span className="hint">Cambiar la moneda solo cambia el símbolo: no convierte tus montos.</span></div>
          <Setting name="cutoffDay" label="Día de corte mensual" type="number" min="1" max="28" step="1" defaultValue={settings.cutoffDay} disabled={!canEdit} hint="Tu mes financiero empieza este día (1 = mes calendario). Útil si cobras el 15 o el 30." />
          <div className="field"><label htmlFor="setting-monthlyBudget">Presupuesto mensual total</label><BudgetAmountInput id="setting-monthlyBudget" className="input mono" name="monthlyBudget" defaultValue={settings.monthlyBudget} disabled={!canEdit} required /><span className="hint">Es el límite global del período. Déjalo en 0 para usar la suma de las categorías.</span></div>
        </section>
        <section className="panel"><div className="panel-head"><h2>Alertas</h2></div>
          <Setting name="alertPct" label="Avisarme al llegar al (% del presupuesto)" type="number" min="50" max="100" step="1" defaultValue={settings.alertPct} disabled={!canEdit} />
          <Setting name="antLimit" label="Gasto hormiga: límite por compra" type="number" min="0" step="0.01" defaultValue={settings.antLimit} disabled={!canEdit} hint="Para gastos por debajo de este monto se sugiere la categoría de gasto hormiga. Usa 0 para desactivar la sugerencia." />
        </section>
      </div>
      <section className="panel mb"><div className="panel-head"><h2>Presupuesto por categoría</h2><div className="actions"><span className="sub hide-mobile">Monto mensual</span>
        {canEdit && <button type="button" className="btn btn-sm btn-ghost" onClick={() => open(() => setEditor('new'))}><Icon name="plus" />Nueva categoría</button>}</div></div>
        {!canEdit && <p className="sub">Solo el titular o un administrador puede cambiar la configuración y los presupuestos del hogar.</p>}
        {categories.map((category) => <div className="cat-edit" key={category.id}><span className="tx-ico" style={accent(category.color)}>{category.emoji}</span>
          <div className="nm"><span>{category.name}</span>{category.isAnt && <span className="pill">🐜 hormiga</span>}</div>
          <BudgetAmountInput className="input" aria-label={`Presupuesto de ${category.name}`} defaultValue={category.budget} disabled={!canEdit} required onChange={(event) => setBudgetEdits({ revision, values: { ...budgets, [category.id]: event.target.value } })} />
          {canEdit && <div className="row-actions"><button type="button" className="btn btn-icon" aria-label={`Editar ${category.name}`} onClick={() => open(() => setEditor(category))}><Icon name="edit" /></button>
            <button type="button" className="btn btn-icon danger" aria-label={`Eliminar ${category.name}`} onClick={() => open(() => { setMove(false); setRemoving(category); })}><Icon name="trash" /></button></div>}
        </div>)}
        <div className="muted category-total">Total mensual por categorías <b className="mono">{money(categories.reduce((sum, { id, budget }) => sum + parseBudgetAmount(budgets[id] ?? budget), 0), settings.currency)}</b></div>
      </section>
      {canEdit && <div className="actions mb"><button className="btn btn-primary" disabled={busy}>Guardar cambios</button></div>}
    </form>
    <section className="panel mb"><div className="panel-head"><h2>Tus datos</h2></div>
      <div className="action-row"><div><b>Exportar movimientos</b><span>Descarga tus datos como CSV o JSON.</span></div><div className="actions">
        <a className="btn btn-ghost btn-sm" href={api.url('/api/transactions/export.csv', target)} download><Icon name="download" />CSV</a>
        <a className="btn btn-ghost btn-sm" href={api.url('/api/data/export.json', target)} download><Icon name="download" />JSON</a>
      </div></div>
      {demoEnabled && !hasTransactions && <div className="action-row"><div><b>Datos de ejemplo</b><span>Carga una familia y movimientos de muestra para explorar la app.</span></div><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => api.post('/api/data/demo', { today: today() }), 'Datos de ejemplo cargados')}>Cargar ejemplo</button></div>}
    </section>
    {canEdit && <section className="panel danger-zone"><div className="panel-head"><h2>Zona de peligro</h2></div><div className="action-row">
      <div><b>{householdId ? 'Restablecer datos del hogar' : 'Borrar todos mis datos'}</b><span>{householdId ? 'Elimina los movimientos compartidos y restablece categorías y configuración. Conserva los movimientos personales y las membresías.' : 'Elimina movimientos, deudas, abonos y miembros, y restablece categorías y configuración. No se puede deshacer.'}</span></div>
      <button type="button" className="btn btn-danger" onClick={() => open(() => setWipe(true))}>Borrar todo</button>
    </div></section>}
    {editor && <CategoryEditor category={editor === 'new' ? undefined : editor} error={error} busy={busy} close={() => { setError(''); setEditor(undefined); }}
      save={(form) => run(() => {
        const input = { name: form.get('name'), emoji: form.get('emoji'), color: form.get('color'), budget: parseBudgetAmount(form.get('budget')), isAnt: form.has('isAnt') };
        return editor === 'new' ? api.post('/api/categories', input) : api.put(`/api/categories/${editor.id}`, input);
      }, editor === 'new' ? 'Categoría creada' : 'Categoría actualizada', () => setEditor(undefined))} />}
    {removing && <SettingsDialog title={move ? 'Mover movimientos' : 'Eliminar categoría'} error={error} busy={busy} close={() => { setError(''); setRemoving(undefined); }} submit={remove} action={move ? 'Mover y eliminar' : 'Eliminar'}>
      {move ? <label className="field">Mover a<select className="select" name="destination" required><option value="">Elige otra categoría</option>{categories.filter(({ id }) => id !== removing.id).map(({ id, name, emoji }) => <option key={id} value={id}>{emoji} {name}</option>)}</select></label>
        : <p>¿Eliminar la categoría «{removing.name}»?</p>}
    </SettingsDialog>}
    {wipe && <SettingsDialog title={householdId ? 'Restablecer hogar' : 'Borrar todos los datos'} error={error} busy={busy} close={() => { setError(''); setWipe(false); }} action={householdId ? 'Restablecer hogar' : 'Borrar todo'}
      submit={(event) => { event.preventDefault(); const password = new FormData(event.currentTarget).get('password'); void run(async () => {
        await api.post('/api/data/wipe', { password, ...(householdId ? { householdId } : {}) });
        resetPeriod('shared'); setWipe(false);
      }, 'Datos borrados'); }}>
      <p>Esta acción es irreversible. Confirma con tu contraseña.</p><label className="field">Contraseña<input className="input" type="password" name="password" autoComplete="current-password" required /></label>
    </SettingsDialog>}
  </>;
}

function CategoryEditor({ category, error, busy, close, save }: { category?: Category; error: string; busy: boolean; close: () => void; save: (form: FormData) => void }) {
  const [emoji, setEmoji] = useState(category?.emoji ?? '📦');
  const [color, setColor] = useState(category?.color ?? '#6b9fff');
  return <SettingsDialog title={category ? 'Editar categoría' : 'Nueva categoría'} error={error} busy={busy} close={close} action={category ? 'Guardar cambios' : 'Crear categoría'} submit={(event) => { event.preventDefault(); save(new FormData(event.currentTarget)); }}>
    <Setting name="name" label="Nombre" defaultValue={category?.name} maxLength={40} placeholder="Ej: Mascotas" />
    <div className="form-row"><label className="field">Ícono<input className="input" name="emoji" maxLength={12} required value={emoji} onChange={(event) => setEmoji(event.target.value)} /></label>
      <label className="field">Presupuesto mensual<BudgetAmountInput className="input mono" name="budget" defaultValue={category?.budget ?? 0} required /></label></div>
    <div className="emoji-picks">{icons.map((value) => <button key={value} type="button" aria-label={`Usar ${value}`} onClick={() => setEmoji(value)}>{value}</button>)}</div>
    <div className="field category-total"><span className="label">Color</span><div className="swatches">{colors.map((value) => <button type="button" key={value} className={`swatch ${value === color ? 'selected' : ''}`} aria-label={`Usar color ${value}`} aria-pressed={value === color} style={accent(value)} onClick={() => setColor(value)} />)}</div><input type="hidden" name="color" value={color} /></div>
    <label className="check"><input type="checkbox" name="isAnt" defaultChecked={category?.isAnt} /><span>Contar como <b>gasto hormiga</b> (compras pequeñas y frecuentes)</span></label>
  </SettingsDialog>;
}

function SettingsDialog({ title, error, busy, close, submit, action, children }: { title: string; error: string; busy: boolean; close: () => void; submit: (event: FormEvent<HTMLFormElement>) => void; action: string; children: import('react').ReactNode }) {
  return <Dialog title={title} busy={busy} onClose={close}>
    {error && <p className="form-error" role="alert">{error}</p>}
    <form onSubmit={submit}>{children}<div className="modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>Cancelar</button><button className="btn btn-primary" disabled={busy}>{action}</button></div></form>
  </Dialog>;
}

function Setting({ name, label, hint, ...input }: import('react').InputHTMLAttributes<HTMLInputElement> & { name: string; label: string; hint?: string }) {
  return <div className="field"><label htmlFor={`setting-${name}`}>{label}</label><input id={`setting-${name}`} className={input.type === 'number' ? 'input mono' : 'input'} name={name} {...input} required />{hint && <span className="hint">{hint}</span>}</div>; 
}
