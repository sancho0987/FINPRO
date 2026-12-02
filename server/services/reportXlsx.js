'use strict';
const ExcelJS = require('exceljs');
const { addReportCharts } = require('./reportXlsxCharts');
const { categoryName, decimalAmount } = require('./reportExport');

const dark = 'FF10241E';
const green = 'FF0A7455';
const pale = 'FFE4F4ED';
const muted = 'FF536660';
const white = 'FFFFFFFF';
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const font = (argb, size = 11, bold = false) => ({ name: 'Calibri', size, bold, color: { argb } });
const asDate = (value) => new Date(`${value}T00:00:00Z`);
const dateFormat = 'dd/mm/yyyy';
const moneyFormat = (currency) => `"${currency} "#,##0.00;[Red]-"${currency} "#,##0.00`;
const maxExcelCents = 999_999_999_999_999n;

function amount(cell, cents, currency) {
  if (cents > maxExcelCents || cents < -maxExcelCents) {
    cell.value = `${currency} ${decimalAmount(cents)}`;
  } else {
    cell.value = Number(decimalAmount(cents));
    cell.numFmt = moneyFormat(currency);
  }
  cell.alignment = { ...cell.alignment, horizontal: 'right' };
}

function banner(sheet, row, from, to, value, background, text, size, height, bold = false) {
  sheet.mergeCells(row, from, row, to);
  const cell = sheet.getCell(row, from);
  cell.value = value;
  cell.fill = fill(background);
  cell.font = font(text, size, bold);
  cell.alignment = { vertical: 'middle', indent: 1 };
  sheet.getRow(row).height = height;
  return cell;
}

function addSheet(book, name, widths, report, split = 5, subtitle = report.range) {
  const sheet = book.addWorksheet(name, { properties: { tabColor: { argb: green } },
    views: [{ state: 'frozen', ySplit: split, showGridLines: false, zoomScale: 95 }] });
  sheet.columns = widths.map((width) => ({ width }));
  banner(sheet, 1, 1, widths.length, `FINPRO   /   ${name}`, dark, white, 21, 39, true);
  banner(sheet, 2, 1, widths.length, subtitle, pale, green, 12, 25, true);
  banner(sheet, 3, 1, widths.length, report.name, white, muted, 11, 22);
  return sheet;
}

function addTable(sheet, headers, rows, { moneyCols = [], dateCols = [], wrapCols = [], currency, empty, totals }) {
  const styleRow = (row, background, foreground, bold = false) => {
    for (let col = 1; col <= headers.length; col++) {
      const cell = row.getCell(col);
      cell.fill = fill(background);
      cell.font = font(foreground, 11, bold);
      cell.alignment = { vertical: 'middle', wrapText: wrapCols.includes(col) };
    }
    row.height = bold ? 23 : 20;
  };
  const header = sheet.getRow(5);
  header.values = headers;
  styleRow(header, green, white, true);

  function writeRow(index, values, total = false) {
    const row = sheet.getRow(index);
    styleRow(row, total ? pale : index % 2 ? white : 'FFF3F8F6', dark, total);
    values.forEach((value, i) => {
      const col = i + 1;
      const cell = row.getCell(col);
      if (moneyCols.includes(col) && typeof value === 'bigint') amount(cell, value, currency);
      else if (dateCols.includes(col) && value) { cell.value = asDate(value); cell.numFmt = dateFormat; }
      else cell.value = value;
    });
    if (wrapCols.length) {
      const lines = wrapCols.map((col) => String(values[col - 1] ?? '').split(/\r?\n/)
        .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / (sheet.getColumn(col).width * 0.77))), 0));
      row.height = Math.min(400, Math.max(20, 6 + 14 * Math.max(...lines)));
    }
  }

  rows.forEach((values, index) => writeRow(index + 6, values));
  sheet.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + rows.length, column: headers.length } };
  if (empty && !rows.length) banner(sheet, 6, 1, headers.length, empty, white, muted, 11, 24);
  if (totals) writeRow(6 + Math.max(rows.length, empty ? 1 : 0), totals, true);
}

