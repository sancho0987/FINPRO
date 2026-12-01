const { test, expect } = require('@playwright/test');

const password = 'Clave1234';
const today = new Date().toISOString().slice(0, 10);

async function register(page, testInfo) {
  const email = `e2e-${testInfo.project.name}-${Date.now()}@example.test`;
  await page.goto('/register');
  await page.getByLabel('Nombre').fill('Usuario E2E');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByLabel('Confirmar contraseña').fill(password);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.locator('#view h1')).toHaveText('Resumen');
  return email;
}

async function logout(page) {
  await page.context().clearCookies();
  await page.goto('/login');
}

async function login(page, email, loginPassword = password) {
  await page.goto('/login');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(loginPassword);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

test('registro, presupuesto y movimientos funcionan de punta a punta', async ({ page }, testInfo) => {
  await register(page, testInfo);

  await page.goto('/config');
  await expect(page.locator('#view h1')).toHaveText('Configuración');
  await page.getByLabel('Presupuesto mensual total').fill('500000');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados')).toBeVisible();

  await page.goto('/gastos');
  await expect(page.locator('#view h1')).toHaveText('Movimientos');
  await page
    .getByRole('button', { name: /Nuevo movimiento/ })
    .last()
    .click();
  const modal = page.getByRole('dialog', { name: 'Movimiento' });
  await modal.locator('input[name="amount"]').fill('25000');
  await modal.locator('input[name="description"]').fill('Mercado E2E');
  await modal.locator('input[name="date"]').fill(today);
  await modal.locator('select[name="categoryId"]').selectOption({ index: 1 });
  await modal.getByRole('button', { name: 'Guardar movimiento' }).click();
  await expect(modal).toBeHidden();
  await expect(page.getByText('Mercado E2E')).toBeVisible();

  await page.getByText('Mercado E2E').click();
  await modal.locator('input[name="description"]').fill('Mercado E2E editado');
  await modal.getByRole('button', { name: 'Guardar movimiento' }).click();
  await expect(modal).toBeHidden();
  await expect(page.getByText('Mercado E2E editado')).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Exportar CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/finpro-movimientos\.csv/);
});

test('un administrador puede cambiar el rol de una cuenta', async ({ page }, testInfo) => {
  const email = await register(page, testInfo);
  await logout(page);
  await login(page, 'admin.e2e@example.test');
  await page.goto('/usuarios');
  await expect(page.locator('#view h1')).toHaveText('Usuarios');
  const selector = page.locator('tr', { hasText: email }).locator('select');
  await selector.selectOption('admin');
  await expect(selector).toHaveValue('admin');
});
