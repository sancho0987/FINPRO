const { test, expect } = require('@playwright/test');

const password = 'Clave1234';

async function register(page, testInfo) {
  const email = `e2e-${testInfo.project.name}-${Date.now()}@example.test`;
  await page.goto('/register.html');
  await page.locator('#name').fill('Usuario E2E');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#confirm').fill(password);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page).toHaveURL(/\/app/);
  await expect(page.locator('#view h1')).toHaveText('Resumen');
  return email;
}

async function logout(page) {
  await page.locator('[data-action="user-menu"]:visible').first().click();
  await page.locator('[data-action="logout"]').click();
  await expect(page).toHaveURL(/\/login\.html/);
}

async function login(page, email, loginPassword = password) {
  await page.goto('/login.html');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(loginPassword);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page).toHaveURL(/\/app/);
}

test('registro, presupuesto y movimientos funcionan de punta a punta', async ({ page }, testInfo) => {
  await register(page, testInfo);

  await page.goto('/app#/config');
  await expect(page.locator('#view h1')).toHaveText('Configuración');
  await page.locator('#c-presupuesto').fill('500000');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados')).toBeVisible();

  await page.goto('/app#/gastos');
  await expect(page.locator('#view h1')).toHaveText('Movimientos');
  await page.locator('[data-add]').last().click();
  await page.locator('#tx-amount').click();
  await page.locator('#tx-amount').pressSequentially('25000');
  await page.locator('#tx-desc').click();
  await page.locator('#tx-desc').pressSequentially('Mercado E2E');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Movimiento guardado')).toBeVisible();
  await expect(page.getByText('Mercado E2E')).toBeVisible();

  await page.locator('[data-edit]').first().click();
  await page.locator('#tx-desc').fill('Mercado E2E editado');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Movimiento actualizado')).toBeVisible();
  await expect(page.getByText('Mercado E2E editado')).toBeVisible();

  for (const [label, filename] of [
    ['CSV', /finpro-movimientos\.csv$/],
    ['PDF', /finpro-.*\.pdf$/],
    ['Excel', /finpro-.*\.xlsx$/],
  ]) {
    await page.getByRole('button', { name: 'Exportar', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Exportar movimientos' });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Descargar ' + label }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(filename);
    expect(await download.failure()).toBeNull();
    await expect(dialog).toBeHidden();
  }
});

test('un administrador puede cambiar el rol de una cuenta', async ({ page }, testInfo) => {
  const email = await register(page, testInfo);
  await logout(page);
  await login(page, 'admin.e2e@example.test');
  await page.goto('/app#/usuarios');
  await expect(page.locator('#view h1')).toHaveText('Usuarios');
  const selector = page.locator('[data-role]').last();
  await selector.selectOption('admin');
  await page.getByRole('button', { name: 'Cambiar rol' }).click();
  await expect(page.getByText('Rol actualizado')).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
});

test('las secciones conservan la navegación y caben en cada pantalla', async ({ page }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await register(page, testInfo);

  const routes = [
    ['dashboard', 'Resumen'],
    ['gastos', 'Movimientos'],
    ['familia', 'Familia'],
    ['reportes', 'Reportes'],
    ['config', 'Configuración'],
    ['perfil', 'Mi perfil'],
  ];
  const widths = testInfo.project.name.startsWith('desktop') ? [1440, 1280, 820] : [390, 320];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 720 });
    for (const [path, title] of routes) {
      await page.goto('/app#/' + path);
      await expect(page.locator('#view h1')).toHaveText(title);
      await expect(page.locator('#view')).not.toHaveAttribute('aria-busy', 'true');
      expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(width);
      if (width > 720) {
        await expect(page.locator('#nav > a')).toHaveCount(4);
        await expect(page.locator('.user-chip')).toBeVisible();
      } else {
        await expect(page.locator('#tabbar')).toBeVisible();
      }
      if (routes.slice(0, 4).some(([route]) => route === path)) {
        const nav = width > 720 ? '#nav' : '#tabbar';
        await expect(page.locator(nav).getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page');
      }
    }
  }
  expect(pageErrors).toEqual([]);
});
