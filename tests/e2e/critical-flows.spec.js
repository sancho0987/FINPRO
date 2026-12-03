const { test, expect } = require('@playwright/test');

const password = 'Clave1234';

test('permite ver contraseñas y vuelve al inicio de sesión tras recuperarla', async ({ page }) => {
  await page.goto('/login');
  const loginPassword = page.getByLabel('Contraseña', { exact: true });
  await loginPassword.fill('Clave1234');
  await page.getByRole('button', { name: 'Mostrar contraseña', exact: true }).click();
  await expect(loginPassword).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Ocultar contraseña', exact: true }).click();
  await expect(loginPassword).toHaveAttribute('type', 'password');

  await page.route('**/api/auth/recovery/password', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await page.goto('/reset?recovery=1');
  await page.getByLabel('Nueva contraseña', { exact: true }).fill('NuevaClave123');
  await page.getByLabel('Confirmar contraseña', { exact: true }).fill('NuevaClave123');
  await page.getByRole('button', { name: 'Mostrar nueva contraseña' }).click();
  await expect(page.getByLabel('Nueva contraseña', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Mostrar confirmar contraseña' }).click();
  await expect(page.getByLabel('Confirmar contraseña', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(page).toHaveURL(/\/login\?password=updated$/);
  await expect(page.getByRole('status')).toContainText('Tu contraseña fue actualizada');
});

async function register(page, testInfo) {
  const email = `e2e-${testInfo.project.name}-${Date.now()}@example.test`;
  await page.goto('/register');
  await page.getByLabel('Nombre', { exact: true }).fill('Usuario E2E');
  await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByLabel('Confirmar contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('#view h1')).toHaveText('Resumen');
  return email;
}

test('el responsable familiar muestra el avatar de su cuenta vinculada', async ({ page }, testInfo) => {
  await register(page, testInfo);
  const homeId = 'household-test';
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const member = (id, name, accountId, avatar) => ({ id, name, accountName: name, accountId, avatar: { character: avatar }, role: 'Integrante', emoji: '👤', color: '#4fd1a5', assignable: true });
    await route.fulfill({ response, json: { ...data, sharedHouseholds: true, householdId: homeId, householdRole: 'owner',
      user: { ...data.user, avatar: { character: 'kiwi' } },
      members: [member('own', 'Mi cuenta', data.user.id, 'luna'), member('other', 'Otra cuenta', 'other-account', 'luna'), member('unlinked', 'Sin cuenta', null, 'luna')] } });
  });
  await page.route('**/api/household', (route) => route.fulfill({ json: { id: homeId, members: [
    { id: 'other-account', name: 'Otra cuenta', avatar: { character: 'zuri' }, active: true, role: 'member' },
  ] } }));
  await page.goto('/gastos?visibility=shared');
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  const portrait = dialog.locator('.tx-member-preview image');
  await expect(portrait).toHaveAttribute('href', '/images/avatars/finpro-animal-01.png');
  await dialog.getByLabel('Miembro').selectOption('other');
  await expect(portrait).toHaveAttribute('href', '/images/avatars/finpro-misc-04.png');
  await dialog.getByLabel('Miembro').selectOption('unlinked');
  await expect(portrait).toHaveAttribute('href', '/images/avatars/finpro-samples.png');
  await dialog.getByLabel('Miembro').selectOption('own');
  await expect(portrait).toHaveAttribute('href', '/images/avatars/finpro-animal-01.png');
});

test('las cuotas disponibles dependen del medio de pago en ambos formularios', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/deudas');
  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  const manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  const manualCount = manual.getByLabel('Número de cuotas');
  await expect(manualCount.locator('option')).toHaveCount(48);
  await manualCount.selectOption('48');
  await manual.getByLabel('Medio de pago').selectOption('credit_card');
  await expect(manualCount.locator('option')).toHaveCount(36);
  await expect(manualCount).toHaveValue('36');
  await manual.getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  const movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  await expect(movement.getByLabel('Categoría familiar')).toBeVisible();
  await movement.getByLabel('Medio de pago').selectOption('credit_card');
  await expect(movement.getByLabel('Categoría familiar')).toHaveCount(0);
  const movementCount = movement.getByLabel('Número de cuotas');
  await expect(movementCount.locator('option')).toHaveCount(36);
  await movement.getByLabel('Medio de pago').selectOption('credit');
  await expect(movement.getByLabel('Categoría familiar')).toHaveCount(0);
  await expect(movementCount.locator('option')).toHaveCount(48);
  await movementCount.selectOption('48');
  await movement.getByLabel('Medio de pago').selectOption('credit_card');
  await expect(movementCount).toHaveValue('36');
  await movement.getByLabel('Medio de pago').selectOption('cash');
  await expect(movement.getByLabel('Categoría familiar')).toBeVisible();
});

test('formatea montos y guarda valores exactos en gastos e ingresos', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/gastos');
  for (const [kind, description] of [['Gasto', 'Gasto con separadores'], ['Ingreso', 'Ingreso con separadores']]) {
    await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Nuevo movimiento' });
    await dialog.getByLabel(kind, { exact: true }).check();
    const amount = dialog.getByLabel('Monto', { exact: true });
    await amount.pressSequentially('1234567');
    await expect(amount).toHaveValue('1.234.567');
    await amount.pressSequentially(',89');
    await expect(amount).toHaveValue('1.234.567,89');
    await dialog.getByLabel('Descripción').fill(description);
    const request = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/api/transactions'));
    await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
    expect((await request).postDataJSON().amount).toBe(1234567.89);
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: `Editar ${description}`, exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Editar movimiento' }).getByLabel('Monto', { exact: true })).toHaveValue('1.234.567,89');
    await page.getByRole('dialog', { name: 'Editar movimiento' }).getByRole('button', { name: 'Cerrar' }).click();
  }
});

test('asigna gastos hormiga según el límite personal configurado', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, sharedHouseholds: true, householdId: null } });
  });
  let limit = 15000;
  await page.route('**/api/personal-finance', (route) => route.fulfill({ json: { settings: { antLimit: limit } } }));
  await page.goto('/gastos');
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  let dialog = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  let category = dialog.getByLabel('Categoría personal');
  await dialog.getByLabel('Monto', { exact: true }).fill('14999');
  await expect(category).toHaveValue('Gastos Hormiga');
  await expect(dialog.getByText('Sugerida por el límite de gasto hormiga. Puedes cambiarla.')).toBeVisible();
  await dialog.getByLabel('Monto', { exact: true }).fill('15000');
  await expect(category).toHaveValue('');
  await dialog.getByLabel('Monto', { exact: true }).fill('15001');
  await expect(category).toHaveValue('');
  await dialog.getByLabel('Monto', { exact: true }).fill('14999');
  await dialog.getByLabel('Ingreso', { exact: true }).check();
  await expect(category).toHaveValue('Ingresos');
  await dialog.getByLabel('Gasto', { exact: true }).check();
  await dialog.getByLabel('Medio de pago').selectOption('credit');
  await expect(category).toHaveCount(0);
  await dialog.getByLabel('Medio de pago').selectOption('cash');
  await category.selectOption('Alimentación');
  await dialog.getByLabel('Monto', { exact: true }).fill('12000');
  await expect(category).toHaveValue('Alimentación');
  await dialog.getByLabel('Descripción').fill('Café de prueba');
  await page.route('**/api/transactions', (route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 201, json: { ok: true } }) : route.continue());
  const request = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/api/transactions'));
  await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
  expect((await request).postDataJSON().personalCategory).toBe('Alimentación');
  await expect(dialog).toBeHidden();

  limit = 0;
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  dialog = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  category = dialog.getByLabel('Categoría personal');
  await dialog.getByLabel('Monto', { exact: true }).fill('1000');
  await expect(category).toBeEnabled();
  await expect(category).toHaveValue('');
});

