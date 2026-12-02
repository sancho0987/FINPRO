const { test, expect } = require('@playwright/test');

const password = 'Clave1234';

async function register(page, testInfo) {
  const email = `e2e-${testInfo.project.name}-${Date.now()}@example.test`;
  await page.goto('/register');
  await page.getByLabel('Nombre', { exact: true }).fill('Usuario E2E');
  await page.getByLabel('Correo electrónico', { exact: true }).fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByLabel('Confirmar contraseña').fill(password);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('#view h1')).toHaveText('Resumen');
  return email;
}

test('registro, presupuesto y movimientos funcionan en React', async ({ page }, testInfo) => {
  await register(page, testInfo);
  await page.goto('/config');
  await expect(page.locator('#view h1')).toHaveText('Configuración');
  await page.getByLabel('Presupuesto mensual total').fill('500000');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados.')).toBeVisible();

  await page.goto('/gastos');
  await page.getByRole('main').getByRole('button', { name: 'Nuevo movimiento' }).first().click();
  const movement = page.getByRole('dialog', { name: 'Nuevo movimiento' });
  await movement.getByLabel('Monto').fill('25000');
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
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await register(page, testInfo);
  const routes = [
    ['/dashboard', 'Resumen'], ['/gastos', 'Movimientos'], ['/familia', 'Familia'],
    ['/reportes', 'Reportes'], ['/config', 'Configuración'], ['/perfil', 'Mi perfil'],
  ];
  const widths = testInfo.project.name.startsWith('desktop') ? [1440, 1280, 820] : [390, 320];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 720 });
    for (const [path, title] of routes) {
      await page.goto(path);
      await expect(page.locator('#view h1')).toHaveText(title);
      const nav = page.getByRole('navigation', { name: width > 720 ? 'Navegación principal' : 'Navegación móvil' });
      await expect(nav.getByRole('link')).toHaveCount(4);
      if (width > 720) await expect(page.locator('.sidebar .user-chip')).toBeVisible();
      if (routes.slice(0, 4).some(([route]) => route === path)) {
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
