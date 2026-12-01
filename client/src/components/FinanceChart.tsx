import { useEffect, useRef, type CSSProperties } from 'react';
import type { Chart, ChartConfiguration, TooltipItem } from 'chart.js';
import { dateLabel, money } from '../lib';
import type { MonthlyTotal } from '../types';

type Series = { name: string; cents: number; color?: string; share: number };
type ChartData = (
  | { kind: 'daily'; values: { date: string; amount: number }[] }
  | { kind: 'monthly'; values: MonthlyTotal[]; cutoffDay: number }
  | { kind: 'members' | 'categories'; values: Series[] }
) & { currency: string };

export function FinanceChart({ id, label, className = '', data, style }: {
  id: string; label: string; className?: string; data: ChartData; style?: CSSProperties;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let chart: Chart<'bar' | 'pie'> | undefined;
    let cancelled = false;
    const ready = import('chart.js/auto');
    const draw = async () => {
      const { default: ChartJs } = await ready;
      if (!canvas.current || cancelled) return;
      chart?.destroy();
      chart = new ChartJs(canvas.current, configuration(data));
    };
    const theme = new MutationObserver(() => { void draw(); });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    void draw();
    return () => { cancelled = true; theme.disconnect(); chart?.destroy(); };
  }, [data]);

  return <div className={`chart-box ${className}`} style={style}><canvas id={id} ref={canvas} role="img" aria-label={label} /></div>;
}

function configuration(data: ChartData): ChartConfiguration<'bar' | 'pie'> {
  const root = getComputedStyle(document.documentElement);
  const color = (name: string) => root.getPropertyValue(`--${name}`).trim();
  const text = color('text-2');
  const faint = color('text-3');
  const grid = color('line');
  const brand = color('brand');
  const danger = color('danger');
  const surface = color('surface');
  const base = { responsive: true, maintainAspectRatio: false } as const;
  const tickFont = { family: "'Sora', system-ui, sans-serif", size: 11 };
  const format = (value: number) => money(value, data.currency);
  const abbreviated = new Intl.NumberFormat('es-CO', { notation: 'compact', maximumFractionDigits: 1 });
  const compact = (value: string | number) => abbreviated.format(Number(value) || 0);
  const tooltip = {
    backgroundColor: surface, titleColor: text, bodyColor: text, borderColor: grid, borderWidth: 1,
    padding: 10, cornerRadius: 10, displayColors: true, boxPadding: 4, titleFont: tickFont, bodyFont: tickFont,
  };
  const axes = {
    x: { grid: { display: false }, border: { display: false }, ticks: { color: faint, font: tickFont } },
    y: { beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: { color: faint, font: tickFont, maxTicksLimit: 5, callback: compact } },
  };
  const yMoney = (item: TooltipItem<'bar' | 'pie'>) => format((item.parsed as { y: number }).y);
  if (data.kind === 'monthly') {
    return {
      type: 'bar',
      data: { labels: data.values.map(({ year, month, from }) => data.cutoffDay === 1
        ? new Intl.DateTimeFormat('es-CO', { month: 'long' }).format(new Date(year, month, 1)).replace(/^./, (letter) => letter.toUpperCase()).slice(0, 3)
        : dateLabel(from, { day: 'numeric', month: 'short' })),
      datasets: [
        { label: 'Gastos', data: data.values.map((entry) => entry.spent), backgroundColor: danger + 'aa', borderRadius: 5, maxBarThickness: 26 },
        { label: 'Ingresos', data: data.values.map((entry) => entry.income), backgroundColor: brand, borderRadius: 5, maxBarThickness: 26 },
      ] },
      options: { ...base, scales: axes, plugins: {
        legend: { labels: { color: text, usePointStyle: true, boxWidth: 8, font: tickFont } },
        tooltip: { ...tooltip, callbacks: { label: (item) => ` ${item.dataset.label}: ${yMoney(item)}` } },
      } },
    };
  }
  if (data.kind === 'daily') {
    return {
      type: 'bar',
      data: { labels: data.values.map((entry) => dateLabel(entry.date, { day: 'numeric' })), datasets: [
        { label: 'Gasto', data: data.values.map((entry) => entry.amount), backgroundColor: brand + '55', borderColor: brand, borderWidth: 1.5, borderRadius: 5, maxBarThickness: 22 },
      ] },
      options: { ...base, scales: axes, plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: {
        title: (items) => dateLabel(data.values[items[0].dataIndex].date, { weekday: 'short', day: 'numeric', month: 'short' }),
        label: (item) => ` ${yMoney(item)}`,
      } } } },
    };
  }
  const labels = data.values.map((entry) => entry.name);
  const amounts = data.values.map((entry) => entry.cents / 100);
  if (data.kind === 'members') {
    return {
      type: 'bar',
      data: { labels, datasets: [{ data: amounts, backgroundColor: brand, borderRadius: 5, maxBarThickness: 20 }] },
      options: { ...base, indexAxis: 'y', plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: {
        label: (item) => ` ${format((item.parsed as { x: number }).x)}`,
      } } }, scales: {
        x: { beginAtZero: true, grid: { color: grid }, ticks: { color: faint, font: tickFont, maxTicksLimit: 4, callback: compact } },
        y: { grid: { display: false }, ticks: { color: text, font: tickFont, autoSkip: false, callback(index) {
          const label = this.getLabelForValue(Number(index));
          return label.length > 16 ? label.slice(0, 15) + '…' : label;
        } } },
      } },
    };
  }
  return {
    type: 'pie',
    data: { labels, datasets: [{ data: amounts, backgroundColor: data.values.map((entry) => entry.color ?? '#94a3b8'), borderColor: surface, borderWidth: 2 }] },
    options: { ...base, plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: {
      label: (item) => ` ${format(Number(item.parsed))} · ${percentLabel(data.values[item.dataIndex].share)}`,
    } } } },
  };
}

export function percentLabel(value: number) {
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 }).format(value) + '%';
}