test('formatea y guarda el presupuesto personal y sus categorías', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, sharedHouseholds: true, householdId: null } });
  });
  let settings = { monthlyBudget: 0, antLimit: 15000, categoryBudgets: [] };
  await page.route('**/api/personal-finance', async (route) => {
    if (route.request().method() === 'PUT') settings = { ...settings, ...route.request().postDataJSON() };
    await route.fulfill({ json: { settings } });
  });
  await page.route('**/api/transactions/personal-categories', (route) => route.fulfill({ json: { categories: [] } }));
  await page.goto('/config');
  await page.getByRole('button', { name: 'Editar presupuesto personal' }).click();
  let dialog = page.getByRole('dialog', { name: 'Presupuesto personal' });
  await expect(dialog.getByLabel('Límite por gasto hormiga (COP)')).toHaveValue('15.000');
  await dialog.getByLabel('Presupuesto mensual (COP)').fill('1234567,89');
  await expect(dialog.getByLabel('Presupuesto mensual (COP)')).toHaveValue('1.234.567,89');
  await dialog.getByLabel('🍽️ Alimentación').fill('250000');
  await expect(dialog.getByLabel('🍽️ Alimentación')).toHaveValue('250.000');
  await dialog.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(dialog).toBeHidden();
  expect(settings.monthlyBudget).toBe(1234567.89);
  expect(settings.categoryBudgets).toContainEqual({ name: 'Alimentación', budget: 250000 });
  await page.getByRole('button', { name: 'Editar presupuesto personal' }).click();
  dialog = page.getByRole('dialog', { name: 'Presupuesto personal' });
  await expect(dialog.getByLabel('Presupuesto mensual (COP)')).toHaveValue('1.234.567,89');
});