async function createXlsx(report) {
  const { totals, currency, movements, byCategory, monthly } = report;
  const book = new ExcelJS.Workbook();
  book.creator = 'FINPRO';
  book.title = 'Informe financiero';
  const summary = addSheet(book, 'Resumen financiero', Array(10).fill(12), report, 3);
  const kpis = [['Ingresos', totals.income], ['Gastos', totals.spent], ['Balance', totals.balance], ['Gastos hormiga', totals.ant], ['Movimientos', totals.count]];
  kpis.forEach(([label, value], index) => {
    const col = 1 + index * 2;
    banner(summary, 5, col, col + 1, label, green, white, 11, 23, true);
    const cell = banner(summary, 6, col, col + 1, typeof value === 'bigint' ? null : value, pale, dark, 14, 32, true);
    if (typeof value === 'bigint') amount(cell, value, currency);
    if (cell.type === ExcelJS.ValueType.String) cell.font = font(dark, 10, true);
  });
  banner(summary, 8, 1, 10, `Generado el ${report.generated}  ·  Evolución del ${report.historyRange}`, white, muted, 11, 22);
  if (!movements.length) banner(summary, 9, 1, 10, 'Sin movimientos en el período seleccionado.', white, muted, 12, 23);
  if (!byCategory.length) banner(summary, 11, 1, 10, 'Gastos por categoría · Sin gastos en el período.', pale, green, 12, 25, true);
  if (!monthly.some((p) => p.count)) banner(summary, byCategory.length ? 28 : 13, 1, 10, 'Evolución mensual · Sin movimientos en el rango histórico.', pale, green, 12, 25, true);

  const movementHeaders = ['Fecha', 'Tipo', 'Descripción', 'Categoría'];
  const movementWidths = [15, 13, 38, 26];
  if (!report.personal) { movementHeaders.push('Miembro'); movementWidths.push(25); }
  const amountColumn = movementHeaders.length + 1;
  movementHeaders.push(`Monto (${currency})`, 'Nota', 'Hormiga');
  movementWidths.push(32, 52, 12);
  if (report.shared) { movementHeaders.push('Registrado por'); movementWidths.push(26); }
  const lastSheetSize = 1_048_571;
  for (let start = 0; start < Math.max(movements.length, 1); start += lastSheetSize) {
    const part = movements.slice(start, start + lastSheetSize);
    const name = start ? `Movimientos ${start / lastSheetSize + 1}` : 'Movimientos';
    const sheet = addSheet(book, name, movementWidths, report);
    const rows = part.map((tx) => {
      const row = [tx.date, tx.type === 'ingreso' ? 'Ingreso' : 'Gasto', tx.description, categoryName(tx)];
      if (!report.personal) row.push(tx.member?.name);
      row.push(tx.cents, tx.note, tx.isAnt ? 'Sí' : '');
      if (report.shared) row.push(tx.authorName);
      return row;
    });
    const wrapCols = report.personal ? [3, 4, 6] : [3, 4, 5, 7];
    if (report.shared) wrapCols.push(9);
    addTable(sheet, movementHeaders, rows, { moneyCols: [amountColumn], dateCols: [1], wrapCols, currency, empty: 'Sin movimientos en el período.' });
  }

  addTable(addSheet(book, 'Gastos por categoría', [42, 32, 19], report), ['Categoría', `Gastos (${currency})`, 'Movimientos'],
    byCategory.map((c) => [c.name, c.spent, c.count]), {
      moneyCols: [2], currency, empty: 'Sin gastos en el período.', totals: ['Total gastos', totals.spent, byCategory.reduce((sum, c) => sum + c.count, 0)],
    });

  if (monthly.length > 1 || monthly.some((p) => p.count)) {
    addTable(addSheet(book, 'Evolución mensual', [20, 15, 15, 31, 31, 31], report, 5, report.historyRange),
      ['Período', 'Desde', 'Hasta', `Ingresos (${currency})`, `Gastos (${currency})`, `Balance (${currency})`],
      monthly.map((p) => [p.label, p.from, p.to, p.income, p.spent, p.income - p.spent]), { moneyCols: [4, 5, 6], dateCols: [2, 3], currency });
  }
  const buffer = await book.xlsx.writeBuffer();
  return addReportCharts(buffer, report);
}

module.exports = { createXlsx };
