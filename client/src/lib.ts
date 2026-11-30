import type { Period, Settings } from './types';

export const currentPeriod = (cutoffDay: number): Period => {
  const now = new Date();
  const beforeCutoff = now.getDate() < cutoffDay;
  return { year: now.getFullYear() - (beforeCutoff && now.getMonth() === 0 ? 1 : 0), month: beforeCutoff ? (now.getMonth() + 11) % 12 : now.getMonth() };
};

export const previousPeriod = (period: Period, delta: number): Period => {
  const date = new Date(period.year, period.month + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth() };
};

export const periodLabel = (period: Period, cutoffDay = 1) => {
  const first = new Date(period.year, period.month, 1);
  const month = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric' }).format(first);
  return cutoffDay === 1 ? month[0].toUpperCase() + month.slice(1) : `${month[0].toUpperCase() + month.slice(1)} · corte ${cutoffDay}`;
};

export const money = (value: number, currency = 'COP') =>
  new Intl.NumberFormat('es-CO', { style: 'currency', currency, maximumFractionDigits: 0 }).format(value || 0);
export const today = () => new Date().toLocaleDateString('en-CA');
export const periodQuery = (period: Period) => ({ year: period.year, month: period.month });
export const periodRange = (period: Period, settings: Settings) => {
  const start = new Date(period.year, period.month, settings.cutoffDay);
  const end = new Date(period.year, period.month + 1, settings.cutoffDay - 1);
  return { from: start.toLocaleDateString('en-CA'), to: end.toLocaleDateString('en-CA') };
};
