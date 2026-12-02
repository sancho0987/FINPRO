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
  const { year, month } = period;
  const first = new Date(year, month, cutoffDay);
  if (cutoffDay === 1) {
    const name = new Intl.DateTimeFormat('es-CO', { month: 'long' }).format(first);
    return `${name[0].toUpperCase()}${name.slice(1)} ${year}`;
  }
  const shortDate = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short' });
  return `${shortDate.format(first)} – ${shortDate.format(new Date(year, month + 1, cutoffDay - 1))}`;
};

export const money = (value: number, currency = 'COP', signed = false) => {
  const number = Number(value) || 0;
  const amount = new Intl.NumberFormat('es-CO', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Math.abs(number));
  return (number < 0 ? '−' : signed ? '+' : '') + amount;
};
export const dateLabel = (date: string, options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) =>
  new Intl.DateTimeFormat('es-CO', { ...options, timeZone: 'UTC' }).format(new Date(date.slice(0, 10) + 'T00:00:00Z')); 
export const today = () => new Date().toLocaleDateString('en-CA');
export const periodQuery = (period: Period) => ({ year: period.year, month: period.month });
export const periodRange = (period: Period, settings: Pick<Settings, 'cutoffDay'>) => {
  const start = new Date(period.year, period.month, settings.cutoffDay);
  const end = new Date(period.year, period.month + 1, settings.cutoffDay - 1);
  return { from: start.toLocaleDateString('en-CA'), to: end.toLocaleDateString('en-CA') };
};