test('registro, presupuesto y movimientos funcionan en React', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/config');
  await expect(page.locator('#view h1')).toHaveText('Configuración');
  await page.getByLabel('Presupuesto mensual total').fill('500000');
  await expect(page.getByLabel('Presupuesto mensual total')).toHaveValue('500.000');
  const budgetRequest = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/api/settings'));
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  expect((await budgetRequest).postDataJSON().monthlyBudget).toBe(500000);
  await expect(page.getByText('Cambios guardados.')).toBeVisible();

  await page.goto('/gastos');
  await page.getByRole('main').getByRole('button', { name: 'Nuevo movimiento' }).first().click();
  const movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  await movement.getByLabel('Monto').fill('35000');
  await movement.getByLabel('Descripción').fill('Mercado E2E');
  await movement.getByRole('combobox', { name: 'Categoría familiar', exact: true }).selectOption({ index: 1 });
  await movement.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(movement).toBeHidden();
  await expect(page.getByRole('button', { name: 'Eliminar Mercado E2E', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Editar Mercado E2E', exact: true }).click();
  const editing = page.getByRole('dialog', { name: 'Editar movimiento' });
  await editing.getByLabel('Descripción').fill('Mercado E2E editado');
  await editing.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Eliminar Mercado E2E editado', exact: true })).toBeVisible();

  for (const [route, title, options] of [
    ['/gastos', 'Exportar movimientos', [['CSV', /finpro-movimientos\.csv$/], ['PDF', /finpro-.*\.pdf$/], ['Excel', /finpro-.*\.xlsx$/]]],
    ['/reportes', 'Exportar período', [['PDF', /finpro-.*\.pdf$/], ['Excel', /finpro-.*\.xlsx$/]]],
  ]) {
    await page.goto(route);
    for (const [label, filename] of options) {
      await page.getByRole('button', { name: route === '/reportes' ? 'Exportar período' : 'Exportar', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: title });
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        dialog.getByRole('button', { name: 'Descargar ' + label }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(filename);
      expect(await download.failure()).toBeNull();
      await expect(dialog).toBeHidden();
    }
  }
});

test('un administrador puede cambiar el rol de una cuenta', async ({ page, browser }, testInfo) => {
  const email = await register(page, testInfo);
  const admin = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await admin.goto('/login');
    await admin.getByLabel('Correo electrónico').fill('admin.e2e@example.test');
    await admin.getByLabel('Contraseña', { exact: true }).fill(password);
    await admin.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(admin).toHaveURL(/\/dashboard$/);
    await admin.goto('/usuarios');
    const row = admin.getByRole('row').filter({ hasText: email });
    const updated = admin.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes('/api/admin/users/'));
    await row.getByRole('combobox').selectOption('admin');
    await admin.getByRole('dialog', { name: 'Cambiar rol' }).getByRole('button', { name: 'Cambiar rol' }).click();
    expect((await updated).ok()).toBe(true);
    await expect(row.getByRole('combobox')).toHaveValue('admin');
    await admin.reload();
    await expect(row.getByRole('combobox')).toHaveValue('admin');
  } finally {
    await admin.close();
  }
});

test('el catálogo de entidades configura RappiCard y BBVA antes del primer movimiento', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/deudas');
  await page.getByRole('button', { name: 'Configurar fechas' }).click();
  let dialog = page.getByRole('dialog', { name: 'Configurar fechas' });
  await dialog.getByLabel('Medio de pago').selectOption('credit_card');
  await expect(dialog.getByLabel('Entidad').getByRole('option', { name: 'RappiCard' })).toHaveCount(1);
  await expect(dialog.getByLabel('Entidad').getByRole('option', { name: 'Visa' })).toHaveCount(0);
  await dialog.getByLabel('Entidad').selectOption('RappiCard');
  await dialog.getByLabel('Día de corte').fill('20');
  await dialog.getByLabel('Día de pago mensual').fill('10');
  await dialog.getByRole('button', { name: 'Guardar fechas' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: 'Configurar fechas' }).click();
  dialog = page.getByRole('dialog', { name: 'Configurar fechas' });
  await dialog.getByLabel('Medio de pago').selectOption('credit');
  await expect(dialog.getByLabel('Entidad').getByRole('option', { name: 'BBVA Colombia' })).toHaveCount(1);
  await expect(dialog.getByLabel('Entidad').getByRole('option', { name: 'RappiCard' })).toHaveCount(0);
  await dialog.getByLabel('Entidad').selectOption('BBVA Colombia');
  await dialog.getByLabel('Día de pago mensual').fill('18');
  await dialog.getByRole('button', { name: 'Guardar fechas' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: 'Configurar fechas' }).click();
  dialog = page.getByRole('dialog', { name: 'Configurar fechas' });
  await dialog.getByLabel('Medio de pago').selectOption('credit_card');
  await dialog.getByLabel('Entidad').selectOption('RappiCard');
  await expect(dialog.getByLabel('Día de corte')).toHaveValue('20');
  await expect(dialog.getByLabel('Día de pago mensual')).toHaveValue('10');
});

