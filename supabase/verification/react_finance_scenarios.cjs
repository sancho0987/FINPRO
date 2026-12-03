'use strict';

const assert = require('node:assert/strict');

module.exports = async function verifyReactFinance({ a, b, origin, suffix, password, request, beforeMigration }) {
  const go = async (page, route, title) => {
    await page.goto(origin + route);
    await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
  };
  const register = async (page, name, alias) => {
    await page.goto(origin + '/register');
    await page.getByLabel('Nombre', { exact: true }).fill(name);
    await page.getByLabel('Correo electrónico').fill(`${alias}-${suffix}@example.test`);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByLabel('Confirmar contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Crear cuenta' }).click();
    await page.getByRole('heading', { level: 1, name: 'Resumen' }).waitFor();
    return request(page, 'GET', '/api/bootstrap', 200);
  };
  const owner = await register(a, 'Andrés de prueba', 'owner');
  assert.ok(owner.householdId);

  const openExpense = async (page, account) => {
    await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Familia' }).click();
    await page.getByRole('heading', { name: 'Integrantes del hogar' }).waitFor();
    await page.getByRole('button', { name: 'Nuevo movimiento' }).filter({ visible: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Nuevo movimiento' });
    await dialog.getByLabel('Monto').fill('24000');
    await dialog.getByRole('combobox', { name: 'Categoría familiar', exact: true }).selectOption(account.categories[0].id);
    return dialog;
  };

  if (beforeMigration) {
    await a.getByRole('button', { name: 'Presupuesto personal', exact: true }).click();
    const unavailable = a.getByRole('dialog', { name: 'Presupuesto personal no disponible' });
    await unavailable.getByRole('button', { name: 'Reintentar' }).click();
    await unavailable.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
    const dialog = await openExpense(a, owner);
    assert.equal(await dialog.getByRole('combobox', { name: 'Miembro', exact: true }).inputValue(), '');
    await dialog.getByText('Movimiento sin integrante asignado', { exact: true }).waitFor();
    const description = 'Gasto antes de la migración';
    await request(a, 'POST', '/api/transactions', 503, {
      type: 'gasto', visibility: 'shared', categoryId: owner.categories[0].id,
      amount: 24000, description, date: await dialog.getByLabel('Fecha', { exact: true }).inputValue(),
    });
    const movements = await request(a, 'GET', `/api/transactions?visibility=shared&q=${encodeURIComponent(description)}`, 200);
    assert.equal(movements.total, 0);
    console.log('PASS React shows the pre-migration budget and assignment states; implicit assignment returns 503 and saves nothing');
    return;
  }

  await a.getByRole('button', { name: 'Presupuesto personal', exact: true }).click();
  const finance = a.getByRole('dialog', { name: 'Presupuesto personal', exact: true });
  await finance.getByLabel('Presupuesto mensual').fill('170500');
  await finance.getByLabel('Límite por gasto hormiga (COP)').fill('3000');
  await finance.getByLabel(/Alimentación/).fill('25000');
  await finance.getByRole('button', { name: 'Guardar cambios' }).click();
  await finance.waitFor({ state: 'hidden' });
  await a.reload();
  await a.getByRole('button', { name: 'Presupuesto personal', exact: true }).click();
  assert.equal(await finance.getByLabel('Presupuesto mensual').inputValue(), '170.500');
  assert.equal(await finance.getByLabel(/Alimentación/).inputValue(), '25.000');
  await finance.getByRole('button', { name: 'Cerrar' }).click();
  const budgetCategories = a.getByRole('region', { name: 'Presupuesto por categoría' });
  await budgetCategories.getByText('Vivienda', { exact: false }).waitFor();
  assert.equal(await budgetCategories.locator('.cat-row').count(), 11);
  await a.getByRole('img', { name: 'Gasto diario de los últimos 14 días' }).waitFor();
  await a.getByRole('img', { name: 'Ingresos y gastos personales por mes' }).waitFor();
  console.log('PASS React edits and reloads the monthly and category budget');

  const guest = await register(b, 'Felipe de prueba', 'guest');
  const guestFinance = await request(b, 'GET', '/api/personal-finance', 200);
  assert.equal(guestFinance.settings.monthlyBudget, 0);
  await go(a, '/familia', 'Familia');
  await a.getByRole('button', { name: 'Generar código' }).click();
  const code = await a.getByLabel('Código generado').inputValue();
  assert.match(code, /^[A-HJ-NP-Z2-9]{8,10}$/);
  await go(b, '/familia', 'Familia');
  const invitation = b.getByRole('textbox', { name: 'Código de invitación' });
  await invitation.fill(code.toLowerCase());
  assert.ok(await invitation.evaluate((input) => input.checkValidity()), 'The form must accept the generated invitation code');
  const [submitted] = await Promise.all([
    b.waitForResponse((entry) => entry.url().endsWith('/api/household/requests') && entry.request().method() === 'POST'),
    b.getByRole('button', { name: 'Solicitar acceso', exact: true }).click(),
  ]);
  assert.equal(submitted.status(), 201);
  await b.getByText('Solicitud enviada. Un administrador debe revisarla.', { exact: true }).waitFor();
  await go(a, '/familia', 'Familia');
  const pending = a.getByRole('listitem').filter({ has: a.getByText(guest.user.name, { exact: true }) });
  const [approved] = await Promise.all([
    a.waitForResponse((entry) => new URL(entry.url()).pathname.startsWith('/api/household/requests/') && entry.request().method() === 'POST'),
    pending.getByRole('button', { name: 'Aceptar', exact: true }).click(),
  ]);
  assert.equal(approved.status(), 200);
  await a.locator('.member-grid').getByRole('heading', { name: guest.user.name }).waitFor();
  const guestInHouse = await request(b, 'GET', '/api/bootstrap', 200);
  assert.equal(guestInHouse.householdId, owner.householdId);

  await a.getByRole('button', { name: 'Añadir integrante sin cuenta' }).click();
  const editor = a.getByRole('dialog', { name: 'Nuevo integrante' });
  await editor.getByLabel('Nombre', { exact: true }).fill('Perfil anterior');
  await editor.getByRole('button', { name: 'Guardar integrante' }).click();
  await a.locator('.member-grid').getByRole('heading', { name: 'Perfil anterior' }).waitFor();
  const profileData = await request(a, 'GET', '/api/members', 200);
  const former = profileData.members.find((member) => member.name === 'Perfil anterior');
  assert.ok(former);
  const historical = await request(a, 'POST', '/api/transactions', 201, {
    type: 'gasto', visibility: 'shared', categoryId: owner.categories[0].id, memberId: former.id,
    amount: 12500, description: 'Gasto histórico del perfil', note: '', date: new Date().toISOString().slice(0, 10),
  });
  await a.getByRole('button', { name: 'Vincular cuenta a Perfil anterior' }).click();
  const linking = a.getByRole('dialog', { name: 'Vincular cuenta' });
  await linking.getByRole('combobox', { name: 'Cuenta', exact: true }).selectOption(guest.user.id);
  await linking.getByRole('button', { name: 'Vincular', exact: true }).click();
  await linking.waitFor({ state: 'hidden' });
  await a.locator('.member-grid').getByRole('heading', { name: 'Perfil anterior' }).waitFor({ state: 'hidden' });
  const members = (await request(a, 'GET', '/api/members', 200)).members;
  assert.equal(members.filter((member) => member.accountId === guest.user.id).length, 1);
  assert.equal(members.find((member) => member.accountId === guest.user.id).id, former.id);
  assert.equal((await request(a, 'GET', `/api/transactions/${historical.transaction.id}`, 200)).transaction.memberId, former.id);

  await go(b, '/dashboard', 'Resumen');
  const expense = await openExpense(b, guestInHouse);
  const member = expense.getByRole('combobox', { name: 'Miembro', exact: true });
  assert.equal(await member.inputValue(), former.id);
  await member.selectOption('');
  await expense.getByText('Movimiento sin integrante asignado', { exact: true }).waitFor();
  await member.selectOption(former.id);
  await expense.getByText('Responsable', { exact: true }).waitFor();
  await expense.getByText(guest.user.name, { exact: true }).waitFor();
  await expense.getByLabel('Descripción').fill('Mercado familiar React');
  const saved = b.waitForResponse((entry) => entry.url().endsWith('/api/transactions') && entry.request().method() === 'POST');
  await expense.getByRole('button', { name: 'Guardar', exact: true }).click();
  const response = await saved;
  assert.equal(response.status(), 201);
  assert.equal(response.request().postDataJSON().memberId, former.id);
  const result = (await response.json()).transaction;
  assert.equal(result.memberId, former.id);
  const row = b.getByRole('row').filter({ hasText: 'Mercado familiar React' });
  await row.getByText(guest.user.name, { exact: false }).waitFor();
  await b.getByRole('img', { name: 'Gráfico de barras de gastos por responsable' }).waitFor();
  await b.getByRole('img', { name: 'Gráfico circular de gastos por categoría' }).waitFor();
  const otherExpense = b.getByRole('row').filter({ hasText: 'Gasto histórico del perfil' });
  await otherExpense.waitFor();
  assert.equal(await otherExpense.getByRole('button', { name: /Eliminar gasto/ }).count(), 0);
  await row.getByRole('button', { name: 'Eliminar gasto Mercado familiar React' }).click();
  await b.getByRole('dialog', { name: 'Eliminar gasto familiar' }).getByRole('button', { name: 'Eliminar gasto', exact: true }).click();
  await row.waitFor({ state: 'hidden' });
  await otherExpense.waitFor();
  await request(b, 'GET', `/api/transactions/${result.id}`, 404);
  console.log('PASS React submits and approves invitations, preserves linked history, selects a responsible member and enforces deletion permissions');

  await go(a, '/familia', 'Familia');
  await a.getByRole('button', { name: 'Añadir integrante sin cuenta' }).click();
  await editor.getByLabel('Nombre', { exact: true }).fill('Integrante sin cuenta');
  await editor.getByRole('button', { name: 'Guardar integrante' }).click();
  const roster = a.locator('.member-grid');
  const manualMember = roster.getByRole('heading', { name: 'Integrante sin cuenta', exact: true });
  await manualMember.waitFor();
  const guestCard = roster.locator('article').filter({ has: a.getByRole('heading', { name: guest.user.name, exact: true }) });
  a.once('dialog', (dialog) => dialog.accept());
  const [removed] = await Promise.all([
    a.waitForResponse((entry) => new URL(entry.url()).pathname === `/api/admin/users/${guest.user.id}`
      && entry.request().method() === 'DELETE'),
    guestCard.getByRole('button', { name: 'Quitar', exact: true }).click(),
  ]);
  assert.equal(removed.status(), 200);
  await guestCard.waitFor({ state: 'hidden' });
  const detached = await request(b, 'GET', '/api/household', 200);
  assert.equal(detached.id, null);
  assert.deepEqual(detached.archivedHomes.map((home) => home.id), [guest.householdId]);
  const retainedProfile = (await request(a, 'GET', '/api/members', 200)).members.find((member) => member.id === former.id);
  assert.equal(retainedProfile?.assignable, false);
  const historicalRow = a.getByRole('row').filter({ hasText: 'Gasto histórico del perfil' });
  await historicalRow.getByText('Perfil anterior', { exact: false }).waitFor();
  assert.equal((await request(a, 'GET', `/api/transactions/${historical.transaction.id}`, 200)).transaction.memberId, former.id);
  assert.equal(await roster.getByRole('heading', { name: 'Perfil anterior', exact: true }).count(), 0);
  await manualMember.waitFor();
  await a.reload();
  await manualMember.waitFor();
  assert.equal(await roster.getByRole('heading', { name: 'Perfil anterior', exact: true }).count(), 0);
  console.log('PASS React removes the former member from the roster and retains historical expenses and manual members');

  await go(b, '/familia', 'Familia');
  await invitation.fill(code);
  await b.getByRole('button', { name: 'Solicitar acceso', exact: true }).click();
  await b.getByText('Solicitud enviada. Un administrador debe revisarla.', { exact: true }).waitFor();
  await go(a, '/familia', 'Familia');
  const [readmitted] = await Promise.all([
    a.waitForResponse((entry) => new URL(entry.url()).pathname.startsWith('/api/household/requests/') && entry.request().method() === 'POST'),
    pending.getByRole('button', { name: 'Aceptar', exact: true }).click(),
  ]);
  assert.equal(readmitted.status(), 200);
  await guestCard.waitFor();
  assert.equal((await request(b, 'GET', '/api/bootstrap', 200)).householdId, owner.householdId);
  const linkedProfiles = (await request(a, 'GET', '/api/members', 200)).members.filter((member) => member.accountId === guest.user.id);
  assert.deepEqual(linkedProfiles.map(({ id, assignable }) => [id, assignable]), [[former.id, true]]);
  await request(b, 'DELETE', '/api/household/membership', 200, { householdId: owner.householdId });
  await go(b, '/familia', 'Familia');
  await b.getByRole('button', { name: 'Recuperar mi hogar anterior', exact: true }).click();
  await b.getByRole('heading', { name: 'Integrantes del hogar' }).waitFor();
  assert.equal((await request(b, 'GET', '/api/bootstrap', 200)).householdId, guest.householdId);
  console.log('PASS React readmits a former member, reuses their assignment profile and restores their own home');

  await go(a, '/reportes', 'Reportes');
  for (const scope of ['Personal', 'Del hogar']) {
    await a.getByRole('navigation', { name: 'Contexto financiero' }).getByRole('link', { name: scope }).click();
    await a.getByRole('heading', { name: 'Resumen comparativo' }).waitFor();
    for (const [format, extension] of [['PDF', '.pdf'], ['Excel', '.xlsx']]) {
      await a.getByRole('button', { name: 'Exportar período', exact: true }).click();
      const [download] = await Promise.all([
        a.waitForEvent('download'),
        a.getByRole('dialog', { name: 'Exportar período' }).getByRole('button', { name: `Descargar ${format}` }).click(),
      ]);
      assert.ok(download.suggestedFilename().endsWith(extension));
      assert.equal(await download.failure(), null);
    }
  }
  console.log('PASS React downloads PDF and Excel for both personal and shared scopes');
};
