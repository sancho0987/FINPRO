// Estado global de la app (datos del usuario ya cargados) y bus de eventos.
import { api } from './api.js';
import { setCurrency, currentPeriod } from './utils.js';

export const app = { user: null, settings: null, categories: [], members: [], householdId: null, householdRole: null, sharedHouseholds: false, personalMovements: false, hasTransactions: false, demoEnabled: true };
export const bus = new EventTarget();
const periods = {};

export const cutoffFor = (visibility) => app.sharedHouseholds && visibility === 'personal' ? 1 : app.settings.cutoffDay;
export const periodFor = (visibility) => periods[visibility] ?? (periods[visibility] = currentPeriod(cutoffFor(visibility)));
export const resetPeriod = (visibility) => { delete periods[visibility]; };
export const visibilityFromHash = () => new URLSearchParams(location.hash.split('?')[1]).get('visibility');
export function showFinancialScope(root, visibility) {
  root.dataset.financialScope = visibility;
  bus.dispatchEvent(new Event('financial-scope'));
}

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
  if (householdChanged) resetPeriod('shared');
  return b;
}

// Avisa a la vista actual que los datos cambiaron (meta = categorías/miembros/config).
export const notifyChange = (meta = false) => bus.dispatchEvent(new CustomEvent('data-changed', { detail: { meta } }));

export function selectPeriod(visibility, year, month) {
  const period = periodFor(visibility);
  if (year === period.year && month === period.month) return;
  periods[visibility] = { year, month };
  bus.dispatchEvent(new Event('period-changed'));
}

export const catById = (id) => app.categories.find((c) => c.id === id);
export const incomeCategory = () => app.categories.find((c) => c.name.toLowerCase() === 'ingresos');
export const assignmentName = (member) => member.accountName && member.accountName !== member.name
  ? `${member.accountName} (${member.name})` : member.name;