test('las fechas configuradas se completan en deuda manual y nuevo movimiento', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-02T15:00:00Z'));
  await register(page, testInfo);
  await page.goto('/deudas');
  await page.getByRole('button', { name: 'Configurar fechas' }).click();
  let config = page.getByRole('dialog', { name: 'Configurar fechas' });
  await config.getByLabel('Medio de pago').selectOption('credit');
  await config.getByLabel('Entidad').selectOption('Addi');
  await config.getByLabel('Día de pago mensual').fill('15');
  await config.getByRole('button', { name: 'Guardar fechas' }).click();

  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  const manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await manual.getByLabel('Entidad', { exact: true }).fill('Addi');
  await expect(manual.getByLabel('Día de pago de esta deuda')).toHaveValue('15');
  await expect(manual.getByText(/Primer pago: 15 de dic de 2026/)).toBeVisible();
  await manual.getByLabel('Entidad', { exact: true }).fill('Banco Falabella');
  await expect(manual.getByLabel('Día de pago de esta deuda')).toHaveValue('');
  await manual.getByLabel('Entidad', { exact: true }).fill('Addi');
  await manual.getByLabel('Descripción').fill('Deuda Addi con fecha automática');
  await manual.getByLabel('Número de cuotas').selectOption('3');
  await manual.getByLabel('Monto original').fill('300000');
  await manual.getByRole('button', { name: 'Guardar deuda' }).click();
  await page.getByRole('button', { name: 'Abrir historial de Addi', exact: true }).click();
  const addiDebt = page.getByRole('article').filter({ hasText: 'Deuda Addi con fecha automática' });
  await expect(page.locator('.debt-kpis .kpi').filter({ hasText: 'Por pagar este mes' }).getByText(/100\.000/)).toBeVisible();
  await expect(addiDebt.getByText('Cuota 1 de 3')).toBeVisible();
  await expect(addiDebt.getByText(/Próximo pago 15 de dic de 2026/)).toBeVisible();
  await expect(addiDebt.getByRole('button', { name: 'Eliminar deuda' })).toBeVisible();
  await expect(addiDebt.getByText('Más acciones')).toHaveCount(0);
  await expect(addiDebt.getByRole('button', { name: 'Ver calendario' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Configurar fechas' }).first().click();
  config = page.getByRole('dialog', { name: 'Configurar fechas' });
  await config.getByLabel('Medio de pago').selectOption('credit_card');
  await config.getByLabel('Entidad').selectOption('Addi');
  await config.getByLabel('Día de corte').fill('15');
  await config.getByLabel('Día de pago mensual').fill('5');
  await config.getByRole('button', { name: 'Guardar fechas' }).click();

  await page.goto('/gastos');
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  const movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  await movement.getByLabel('Medio de pago').selectOption('credit_card');
  await movement.getByLabel('Entidad', { exact: true }).fill('Addi');
  await movement.getByLabel('Fecha', { exact: true }).fill('2026-12-20');
  await expect(movement.getByText(/primer pago es el 5 de feb de 2027/)).toBeVisible();
});

test('guarda fechas directamente desde deuda manual y nuevo movimiento', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/deudas');
  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  let manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await manual.getByLabel('Medio de pago').selectOption('credit_card');
  await manual.getByLabel('Entidad', { exact: true }).fill('Nequi');
  await expect(manual.getByLabel('Día de corte')).toBeVisible();
  await manual.getByLabel('Día de corte').fill('20');
  await manual.getByLabel('Día de pago').fill('10');
  await manual.getByLabel('Descripción').fill('Compra Nequi');
  await manual.getByLabel('Monto original').fill('120000');
  await manual.getByRole('button', { name: 'Guardar deuda' }).click();

  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await manual.getByLabel('Medio de pago').selectOption('credit_card');
  await manual.getByLabel('Entidad', { exact: true }).fill('Nequi');
  await expect(manual.getByText('Corte día 20 · Pago día 10')).toBeVisible();
  await manual.getByRole('button', { name: 'Cancelar' }).click();

  await page.goto('/gastos');
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  let movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  await movement.getByLabel('Medio de pago').selectOption('credit');
  await movement.getByLabel('Entidad', { exact: true }).fill('Addi');
  await movement.getByLabel('Día de pago (opcional)').fill('18');
  await movement.getByLabel('Monto', { exact: true }).fill('90000');
  await movement.getByLabel('Descripción').fill('Compra Addi');
  await movement.getByRole('button', { name: 'Guardar', exact: true }).click();

  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  await movement.getByLabel('Medio de pago').selectOption('credit');
  await movement.getByLabel('Entidad', { exact: true }).fill('Addi');
  await expect(movement.getByLabel('Día de pago (opcional)')).toHaveValue('18');
});

test('Deudas muestra un historial separado por entidad', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/deudas');
  for (const [entity, description] of [['Addi', 'Compra Addi por entidad'], ['Bancolombia', 'Compra Bancolombia por entidad']]) {
    await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
    const manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
    await manual.getByLabel('Entidad', { exact: true }).fill(entity);
    await manual.getByLabel('Descripción').fill(description);
    await manual.getByLabel('Monto original').fill('80000');
    await manual.getByRole('button', { name: 'Guardar deuda' }).click();
  }
  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  const cardDebt = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await cardDebt.getByLabel('Medio de pago').selectOption('credit_card');
  await cardDebt.getByLabel('Entidad', { exact: true }).fill('Addi');
  await cardDebt.getByLabel('Día de corte').fill('20');
  await cardDebt.getByLabel('Día de pago').fill('10');
  await cardDebt.getByLabel('Descripción').fill('Tarjeta Addi por entidad');
  await cardDebt.getByLabel('Monto original').fill('60000');
  await cardDebt.getByRole('button', { name: 'Guardar deuda' }).click();
  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  const secondCardDebt = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await secondCardDebt.getByLabel('Medio de pago').selectOption('credit_card');
  await secondCardDebt.getByLabel('Entidad', { exact: true }).fill('Addi');
  await secondCardDebt.getByLabel('Descripción').fill('Otra compra Addi por entidad');
  await secondCardDebt.getByLabel('Monto original').fill('40000');
  await secondCardDebt.getByRole('button', { name: 'Guardar deuda' }).click();
  const cardUpcomingRows = page.locator('.debt-upcoming-row').filter({ hasText: 'Tarjeta de crédito' });
  await expect(cardUpcomingRows).toHaveCount(1);
  await expect(cardUpcomingRows).toContainText('2 compras');
  await expect(page.getByRole('article').filter({ hasText: 'Compra Addi por entidad' })).toHaveCount(0);
  const addiEntityCard = page.getByRole('article').filter({ hasText: 'Addi' });
  const configureAddi = addiEntityCard.getByRole('button', { name: 'Configurar fechas de Addi' });
  await configureAddi.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Configurar fechas' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Configurar fechas' }).getByRole('button', { name: 'Cerrar' }).click();
  await expect(page.getByRole('heading', { name: 'Deudas' })).toBeVisible();
  const openAddiHistory = page.getByRole('button', { name: 'Abrir historial de Addi', exact: true });
  await openAddiHistory.focus();
  await page.keyboard.press('Enter');
  const creditHistory = page.locator('section[aria-label="Crédito de Addi"]');
  const cardHistory = page.locator('section[aria-label="Tarjeta de crédito de Addi"]');
  await expect(creditHistory).toContainText('Por pagar este mes');
  await expect(creditHistory.getByRole('article').filter({ hasText: 'Compra Addi por entidad' })).toBeVisible();
  await expect(cardHistory).toContainText('Saldo total pendiente');
  await expect(cardHistory.getByRole('article').filter({ hasText: 'Tarjeta Addi por entidad' })).toBeVisible();
  await expect(page.getByRole('article').filter({ hasText: 'Compra Bancolombia por entidad' })).toHaveCount(0);
  await page.getByRole('button', { name: '← Volver a Deudas' }).click();
  await page.getByRole('button', { name: 'Abrir historial de Bancolombia', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Compra Bancolombia por entidad' })).toBeVisible();
  await expect(page.getByRole('article').filter({ hasText: 'Compra Addi por entidad' })).toHaveCount(0);
});

