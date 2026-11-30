// Estado global de la app (datos del usuario ya cargados) y bus de eventos.
import { api } from './api.js';
import { setCurrency, currentPeriod } from './utils.js';

export const app = { user: null, settings: null, categories: [], members: [], householdId: null, householdRole: null, sharedHouseholds: false, personalMovements: false, hasTransactions: false, demoEnabled: true, period: null };
export const bus = new EventTarget();

// SQLite keeps each personal account's data isolated; Supabase scopes shared
// settings to the selected household and grants edits only to its managers.
export const canManageHousehold = () => !app.sharedHouseholds || ['owner', 'admin'].includes(app.householdRole);

export async function loadMeta() {
  const b = await api.get('/api/bootstrap');
  app.user = b.user;
  app.settings = b.settings;
  app.categories = b.categories;
  app.members = b.members;
  const householdChanged = app.householdId !== (b.householdId || null);
  app.householdId = b.householdId || null;
  app.householdRole = b.householdRole || null;
  app.sharedHouseholds = b.sharedHouseholds === true;
  app.personalMovements = b.personalMovements === true;
  app.hasTransactions = b.hasTransactions;
  app.demoEnabled = b.demoEnabled !== false;
  setCurrency(b.settings.currency);
  if (!app.period || householdChanged) app.period = currentPeriod(b.settings.cutoffDay);
  return b;
}

// Avisa a la vista actual que los datos cambiaron (meta = categorías/miembros/config).
export const notifyChange = (meta = false) => bus.dispatchEvent(new CustomEvent('data-changed', { detail: { meta } }));

export function selectPeriod(year, month) {
  if (year === app.period.year && month === app.period.month) return;
  app.period = { year, month };
  bus.dispatchEvent(new Event('period-changed'));
}

export const catById = (id) => app.categories.find((c) => c.id === id);
export const incomeCategory = () => app.categories.find((c) => c.name.toLowerCase() === 'ingresos');
