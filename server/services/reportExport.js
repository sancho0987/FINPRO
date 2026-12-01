'use strict';
const { shiftPeriod } = require('../utils/period');

const whole = new Intl.NumberFormat('es-CO');
const monthName = new Intl.DateTimeFormat('es-CO', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const generationDate = new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Bogota',
});
const formatDate = (date) => date.split('-').reverse().join('/');

function splitCents(cents, formatWhole = String, decimal = '.') {
  const value = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${formatWhole(value / 100n)}${decimal}${String(value % 100n).padStart(2, '0')}`;
}

const decimalAmount = (cents) => splitCents(cents);
const money = (cents, currency) => `${splitCents(cents, (value) => whole.format(value), ',')} ${currency}`;
const count = (value) => whole.format(value);
const categoryName = (row) => row.category?.name || 'Sin categoría';

function monthLabel(date) {
  const parts = monthName.formatToParts(new Date(`${date}T00:00:00Z`));
  const name = parts.find(({ type }) => type === 'month').value.slice(0, 3);
  const year = parts.find(({ type }) => type === 'year').value;
  return `${name} ${year}`;
}

async function buildReport(query, config, read) {
  const { year, month, months, from, to, format, type, categoryId, memberId, q, minAmount, maxAmount, sort, dir } = query;
  const periods = Array.from({ length: months }, (_, i) => shiftPeriod(year, month, i + 1 - months, config.cutoffDay));
  const period = periods.at(-1);
  const start = format === 'csv' ? period.from : periods[0].from;
  const lower = from && from > start ? from : start;
  const upper = to && to < period.to ? to : period.to;
  const rows = lower <= upper ? await read({ type, categoryId, memberId, q, minAmount, maxAmount, sort, dir, from: lower, to: upper }) : [];
  const movements = rows.filter((row) => row.date >= period.from && row.date <= period.to);
  const totals = { income: 0n, spent: 0n, balance: 0n, ant: 0n, count: movements.length };
  const categories = new Map();
  for (const row of movements) {
    if (row.type === 'ingreso') {
      totals.income += row.cents;
      continue;
    }
    const name = categoryName(row);
    const key = row.categoryId ?? name;
    const category = categories.get(key) || { name, spent: 0n, count: 0 };
    category.spent += row.cents;
    category.count++;
    categories.set(key, category);
    totals.spent += row.cents;
    if (row.isAnt) totals.ant += row.cents;
  }
  totals.balance = totals.income - totals.spent;

  const byCategory = [...categories.values()].sort((a, b) => a.spent === b.spent ? a.name.localeCompare(b.name, 'es-CO') : a.spent > b.spent ? -1 : 1);
  const categoryChart = byCategory.slice(0, 6);
  if (byCategory.length > 6) categoryChart.push({ name: 'Resto de categorías', spent: byCategory.slice(6).reduce((sum, row) => sum + row.spent, 0n) });

  const monthly = periods.map((p) => ({ ...p, label: monthLabel(p.from), income: 0n, spent: 0n, count: 0 }));
  if (format !== 'csv') {
    for (const row of rows) {
      const bucket = monthly.find((p) => row.date >= p.from && row.date <= p.to);
      if (!bucket) continue;
      bucket[row.type === 'ingreso' ? 'income' : 'spent'] += row.cents;
      bucket.count++;
    }
  }
  return {
    ...config, period, movements, totals, byCategory, categoryChart, monthly,
    range: `${formatDate(period.from)} – ${formatDate(period.to)}`,
    historyRange: `${formatDate(periods[0].from)} – ${formatDate(period.to)}`,
    generated: generationDate.format(new Date()),
  };
}

const csvCell = (value) => {
  let cell = value == null ? '' : String(value);
  if (/^(?:[\t\r\n]|\s*[=+\-@])/u.test(cell)) cell = "'" + cell;
  return /[",\n\r;]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
};

function csvReport(report) {
  const header = ['Fecha', 'Tipo', 'Descripción', 'Categoría'];
  if (!report.personal) header.push('Miembro');
  header.push(report.personal ? `Monto (${report.currency})` : 'Monto', 'Nota');
  if (report.shared) header.push('Registrado por', 'Visibilidad');
  const lines = report.movements.map((row) => {
    const cells = [row.date, row.type, row.description, row.category?.name];
    if (!report.personal) cells.push(row.member?.name);
    cells.push(decimalAmount(row.cents), row.note);
    if (report.shared) cells.push(row.authorName, 'Hogar');
    return cells.map(csvCell).join(',');
  });
  return '\uFEFF' + [header.join(','), ...lines].join('\r\n');
}

async function sendReport(res, report, format) {
  const formats = {
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', () => require('./reportXlsx').createXlsx(report)],
    pdf: ['application/pdf', () => require('./reportPdf').createPdf(report)],
    csv: ['text/csv; charset=utf-8', () => csvReport(report)],
  };
  const [contentType, generate] = formats[format];
  const content = await generate();
  const prefix = report.personal ? 'finpro-personal' : 'finpro';
  res.attachment(`${prefix}-${report.period.from}_${report.period.to}.${format}`).type(contentType).send(content);
}

module.exports = { buildReport, sendReport, decimalAmount, formatDate, money, count, categoryName };
