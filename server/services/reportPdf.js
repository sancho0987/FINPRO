'use strict';
const PDFDocument = require('pdfkit');
const { categoryName, count, formatDate, money } = require('./reportExport');

const ink = '#10241E';
const muted = '#4A625A';
const green = '#0A7455';
const mint = '#4FD1A5';
const red = '#C93A35';
const pale = '#E9F5EF';
const line = '#DCE8E2';
const white = '#FFFFFF';
const margin = 42;
const printText = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();

function createPdf(report) {
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, info: { Title: 'FINPRO · Informe financiero', Author: 'FINPRO' } });
  doc.registerFont('Sora', require.resolve('@fontsource/sora/files/sora-latin-400-normal.woff'));
  doc.registerFont('Sora bold', require.resolve('@fontsource/sora/files/sora-latin-700-normal.woff'));
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  const cash = (cents) => money(cents, report.currency);
  const width = () => doc.page.width - 2 * margin;
  const bottom = () => doc.page.height - 55;
  const text = (value, x, y, { size = 10, color = ink, bold = false, width: w, ...options } = {}) => {
    doc.font(bold ? 'Sora bold' : 'Sora').fontSize(size).fillColor(color)
      .text(String(value ?? ''), x, y, { width: w, lineBreak: Boolean(w), ...options });
  };
  let page = 0;

  function addPage(cover = false) {
    doc.addPage({ size: 'A4', layout: cover ? 'portrait' : 'landscape', margin: 0 });
    page++;
    doc.rect(0, 0, doc.page.width, cover ? 102 : 76).fill(ink);
    doc.save().translate(margin, 22);
    doc.roundedRect(0, 0, 32, 32, 9).fill(mint);
    [[7, 15, 10], [13.5, 7, 18], [20, 11, 14]].forEach(([x, y, h]) => doc.roundedRect(x, y, 5, h, 1.6).fill('#05221A'));
    doc.restore();
    text('FINPRO', margin + 43, 28, { size: 19, color: mint, bold: true });
    text(report.range, doc.page.width - margin - 193, 31, { size: 10, width: 193, align: 'right', color: white });
    if (cover) text('Informe financiero del período', margin, 65, { size: 22, color: white, bold: true });
    else text('Informe financiero', margin + 129, 32, { size: 11, color: white });
    const footer = doc.page.height - 41;
    doc.moveTo(margin, footer).lineTo(doc.page.width - margin, footer).lineWidth(0.6).stroke(line);
    text(`Generado el ${report.generated} · Hora de Colombia`, margin, footer + 9, { size: 8, color: muted });
    text(`Página ${page}`, doc.page.width - margin - 100, footer + 9, { size: 8, width: 100, align: 'right', color: muted });
  }

  function card(label, value, x, y, w, color = ink) {
    doc.roundedRect(x, y, w, 58, 7).fill(pale);
    text(label, x + 12, y + 10, { size: 9, color: muted, bold: true });
    doc.font('Sora bold').fontSize(15);
    const size = Math.min(15, 15 * (w - 24) / (doc.widthOfString(value) || 1));
    text(value, x + 12, y + 28, { size, color, bold: true });
  }

  function categoryChart(y) {
    text('Gastos por categoría', margin, y, { size: 15, bold: true });
    y += 30;
    const rows = report.categoryChart;
    if (!rows.length) {
      text('Sin gastos en el período seleccionado.', margin, y, { color: muted });
      return y + 37;
    }
    const barX = margin + 180;
    const barWidth = width() - 335;
    const max = Number(rows[0].spent > rows.at(-1).spent ? rows[0].spent : rows.at(-1).spent);
    for (const row of rows) {
      text(printText(row.name), margin, y, { size: 9, width: 171, height: 14, ellipsis: true });
      doc.roundedRect(barX, y + 2, barWidth, 8, 4).fill(pale);
      const bar = Math.max(1, barWidth * Number(row.spent) / max);
      doc.roundedRect(barX, y + 2, bar, 8, Math.min(4, bar / 2)).fill(green);
      text(cash(row.spent), margin + width() - 150, y, { size: 9, width: 150, align: 'right', bold: true });
      y += 20;
    }
    return y + 26;
  }

  function monthlyChart(y) {
    text('Evolución mensual', margin, y, { size: 15, bold: true });
    text(`${report.historyRange} · ${report.currency}`, margin, y + 22, { size: 9, color: muted });
    if (!report.monthly.some((p) => p.count)) {
      text('Sin movimientos en el rango histórico.', margin, y + 44, { size: 10, color: muted });
      return y + 76;
    }
    for (const [i, label, color] of [[0, 'Ingresos', green], [1, 'Gastos', red]]) {
      const x = margin + width() - 137 + i * 74;
      doc.roundedRect(x, y + 22, 8, 8, 2).fill(color);
      text(label, x + 13, y + 21, { size: 8, color: muted });
    }
    const max = Math.max(...report.monthly.flatMap((p) => [Number(p.income), Number(p.spent)]));
    const axis = new Intl.NumberFormat('es-CO', { notation: 'compact', maximumFractionDigits: 1 });
    const graphX = margin + 61;
    const graphWidth = width() - 61;
    const graphTop = y + 55;
    const graphHeight = 115;
    const base = graphTop + graphHeight;
    for (let i = 0; i <= 4; i++) {
      const gridY = base - graphHeight * i / 4;
      doc.moveTo(graphX, gridY).lineTo(graphX + graphWidth, gridY).lineWidth(0.5).stroke(line);
      text(axis.format(max * i / 400), margin, gridY - 4, { size: 8, color: muted, width: 54, align: 'right' });
    }
    const step = graphWidth / report.monthly.length;
    const barWidth = Math.min(16, step * 0.32);
    report.monthly.forEach((p, i) => {
      const center = graphX + (i + 0.5) * step;
      const income = graphHeight * Number(p.income) / max;
      const spent = graphHeight * Number(p.spent) / max;
      if (income) doc.rect(center - barWidth - 1, base - income, barWidth, income).fill(green);
      if (spent) doc.rect(center + 1, base - spent, barWidth, spent).fill(red);
      if (report.monthly.length <= 12 || i % 2 === 0) {
        const labelWidth = report.monthly.length <= 12 ? step : step * 2;
        text(p.label, center - labelWidth / 2, base + 8, { size: 7.5, color: muted, width: labelWidth, align: 'center' });
      }
    });
    return base + 35;
  }

  function drawTable(y, title, columns, rows, options = {}) {
    const size = 8;
    const inset = 6;
    const header = () => {
      text(title, margin, y, { size: 16, bold: true });
      y += 27;
      doc.rect(margin, y, width(), 24).fill(green);
      let x = margin;
      for (const [label, colWidth, align] of columns) {
        text(label, x + inset, y + 6, { size, bold: true, color: white, width: colWidth - inset * 2, align });
        x += colWidth;
      }
      y += 24;
    };
    const rowHeight = (cells, total) => 2 * inset + Math.max(...cells.map((cell, i) => {
      const [, colWidth, align] = columns[i];
      doc.font(total || align === 'right' ? 'Sora bold' : 'Sora').fontSize(size);
      return doc.heightOfString(String(cell ?? ''), { width: colWidth - inset * 2 });
    }));
    if (y + 51 + (rows.length ? rowHeight(rows[0], false) : 30) > bottom()) { addPage(); y = 101; }
    header();
    if (!rows.length) {
      text(options.empty, margin + inset, y + 10, { color: muted, size: 9 });
      return y + 45;
    }
    function drawRow(cells, index, total = false) {
      const height = rowHeight(cells, total);
      if (y + height > bottom()) { addPage(); y = 101; header(); }
      doc.rect(margin, y, width(), height).fill(total ? pale : index % 2 === 0 ? '#F3F8F6' : white);
      let x = margin;
      cells.forEach((cell, i) => {
        const [, colWidth, align] = columns[i];
        text(cell, x + inset, y + inset, { size, bold: total || align === 'right', width: colWidth - inset * 2, align });
        x += colWidth;
      });
      y += height;
    }
    rows.forEach((cells, index) => drawRow(cells, index));
    if (options.total) drawRow(options.total, rows.length, true);
    return y + 25;
  }

  addPage(true);
  text(printText(report.name), margin, 121, { size: 11, color: muted, width: width() });
  text('Resumen financiero', margin, 150, { size: 15, bold: true });
  const totals = report.totals;
  const gap = 10;
  const third = (width() - 2 * gap) / 3;
  const half = (width() - gap) / 2;
  card('Ingresos', cash(totals.income), margin, 179, third, green);
  card('Gastos', cash(totals.spent), margin + third + gap, 179, third, red);
  card('Balance', cash(totals.balance), margin + 2 * (third + gap), 179, third, totals.balance < 0n ? red : green);
  card('Gastos hormiga', cash(totals.ant), margin, 247, half);
  card('Movimientos', count(totals.count), margin + half + gap, 247, half);
  const next = monthlyChart(categoryChart(337));

  if (report.movements.length) {
    addPage();
    const y = drawTable(101, 'Gastos por categoría', [['Categoría', width() - 275], [`Gastos (${report.currency})`, 145, 'right'], ['Movimientos', 130, 'right']],
      report.byCategory.map((c) => [printText(c.name), cash(c.spent), count(c.count)]), {
        empty: 'Sin gastos en el período.', total: ['Total gastos', cash(totals.spent), count(report.byCategory.reduce((sum, c) => sum + c.count, 0))],
      });

    const fixed = [['Fecha', 64], ['Tipo', 50], ['Categoría', 96], [`Monto (${report.currency})`, 137, 'right']];
    const author = report.shared ? 86 : 0;
    const member = report.personal ? 0 : 83;
    const free = width() - 64 - 50 - 96 - 137 - member - author;
    const columns = [...fixed, ['Descripción y nota', free]];
    if (member) columns.push(['Miembro', member]);
    if (author) columns.push(['Registrado por', author]);
    drawTable(y, 'Historial de movimientos', columns, report.movements.map((tx) => {
      const note = printText(tx.note);
      const description = [printText(tx.description), note ? `Nota: ${note}` : '', tx.isAnt ? 'Gasto hormiga' : ''].filter(Boolean).join('\n');
      const row = [formatDate(tx.date), tx.type === 'ingreso' ? 'Ingreso' : 'Gasto', printText(categoryName(tx)), cash(tx.cents), description];
      if (member) row.push(printText(tx.member?.name));
      if (author) row.push(printText(tx.authorName));
      return row;
    }));
  } else {
    text('Historial de movimientos', margin, next, { size: 15, bold: true });
    text('Sin movimientos en el período seleccionado.', margin, next + 26, { color: muted });
  }

  doc.end();
  return finished;
}

module.exports = { createPdf };