test('una compra a crédito se puede abonar, saldar y revertir desde Deudas', async ({ page }, testInfo) => {
  test.setTimeout(25_000);
  await register(page, testInfo);
  await page.goto('/gastos');
  await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).first().click();
  const movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  const method = movement.getByLabel('Medio de pago');
  await expect(method).toHaveValue('cash');
  await expect(movement.getByLabel('Entidad')).toHaveCount(0);
  await method.selectOption('credit_card');
  await movement.getByLabel('Entidad').fill('Mi tarjeta');
  await movement.getByRole('radio', { name: 'Ingreso' }).check();
  await expect(method).toHaveValue('cash');
  await expect(method.locator('option')).toHaveCount(2);
  await movement.getByRole('radio', { name: 'Gasto' }).check();
  await method.selectOption('credit_card');
  await expect(movement.getByLabel('Entidad')).toHaveValue('');
  await movement.getByLabel('Entidad').fill('Mi tarjeta');
  await movement.getByLabel('Monto', { exact: true }).fill('100,05');
  await movement.getByLabel('Descripción').fill('Compra E2E a crédito');
  await movement.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(movement).toBeHidden();
  await expect(page.getByText('Compra E2E a crédito')).toHaveCount(0);
  await page.goto('/dashboard');
  await expect(page.getByText('Compra E2E a crédito')).toHaveCount(0);

  await page.getByRole('link', { name: 'Deudas', exact: true }).click();
  await page.getByRole('button', { name: 'Abrir historial de Mi tarjeta', exact: true }).click();
  const debt = page.getByRole('article').filter({ hasText: 'Compra E2E a crédito' });
  await expect(debt.getByText('Pendiente', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Registrar abono a tarjeta' }).click();
  const partial = page.getByRole('dialog', { name: 'Abonar a tarjeta · Mi tarjeta' });
  await partial.getByLabel('Monto del abono').fill('30');
  await partial.getByLabel('Nota (opcional)').fill('Primer abono E2E');
  await partial.getByRole('button', { name: 'Registrar abono' }).click();
  await expect(debt.getByText('Parcial', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pagar total de tarjeta' }).click();
  await page.getByRole('dialog', { name: 'Pagar total · Mi tarjeta' }).getByRole('button', { name: 'Pagar total de tarjeta' }).click();
  await expect(debt.getByText('Pagada', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  const manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await manual.getByLabel('Descripción').fill('Deuda anterior E2E');
  await manual.getByLabel('Entidad', { exact: true }).fill('Mi cooperativa');
  await manual.getByLabel('Monto original').fill('250');
  await manual.getByRole('button', { name: 'Guardar deuda' }).click();
  await expect(debt).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Deuda anterior E2E' })).toHaveCount(0);
  await debt.getByRole('button', { name: 'Eliminar deuda' }).click();
  const remove = page.getByRole('dialog', { name: 'Eliminar deuda' });
  await expect(remove.getByText(/movimiento original asociado/)).toBeVisible();
  await remove.getByRole('button', { name: 'Eliminar deuda' }).click();
  await expect(debt).toHaveCount(0);
});

test('Resumen muestra todas las categorías y los gráficos de Felipe', async ({ page }, testInfo) => {
  test.setTimeout(20_000);
  await register(page, testInfo);
  const categories = page.getByRole('region', { name: 'Presupuesto por categoría' });
  await expect(categories.getByText('Gastos Hormiga', { exact: false })).toBeVisible();
  await expect(categories.getByText('Ingresos', { exact: false })).toBeVisible();
  const daily = page.getByRole('img', { name: 'Gasto diario de los últimos 14 días' });
  const monthly = page.getByRole('img', { name: 'Ingresos y gastos personales por mes' });
  for (const chart of [daily, monthly]) {
    await expect(chart).toBeVisible();
    await expect.poll(() => chart.evaluate((canvas) => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return data.some((value, index) => index % 4 === 3 && value > 0);
    })).toBe(true);
  }
  await categories.getByRole('link', { name: 'Ver detalle' }).click();
  await expect(page.getByRole('heading', { name: 'Resumen comparativo' })).toBeVisible();
  await page.getByLabel('Meses a mostrar').selectOption('12');
  await expect(page.getByRole('img', { name: 'Gastos e ingresos por mes' })).toBeVisible();
  await page.goto('/app#/perfil');
  await expect(page).toHaveURL(/\/perfil$/);
  await page.getByRole('button', { name: /Personalizar avatar/ }).click();
  const avatar = page.getByRole('dialog', { name: 'Personalizar avatar' });
  await avatar.getByRole('button', { name: 'Elegir a Diego' }).click();
  await avatar.getByRole('button', { name: /Accesorios/ }).click();
  await avatar.getByRole('button', { name: 'Gorro tejido', exact: true }).click();
  await avatar.getByRole('button', { name: 'Guardar avatar' }).click();
  await expect(avatar).toBeHidden();
  await page.reload();
  await expect(page.locator('.profile-avatar-row [data-accessory="beanie"]')).toBeVisible();
  await page.goto('/config');
  await page.getByRole('button', { name: 'Nueva categoría' }).click();
  const category = page.getByRole('dialog', { name: 'Nueva categoría' });
  await category.getByLabel('Nombre', { exact: true }).fill('Mascotas');
  await category.getByRole('button', { name: 'Crear categoría' }).click();
  await expect(category).toBeHidden();
  await page.goto('/dashboard');
  await expect(page.getByRole('region', { name: 'Presupuesto por categoría' }).getByText('Mascotas', { exact: false })).toBeVisible();
});

test('las secciones conservan la navegación y caben en cada pantalla', async ({ page }, testInfo) => {
  test.setTimeout(30_000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await register(page, testInfo);
  const routes = [
    ['/dashboard', 'Resumen'], ['/gastos', 'Movimientos'], ['/deudas', 'Deudas'], ['/familia', 'Familia'],
    ['/reportes', 'Reportes'], ['/config', 'Configuración'], ['/perfil', 'Mi perfil'],
  ];
  const sizes = testInfo.project.name.startsWith('desktop') ? [[1440, 900], [1024, 768], [768, 1024]] : [[667, 375], [390, 844], [320, 640]];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    for (const [path, title] of [['/login', 'Bienvenido de nuevo'], ['/register', 'Crea tu cuenta'],
      ['/forgot', 'Recupera tu contraseña'], ['/reset?token=ejemplo', 'Crea una nueva contraseña']]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(width);
    }
    for (const [path, title] of routes) {
      await page.goto(path);
      await expect(page.locator('#view h1')).toHaveText(title);
      const nav = page.getByRole('navigation', { name: width > 720 ? 'Navegación principal' : 'Navegación móvil' });
      await expect(nav.getByRole('link')).toHaveCount(5);
      if (width > 720) await expect(page.locator('.sidebar .user-chip')).toBeVisible();
      if (routes.slice(0, 5).some(([route]) => route === path)) {
        await expect(nav.getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page');
      }
      const period = page.getByRole('group', { name: 'Período' });
      if (['/dashboard', '/gastos', '/reportes'].includes(path)) await expect(period).toBeVisible();
      else await expect(period).toBeHidden();
      expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await page.goto('/dashboard');
  const period = page.getByRole('group', { name: 'Período' });
  const initialPeriod = await period.locator('output').textContent();
  await period.getByRole('button', { name: 'Período siguiente' }).click();
  await expect(period.locator('output')).not.toHaveText(initialPeriod);
  await period.getByRole('button', { name: 'Período anterior' }).click();
  await expect(period.locator('output')).toHaveText(initialPeriod);
  const controls = testInfo.project.name.startsWith('desktop') ? page.getByRole('banner')
    : page.getByRole('navigation', { name: 'Navegación móvil' });
  await controls.getByRole('button', { name: 'Nuevo movimiento' }).click();
  await page.getByRole('dialog', { name: 'Nuevo movimiento' }).getByRole('button', { name: 'Cancelar' }).click();
  const account = page.getByRole('button', { name: 'Menú de usuario' });
  await account.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Configuración' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(account).toBeFocused();
  await account.click();
  await menu.getByRole('menuitem', { name: 'Mi perfil' }).click();
  await expect(page).toHaveURL(/\/perfil$/);
  await expect(menu).toBeHidden();
  await account.click();
  const theme = await page.locator('html').getAttribute('data-theme');
  await menu.getByRole('menuitem', { name: /Tema (claro|oscuro)/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'light' ? 'dark' : 'light');
  await expect(menu).toBeHidden();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'light' ? 'dark' : 'light');
  expect(pageErrors).toEqual([]); 
});

test('la pantalla protegida permite reintentar un fallo temporal de sesión', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.route('**/api/bootstrap', async (route) => {
    await route.fulfill({ status: 503, json: { error: { code: 'SESSION_PROVIDER_UNAVAILABLE', message: 'Servicio de sesión temporalmente no disponible.' } } });
  }, { times: 1 });
  await page.goto('/dashboard');
  await expect(page.getByRole('alert')).toHaveText('Servicio de sesión temporalmente no disponible.');
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.locator('#view h1')).toHaveText('Resumen');
});

test('muestra montos largos y deja corregir un abono desde un móvil angosto', async ({ page }, testInfo) => {
  test.setTimeout(30_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await register(page, testInfo);
  const date = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
  const entity = 'Cooperativa' + 'SuperLarga'.repeat(6);
  const headers = { 'X-Requested-With': 'FINPRO' };
  const boot = await (await page.request.get('/api/bootstrap')).json();
  const budget = await page.request.put('/api/settings', {
    headers, data: { ...boot.settings, monthlyBudget: 999999999999 },
  });
  expect(budget.ok()).toBe(true);
  const debt = await page.request.post('/api/debts', {
    headers, data: { description: 'Tarjeta de ensayo', entityName: entity, amount: 990000000000,
      occurredOn: date, paymentMethod: 'credit_card', firstInstallmentDueOn: date, installmentCount: 2 },
  });
  expect(debt.ok()).toBe(true);
  await page.goto('/dashboard');
  const amount = page.locator('.hero .figure');
  await expect(amount).toContainText('999.999.999.999');
  expect(await amount.evaluate((node) => {
    const text = node.ownerDocument.createRange();
    text.selectNodeContents(node);
    return text.getBoundingClientRect().right <= node.closest('.hero').getBoundingClientRect().right;
  })).toBe(true);
  await page.goto('/deudas');
  await page.getByRole('button', { name: 'Abrir historial de ' + entity, exact: true }).click();
  await expect(page.getByRole('heading', { name: entity, level: 1 })).toBeVisible();
  expect(await page.locator('html').evaluate((node) => node.scrollWidth)).toBe(320);
  await page.getByRole('button', { name: 'Registrar abono a tarjeta' }).click();
  const payment = page.getByRole('dialog');
  const input = payment.getByLabel('Monto del abono');
  await input.fill('999000000000');
  await page.setViewportSize({ width: 320, height: 280 });
  await payment.getByRole('button', { name: 'Registrar abono', exact: true }).click();
  const error = payment.getByRole('alert');
  await expect(error).toContainText('no puede superar el saldo pendiente');
  await expect.poll(() => error.evaluate((node) => {
    const { top, bottom } = node.getBoundingClientRect();
    return top >= 0 && bottom <= node.ownerDocument.defaultView.visualViewport.height;
  })).toBe(true);
  await payment.getByRole('button', { name: 'Cancelar' }).click();
  await expect(payment).toBeHidden();
});

async function runDefenseDemo(page, testInfo, width, height) {
  test.setTimeout(45_000);
  await page.setViewportSize({ width, height });
  const email = await register(page, testInfo);
  await page.getByRole('button', { name: 'Menú de usuario' }).click();
  await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
  await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'Resumen', level: 1 })).toBeVisible();
  const first = await page.evaluate(() => {
    const date = new Date();
    date.setDate(1);
    return date.toLocaleDateString('en-CA');
  });
  const cardDue = first.slice(0, 8) + '25';
  const dueLabel = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(cardDue + 'T00:00:00Z'));
  const openMovement = async (description, amount, type = 'gasto') => {
    await page.getByRole('button', { name: 'Nuevo movimiento', exact: true }).filter({ visible: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Nuevo movimiento' });
    if (type === 'ingreso') await dialog.getByRole('radio', { name: 'Ingreso', exact: true }).check();
    await dialog.getByLabel('Fecha', { exact: true }).fill(first);
    await dialog.getByLabel('Descripción').fill(description);
    await dialog.getByLabel('Monto', { exact: true }).fill(amount);
    return dialog;
  };
  const saveMovement = async (dialog) => {
    await dialog.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(dialog).toBeHidden();
  };

  await page.goto('/config');
  await page.getByLabel('Presupuesto mensual total').fill('600000');
  await page.getByLabel('Presupuesto de Alimentación', { exact: true }).fill('200000');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados.', { exact: true })).toBeVisible();
  await page.goto('/dashboard');
  await saveMovement(await openMovement('Ingreso para sustentación', '1200000', 'ingreso'));
  const expense = await openMovement('Mercado para sustentación', '120000');
  await expense.getByLabel('Categoría familiar').selectOption({ label: '🍽️ Alimentación' });
  await saveMovement(expense);
  const summary = page.getByRole('region', { name: 'Estado del presupuesto' });
  await expect(summary).toContainText('1.200.000');
  await expect(summary).toContainText('120.000');
  await expect(summary).toContainText('480.000');
  await expect(summary).toContainText('20% usado');
  const category = page.getByRole('region', { name: 'Presupuesto por categoría' });
  await expect(category.getByRole('progressbar', { name: 'Alimentación' })).toHaveAttribute('aria-valuenow', '60');

  await page.goto('/deudas');
  for (const method of ['credit', 'credit_card']) {
    await page.getByRole('button', { name: 'Configurar fechas', exact: true }).click();
    const schedule = page.getByRole('dialog', { name: 'Configurar fechas' });
    await schedule.getByLabel('Medio de pago').selectOption(method);
    await schedule.getByLabel('Entidad').selectOption('BBVA Colombia');
    if (method === 'credit_card') await schedule.getByLabel('Día de corte').fill('15');
    await schedule.getByLabel('Día de pago mensual').fill(method === 'credit_card' ? '25' : '18');
    await schedule.getByRole('button', { name: 'Guardar fechas' }).click();
    await expect(schedule).toBeHidden();
  }
  const purchase = await openMovement('Compra de sustentación en cuotas', '240000');
  await purchase.getByLabel('Medio de pago').selectOption('credit_card');
  await purchase.getByLabel('Entidad', { exact: true }).fill('BBVA Colombia');
  await purchase.getByLabel('Número de cuotas').selectOption('3');
  await expect(purchase.getByText('y su primer pago es el ' + dueLabel, { exact: false })).toBeVisible();
  await saveMovement(purchase);
  await page.getByRole('button', { name: 'Nueva deuda manual' }).click();
  const manual = page.getByRole('dialog', { name: 'Nueva deuda manual' });
  await manual.getByLabel('Entidad', { exact: true }).fill('BBVA Colombia');
  await manual.getByLabel('Descripción').fill('Crédito anterior de sustentación');
  await manual.getByLabel('Monto original').fill('60000');
  await manual.getByLabel('Fecha de la deuda', { exact: true }).fill(first);
  await manual.getByRole('button', { name: 'Guardar deuda' }).click();
  await page.getByRole('button', { name: 'Abrir historial de BBVA Colombia', exact: true }).click();
  const credit = page.getByRole('region', { name: 'Crédito de BBVA Colombia', exact: true });
  const card = page.getByRole('region', { name: 'Tarjeta de crédito de BBVA Colombia', exact: true });
  await expect(credit).toContainText('Crédito anterior de sustentación');
  await expect(card).toContainText('Compra de sustentación en cuotas');
  await expect(card).toContainText('Cuota 1 de 3');
  const monthAmount = (region) => region.locator('.kpi').filter({ hasText: 'Por pagar este mes' }).locator('dd');
  await expect(monthAmount(credit)).toContainText('60.000');
  await expect(monthAmount(card)).toContainText('80.000');
  await page.getByLabel('Medio de pago', { exact: true }).selectOption('credit_card');
  await expect(credit).toBeHidden();
  await card.getByRole('button', { name: 'Registrar abono a tarjeta' }).click();
  const payment = page.getByRole('dialog', { name: 'Abonar a tarjeta · BBVA Colombia' });
  await payment.getByLabel('Monto del abono').fill('20000');
  await payment.getByRole('button', { name: 'Registrar abono', exact: true }).click();
  await expect(payment).toBeHidden();
  await expect(monthAmount(card)).toContainText('60.000');
  await page.getByLabel('Medio de pago', { exact: true }).selectOption('');
  await expect(monthAmount(credit)).toContainText('60.000');

  await page.goto('/reportes');
  await expect(page.getByRole('heading', { name: 'Resumen comparativo' })).toBeVisible();
  await page.getByRole('button', { name: 'Exportar período', exact: true }).click();
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog', { name: 'Exportar período' }).getByRole('button', { name: 'Descargar PDF' }).click(),
  ]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  expect(await pdf.failure()).toBeNull();
  expect(await page.locator('html').evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(width);
}

test('recorrido de sustentación en escritorio y móvil vertical', async ({ page }, testInfo) => {
  const [width, height] = testInfo.project.name.startsWith('desktop') ? [1440, 900] : [390, 844];
  await runDefenseDemo(page, testInfo, width, height);
});

test('recorrido de sustentación en móvil horizontal', async ({ page }, testInfo) => {
  await runDefenseDemo(page, testInfo, 667, 375);
});
