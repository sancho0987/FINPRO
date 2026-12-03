import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignmentTotals, calculateFamily, familyPeople } from '../client/src/legacy/pages/family-data.mjs';

const food = { id: 'food', name: 'Alimentación', color: '#4fd1a5' };
const travel = { id: 'travel', name: 'Transporte', color: '#6b9fff' };
const categories = new Map([[food.id, food], [travel.id, travel]]);
const residents = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Bruno' }, { id: 'c', name: 'Camila' }];
const movements = [
  { id: 1, type: 'gasto', cents: 1101, categoryId: food.id, authorId: 'a', memberId: 42, authorName: 'Ana' },
  { id: 2, type: 'gasto', cents: 2202, categoryId: travel.id, authorId: 'b', memberId: 42, authorName: 'Bruno' },
  { id: 3, type: 'ingreso', cents: 5100, categoryId: food.id, authorId: 'b', authorName: 'Bruno' },
  { id: 4, type: 'gasto', cents: 1101, categoryId: food.id, authorId: 'former', authorName: 'Cuenta histórica' },
];
const people = familyPeople(movements, residents, true);

test('el resumen suma en centavos, agrupa por autor y conserva autores históricos', () => {
  const report = calculateFamily(movements, people, categories, { byAuthor: true });
  assert.deepEqual([report.spent, report.income, report.balance, report.count], [4404, 5100, 696, 4]);
  assert.deepEqual(report.members.map(({ name, cents, share }) => [name, cents, share]), [
    ['Bruno', 2202, 50], ['Ana', 1101, 25], ['Cuenta histórica', 1101, 25], ['Camila', 0, 0],
  ]);
  assert.deepEqual(report.categories.map(({ name, cents, share }) => [name, cents, share]), [
    ['Alimentación', 2202, 50], ['Transporte', 2202, 50],
  ]);
  assert.deepEqual(report.history.map(({ id }) => id), [4, 3, 2, 1]);
});

test('combina los filtros y calcula porcentajes sobre el gasto filtrado', () => {
  const report = calculateFamily(movements, people, categories, { byAuthor: true, member: 'b', category: travel.id });
  assert.deepEqual([report.spent, report.income, report.balance, report.count], [2202, 0, -2202, 1]);
  assert.equal(report.members[0].share, 100);
  assert.equal(report.categories[0].share, 100);
  assert.deepEqual(report.history.map(({ id }) => id), [2]);
  const incomeOnly = calculateFamily(movements, people, categories, { byAuthor: true, member: 'b', category: food.id });
  assert.deepEqual([incomeOnly.spent, incomeOnly.income, incomeOnly.count], [0, 5100, 1]);
  assert.deepEqual(incomeOnly.categories, []);
  assert.deepEqual(incomeOnly.history.map(({ id }) => id), [3]);
  assert.equal(incomeOnly.members[0].share, 0);
});

test('los perfiles de asignación conservan sus totales y el modo local agrupa por perfil', () => {
  const assignments = assignmentTotals(movements);
  assert.deepEqual(assignments.get(42), { spent: 3303, count: 2 });
  assert.deepEqual(assignments.get('unassigned'), { spent: 1101, count: 1 });
  const localPeople = familyPeople(movements, [{ id: 42, name: 'Perfil familiar' }], false);
  const report = calculateFamily(movements, localPeople, categories, { byAuthor: false, member: '42' });
  assert.equal(report.spent, 3303);
  assert.equal(report.members[0].name, 'Perfil familiar');
  const empty = calculateFamily([], new Map(), categories, { byAuthor: true });
  assert.deepEqual(empty, { income: 0, spent: 0, balance: 0, count: 0, members: [], categories: [], history: [] });
});

test('el gráfico por responsable coincide con las tarjetas aunque otra cuenta registre el gasto', () => {
  const assignedToChild = [{
    id: 8, type: 'gasto', cents: 7850, categoryId: food.id,
    authorId: 'parent-account', authorName: 'Nicolás', memberId: 'child-profile',
  }];
  const assignedPeople = familyPeople(assignedToChild, [{ id: 'child-profile', name: 'Hijo' }], false);
  const chart = calculateFamily(assignedToChild, assignedPeople, categories, { byAuthor: false });

  assert.deepEqual(assignmentTotals(assignedToChild).get('child-profile'), { spent: 7850, count: 1 });
  assert.deepEqual(chart.members.map(({ name, cents }) => [name, cents]), [['Hijo', 7850]]);
});

test('el responsable vinculado muestra el nombre actual de la cuenta en filtros y gráficos', () => {
  const assigned = [{ id: 10, type: 'gasto', cents: 1000, categoryId: food.id, memberId: 'profile', authorName: 'VIVI' }];
  const people = familyPeople(assigned, [{ id: 'profile', name: 'Sancho', accountName: 'VIVI' }], false);
  assert.equal(people.get('profile'), 'VIVI');
  assert.equal(calculateFamily(assigned, people, categories, { byAuthor: false }).members[0].name, 'VIVI');
});
