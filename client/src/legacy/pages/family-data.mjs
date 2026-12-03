const memberKey = (movement, byAuthor) => (byAuthor ? movement.authorId : movement.memberId) ?? 'unassigned';

export function familyPeople(movements, members, byAuthor) {
  const people = new Map(members.map(({ id, name, accountName }) => [id, accountName || name]));
  for (const movement of movements) {
    const key = memberKey(movement, byAuthor);
    if (!people.has(key)) {
      people.set(key, byAuthor ? movement.authorName || 'Cuenta anterior' : 'Sin asignar');
    }
  }
  return people;
}

export function assignmentTotals(movements) {
  const assignments = new Map();
  for (const movement of movements) {
    if (movement.type !== 'gasto') continue;
    const key = memberKey(movement, false);
    const totals = assignments.get(key) ?? { spent: 0, count: 0 };
    totals.spent += movement.cents;
    totals.count++;
    assignments.set(key, totals);
  }
  return assignments;
}

export function calculateFamily(movements, people, categories, { member = '', category = '', byAuthor }) {
  const spendingByPerson = new Map([...people].filter(([id]) => !member || String(id) === member)
    .map(([id, name]) => [id, { id, name, cents: 0 }]));
  const spendingByCategory = new Map();
  const history = [];
  let spent = 0;
  let income = 0;
  let count = 0;

  for (const movement of movements) {
    const person = memberKey(movement, byAuthor);
    const categoryKey = movement.categoryId ?? 'uncategorized';
    if ((member && String(person) !== member) || (category && String(categoryKey) !== category)) continue;
    count++;
    history.push(movement);
    if (movement.type === 'ingreso') {
      income += movement.cents;
      continue;
    }
    spent += movement.cents;
    spendingByPerson.get(person).cents += movement.cents;
    const tag = spendingByCategory.get(categoryKey) ?? {
      id: categoryKey, name: categories.get(categoryKey)?.name ?? 'Sin categoría',
      color: categories.get(categoryKey)?.color ?? '#94a3b8', cents: 0,
    };
    tag.cents += movement.cents;
    spendingByCategory.set(categoryKey, tag);
  }

  const breakdown = (values) => [...values].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, 'es'))
    .map((entry) => ({ ...entry, share: spent ? entry.cents / spent * 100 : 0 }));

  return {
    spent, income, balance: income - spent, count,
    members: breakdown(spendingByPerson.values()), categories: breakdown(spendingByCategory.values()),
    history: history.reverse(),
  };
}
