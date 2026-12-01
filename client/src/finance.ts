import type { Category, Summary } from './types';
import { personalCategories } from './legacy/personal-categories.mjs';

export type SpendingCategory = Summary['byCategory'][number];
export const accent = (color: string) => ({ '--c': color } as import('react').CSSProperties);

export function allBudgetCategories(summary: Summary, configured: Category[], personal: boolean): SpendingCategory[] {
  const entries = new Map<string, SpendingCategory>();
  if (personal) {
    for (const [name, details] of personalCategories) {
      entries.set(name, { id: name, name, ...details, spent: 0, budget: 0 });
    }
  } else {
    for (const category of configured) entries.set(category.id, { ...category, budget: 0, spent: 0 });
  }
  for (const category of summary.byCategory) entries.set(personal ? category.name : category.id ?? category.name, category);
  return [...entries.values()];
}

export function budgetStatus(spent: number, budget: number, alert: number) {
  if (!budget) return { label: 'Sin presupuesto', tone: 'info', track: '', percent: null };
  const percent = Math.round(spent / budget * 100);
  if (percent >= 100) return { label: 'Excedido', tone: 'bad', track: 'over', percent };
  if (percent >= alert) return { label: 'En alerta', tone: 'warn', track: 'warn', percent };
  return { label: spent ? 'Dentro del límite' : 'Sin uso', tone: spent ? 'ok' : '', track: '', percent };
}
