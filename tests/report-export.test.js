'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { unzipSync, strFromU8 } = require('fflate');
const { newUser, categoryId, agent } = require('./helpers');
const { getDb } = require('../server/db');

const endpoint = '/api/reports/export';
const selected = { year: 2026, month: 10, months: 6 };

function binary(response, callback) {
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  response.on('error', callback);
  response.on('end', () => callback(null, Buffer.concat(chunks)));
}

async function download(client, format, query = {}) {
  const result = await client.get(endpoint).query({ ...selected, ...query, format }).buffer(true).parse(binary).expect(200);
  assert.match(result.headers['content-disposition'], new RegExp(`^attachment; filename="?finpro-.*\\.${format}"?$`));
  assert.equal(result.headers['cache-control'], 'no-store');
  return result.body;
}

test('exporta el corte, filtros, montos exactos y únicamente movimientos del usuario en Excel y CSV', async () => {
  const { a, user } = await newUser();
  const other = await newUser();
  const category = await categoryId(a);
  const otherCategory = await categoryId(other.a);
  const settings = (await a.get('/api/settings').expect(200)).body.settings;
  await a.put('/api/settings').send({ ...settings, cutoffDay: 15, antLimit: 100 }).expect(200);
  const db = getDb();
  const insert = db.prepare('INSERT INTO transactions (user_id, category_id, type, amount_cents, description, note, date) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const write = (type, value, description, date) => insert.run(user.id, category, type, value, description, 'revisión', date);
  write('gasto', 271n, '=2+2', '2026-11-15');
  write('gasto', 1n, 'Café', '2026-12-14');
  write('ingreso', 9007199254740993n, 'Ingreso exacto', '2026-12-01');
  write('gasto', 145n, 'Histórico', '2026-11-14');
  write('gasto', 155n, 'Siguiente período', '2026-12-15');
  insert.run(other.user.id, otherCategory, 'gasto', 987n, 'Otro usuario', 'revisión', '2026-11-15');

  await agent().get(endpoint).query({ ...selected, format: 'xlsx' }).expect(401);
  await a.get(endpoint).query({ ...selected, format: 'exe' }).expect(400);
  const buffer = await download(a, 'xlsx');
  const parts = unzipSync(buffer);
  assert.match(strFromU8(parts['xl/charts/chart1.xml']), /<c:v>2\.72<\/c:v>/);
  assert.match(strFromU8(parts['xl/charts/chart2.xml']), /<c:v>1\.45<\/c:v>/);
  assert.match(strFromU8(parts['xl/worksheets/sheet2.xml']), /<autoFilter ref="A5:H8"/);

  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  assert.deepEqual(book.worksheets.map((sheet) => sheet.name), ['Resumen financiero', 'Movimientos', 'Gastos por categoría', 'Evolución mensual']);
  const [summary, details, categories, monthly] = book.worksheets;
  assert.equal(summary.getCell('A2').value, '15/11/2026 – 14/12/2026');
  assert.equal(summary.getCell('A6').value, 'COP 90071992547409.93');
  assert.equal(summary.getCell('C6').value, 2.72);
  assert.equal(summary.getCell('E6').value, 'COP 90071992547407.21');
  assert.equal(summary.getCell('G6').value, 2.72);
  assert.equal(summary.getCell('I6').value, 3);
  assert.equal(details.getCell('A6').value.toISOString().slice(0, 10), '2026-12-14');
  assert.equal(details.getCell('C8').value, '=2+2');
  assert.equal(details.getCell('F7').value, 'COP 90071992547409.93');
  assert.equal(details.views[0].ySplit, 5);
  assert.equal(categories.getCell('B7').value, 2.72);
  assert.equal(monthly.getCell('E10').value, 1.45);
  assert.equal(monthly.getCell('E11').value, 2.72);

  const csv = (await download(a, 'csv', { type: 'gasto', categoryId: category, memberId: 'none', q: 'revisión', minAmount: 1 })).toString();
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /'=2\+2,Alimentación,,2\.71,revisión/);
  assert.doesNotMatch(csv, /Histórico|Café|Ingreso exacto|Otro usuario|Siguiente período/);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM transactions WHERE user_id = ?').get(user.id).total, 5);
});

test('genera los tres formatos sin datos y pagina un historial de 1.205 movimientos', async () => {
  const { a, user } = await newUser();
  const empty = { year: 2027 };
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await download(a, 'xlsx', empty));
  assert.equal(book.worksheets[0].getCell('I6').value, 0);
  assert.match(book.worksheets[1].getCell('A6').value, /Sin movimientos/);
  const emptyPdf = (await download(a, 'pdf', empty)).toString('latin1');
  assert.match(emptyPdf, /^%PDF-/);
  assert.equal((emptyPdf.match(/\/Type \/Page\b/g) || []).length, 1);
  assert.equal((await download(a, 'csv', empty)).toString().split('\r\n').length, 1);

  const category = await categoryId(a);
  const stmt = getDb().prepare('INSERT INTO transactions (user_id, category_id, type, amount_cents, description, note, date) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 1205; i++) stmt.run(user.id, category, 'gasto', 101, `Movimiento ${i}`, i === 1204 ? 'Nota extensa '.repeat(20) : '', '2026-11-27');
  await book.xlsx.load(await download(a, 'xlsx'));
  assert.equal(book.worksheets[0].getCell('I6').value, 1205);
  assert.equal(book.worksheets[1].getCell('C1210').value, 'Movimiento 0');
  const pdf = (await download(a, 'pdf')).toString('latin1');
  assert.match(pdf, /^%PDF-/);
  assert.ok((pdf.match(/\/Type \/Page\b/g) || []).length > 35);
  assert.match(pdf, /%%EOF\s*$/);
});
