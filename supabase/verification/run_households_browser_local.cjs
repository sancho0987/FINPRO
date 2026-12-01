'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const http = require('node:http');
const { createRequire } = require('node:module');
const path = require('node:path');
let fixturePassword;

function localService(url) {
  const endpoint = new URL(url);
  assert.equal(endpoint.protocol, 'http:');
  assert.equal(endpoint.hostname, '127.0.0.1');
  assert.equal(endpoint.pathname, '/');
  assert.ok(endpoint.port && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
  return endpoint;
}

async function run() {
  const [authUrl, restUrl, playwrightPrefix, browserPath] = process.argv.slice(2);
  const auth = localService(authUrl);
  const rest = localService(restUrl);
  const readiness = await fetch(new URL('/rpc/finpro_fixture_version', rest), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(await readiness.json(), 'disposable-postgresql-17.12');
  assert.equal((await fetch(new URL('/health', auth))).ok, true);

  const gateway = http.createServer((req, res) => {
    const prefix = req.url.startsWith('/auth/v1/') ? '/auth/v1' : '/rest/v1';
    const service = prefix === '/auth/v1' ? auth : req.url.startsWith('/rest/v1/') ? rest : null;
    if (!service) return res.writeHead(404).end();
    const proxy = http.request({
      hostname: service.hostname, port: service.port, method: req.method,
      path: req.url.slice(prefix.length), headers: { ...req.headers, host: service.host },
    }, (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on('error', () => res.writeHead(502).end());
    req.pipe(proxy);
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');

  let server;
  let browser;
  try {
    const load = createRequire(path.resolve(playwrightPrefix, 'package.json'));
    const { chromium } = load('playwright-core');
    const gatewayUrl = `http://127.0.0.1:${gateway.address().port}`;
    Object.assign(process.env, {
      NODE_ENV: 'development', SUPABASE_URL: gatewayUrl,
      SUPABASE_ANON_KEY: 'sb_publishable_finpro_local_fixture', COOKIE_SECURE: 'false',
      ALLOW_REGISTRATION: 'true', APP_URL: 'http://127.0.0.1',
    });
    const config = require('../../server/config');
    const { createApp } = require('../../server/app');
    assert.equal(config.supabaseUrl, gatewayUrl);
    assert.ok(config.useSupabase);
    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    config.appUrl = origin;
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
    const accountA = await browser.newContext();
    const accountB = await browser.newContext();
    const a = await accountA.newPage();
    const b = await accountB.newPage();
    const suffix = randomBytes(6).toString('hex');
    const password = `Finpro9!${randomBytes(16).toString('hex')}`;
    fixturePassword = password;
    const request = async (page, method, route, status, data) => {
      const response = await page.request.fetch(origin + route, {
        method, data, headers: { 'X-Requested-With': 'FINPRO' },
      });
      assert.equal(response.status(), status, `${method} ${route}`);
      return status < 300 ? response.json() : null;
    };
    const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    const open = async (page, route, title) => {
      await page.goto(`${origin}/app#/${route}`);
      await heading(page, title);
    };
    const register = async (page, name, alias) => {
      const email = `${alias}-${suffix}@example.test`;
      await page.goto(origin + '/register.html');
      await page.locator('#name').fill(name);
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(password);
      await page.locator('#confirm').fill(password);
      const response = page.waitForResponse((r) => r.url().endsWith('/api/auth/register'));
      await page.locator('#form button[type=submit]').click();
      assert.equal((await response).status(), 201, 'Local GoTrue must register and confirm the fixture');
      await heading(page, 'Familia');
      const bootstrap = await request(page, 'GET', '/api/bootstrap', 200);
      assert.equal(bootstrap.householdId, null);
      await request(page, 'GET', '/api/reports/summary?year=2026&month=10', 409);
      await request(page, 'POST', '/api/auth/logout', 200, {});
      await page.goto(origin + '/login.html');
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(password);
      const login = page.waitForResponse((r) => r.url().endsWith('/api/auth/login'));
      await page.locator('#form button[type=submit]').click();
      assert.equal((await login).status(), 200);
      await heading(page, 'Familia');
      return bootstrap.user.id;
    };
    const create = async (page, name) => {
      await page.getByLabel('Nombre del hogar').fill(name);
      await page.getByRole('button', { name: 'Crear hogar', exact: true }).click();
      await page.getByRole('heading', { name, exact: true }).waitFor();
      return (await request(page, 'GET', '/api/household', 200)).id;
    };
    const invite = async () => {
      await a.locator('[data-home-action=code]').click();
      const field = a.getByRole('textbox', { name: 'Código generado' });
      await field.waitFor();
      const code = await field.inputValue();
      assert.match(code, /^[A-F0-9]{32}$/);
      return code;
    };
    const join = async (code) => {
      await b.getByLabel('Código de invitación').fill(code);
      await b.getByRole('button', { name: 'Solicitar acceso', exact: true }).click();
      await b.getByText('Solicitud enviada. Un administrador debe revisarla.').waitFor();
      await a.reload();
    };
    const movement = async (name, visibility) => {
      await b.locator('#top-add').click();
      await b.locator('#tx-visibility').selectOption(visibility);
      await b.locator('#tx-amount').fill('41');
      await b.locator('#tx-desc').fill(name);
      const response = b.waitForResponse((r) => r.url().endsWith('/api/transactions') && r.request().method() === 'POST');
      await b.locator('#tx-form button[type=submit]').click();
      const saved = await response;
      assert.equal(saved.status(), 201, 'Create movement');
      await b.locator('#tx-form').waitFor({ state: 'hidden' });
      return (await saved.json()).transaction;
    };

    await request(a, 'GET', '/api/household', 401);
    const owner = await register(a, 'Titular de ensayo', 'owner');
    const member = await register(b, 'Integrante de ensayo', 'member');
    assert.notEqual(owner, member);
    const home = await create(a, 'Hogar compartido de ensayo');
    const previous = await create(b, 'Hogar individual de ensayo');
    assert.notEqual(home, previous);
    console.log('PASS two independent GoTrue accounts, protected routes, no-home and creation');

    await join(await invite());
    await a.locator('[data-home-action=reject]').click();
    await a.getByText('No hay solicitudes pendientes.').waitFor();
    await b.reload();
    await b.getByText('La solicitud anterior fue rechazada.').waitFor();
    await join(await invite());
    await a.locator('[data-home-action=accept]').click();
    await a.getByText('No hay solicitudes pendientes.').waitFor();
    await b.reload();
    await b.getByRole('heading', { name: 'Hogar compartido de ensayo' }).waitFor();
    const overview = await request(b, 'GET', '/api/household', 200);
    assert.equal(overview.id, home);
    assert.equal(overview.role, 'member');
    assert.equal(overview.archived, true);
    await request(b, 'POST', '/api/household', 409, { name: 'Hogar duplicado' });
    await request(b, 'POST', '/api/household/code', 403, { householdId: home });
    await request(a, 'DELETE', '/api/household/membership', 409, { householdId: home });
    console.log('PASS invitations, rejection, approval, unique membership and role checks');

    await open(b, 'gastos', 'Movimientos');
    const shared = await movement('Gasto compartido de ensayo', 'shared');
    const personal = await movement('Gasto personal de ensayo', 'personal');
    const disposable = await movement('Movimiento temporal de ensayo', 'shared');
    assert.equal(shared.authorId, member);
    assert.equal((await request(a, 'GET', '/api/transactions', 200)).items.some((row) => row.id === shared.id), true);
    await request(a, 'GET', `/api/transactions/${personal.id}`, 404);
    assert.equal((await request(a, 'GET', '/api/transactions?visibility=personal', 200)).total, 0);
    await b.getByRole('button', { name: 'Eliminar Movimiento temporal de ensayo' }).click();
    const deletion = b.waitForResponse((r) => r.url().endsWith(`/api/transactions/${disposable.id}`) && r.request().method() === 'DELETE');
    await b.locator('#cf-ok').click();
    assert.equal((await deletion).status(), 200);
    await b.getByRole('button', { name: 'Personales' }).click();
    await b.getByRole('button', { name: 'Editar Gasto personal de ensayo' }).click();
    await b.locator('#tx-amount').fill('42');
    await b.locator('#tx-form input[value=ingreso]').check();
    const edit = b.waitForResponse((r) => r.url().endsWith(`/api/transactions/${personal.id}`) && r.request().method() === 'PUT');
    await b.locator('#tx-form button[type=submit]').click();
    assert.equal((await edit).status(), 200);
    const updated = (await request(b, 'GET', `/api/transactions/${personal.id}`, 200)).transaction;
    assert.equal(updated.type, 'ingreso');
    assert.equal(updated.amount, 42);
    assert.equal(updated.visibility, 'personal');
    console.log('PASS shared reads, private visibility, edit and deletion through the browser');

    await open(a, 'familia', 'Familia');
    const dashboard = a.locator('[data-family-dashboard]');
    const history = dashboard.getByRole('table');
    const sharedRow = history.getByText('Gasto compartido de ensayo', { exact: true });
    const expectShared = async (phase) => {
      try { await sharedRow.waitFor({ timeout: 5000 }); }
      catch (error) { throw new Error(`${phase}: ${(await a.locator('#view').innerText()).slice(0, 1600)}`, { cause: error }); }
    };
    await dashboard.getByRole('button', { name: 'Actualizar' }).click();
    await expectShared('Refresh Familia history');
    assert.equal(await history.getByText('Integrante de ensayo', { exact: true }).count(), 1);
    assert.equal(await history.getByText('Gasto personal de ensayo', { exact: true }).count(), 0);
    assert.equal(await dashboard.locator('.family-kpis dd').last().textContent(), '1');
    await dashboard.getByRole('img', { name: 'Gráfico de barras de gastos por integrante' }).waitFor();
    await dashboard.getByRole('img', { name: 'Gráfico circular de gastos por categoría' }).waitFor();
    assert.deepEqual(await a.evaluate(() => [
      window.Chart.getChart('family-author-chart').config.type,
      window.Chart.getChart('family-category-chart').config.type,
    ]), ['bar', 'pie']);
    await dashboard.getByLabel('Registrado por').selectOption(owner);
    await dashboard.getByText('No hay gastos para estos filtros.').waitFor();
    await dashboard.getByLabel('Registrado por').selectOption(member);
    await dashboard.getByRole('combobox', { name: /Categoría/ }).selectOption(shared.categoryId);
    await expectShared('Filter by author and category');
    await a.setViewportSize({ width: 390, height: 844 });
    try {
      await a.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth, undefined, { timeout: 3500 });
    } catch (error) {
      const overflow = await a.evaluate(() => [...document.querySelectorAll('body *')]
        .filter((el) => !el.closest('.table-wrap') && el.getBoundingClientRect().right > window.innerWidth)
        .slice(0, 8).map((el) => `${el.tagName} ${el.id} ${el.getAttribute('class')}: ${el.getBoundingClientRect().right}`));
      throw new Error(`Mobile overflow: ${overflow.join(', ')}`, { cause: error });
    }
    assert.equal(await dashboard.locator('.family-kpis').evaluate((el) =>
      getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
    const originalMonth = Number(await dashboard.getByLabel('Mes').inputValue());
    await dashboard.getByLabel('Mes').selectOption(String((originalMonth + 1) % 12));
    await dashboard.getByText('No hay gastos para estos filtros.').waitFor();
    await dashboard.getByLabel('Mes').selectOption(String(originalMonth));
    await expectShared('Restore original month');
    const originalYear = Number(await dashboard.getByLabel('Año').inputValue());
    await dashboard.getByLabel('Año').fill(String(originalYear - 1));
    await dashboard.getByLabel('Año').press('Tab');
    await dashboard.getByText('No hay gastos para estos filtros.').waitFor();
    await dashboard.getByLabel('Año').fill(String(originalYear));
    await dashboard.getByLabel('Año').press('Tab');
    await expectShared('Restore original year');
    await a.setViewportSize({ width: 1280, height: 720 });
    console.log('PASS Familia charts, history, privacy, mobile layout and filters');

    await open(a, 'dashboard', 'Resumen');
    await a.getByText('Gasto compartido de ensayo', { exact: true }).waitFor();
    await open(a, 'reportes', 'Reportes');
    await open(b, 'reportes', 'Reportes');
    await b.locator('#months').selectOption('12');
    const exportButton = b.getByRole('button', { name: 'Exportar período', exact: true });
    const reportFile = async (format) => {
      await exportButton.click();
      const pending = b.waitForEvent('download');
      await b.getByRole('button', { name: `Descargar ${format}`, exact: true }).click();
      const download = await pending;
      await b.getByRole('dialog', { name: 'Exportar período', exact: true }).waitFor({ state: 'hidden' });
      assert.match(download.suggestedFilename(), /^finpro-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.(xlsx|pdf|csv)$/);
      return readFile(await download.path());
    };
    const workbook = new (require('exceljs').Workbook)();
    await workbook.xlsx.load(await reportFile('Excel'));
    const reportRows = workbook.getWorksheet('Movimientos').getColumn(3).values;
    assert.ok(reportRows.includes('Gasto compartido de ensayo'));
    assert.ok(!reportRows.includes('Gasto personal de ensayo'));
    assert.equal(workbook.getWorksheet('Evolución mensual').rowCount, 17);
    assert.match((await reportFile('PDF')).subarray(0, 8).toString(), /^%PDF-/);
    const csvReport = (await reportFile('CSV')).toString();
    assert.match(csvReport, /Gasto compartido de ensayo/);
    assert.doesNotMatch(csvReport, /Gasto personal de ensayo/);
    console.log('PASS Reportes downloads all formats under a household member session');
    await open(a, 'config', 'Configuración');
    await open(b, 'config', 'Configuración');
    assert.equal(await b.locator('#c-hogar').isDisabled(), true);
    await request(b, 'GET', '/api/admin/users', 403);
    await open(a, 'usuarios', 'Usuarios');
    const roles = a.getByLabel('Rol de Integrante de ensayo');
    await roles.selectOption('admin');
    await a.locator('#cf-ok').click();
    await a.getByText('Rol actualizado', { exact: true }).waitFor();
    assert.equal((await request(b, 'GET', '/api/household', 200)).role, 'admin');
    await request(a, 'PATCH', `/api/admin/users/${member}`, 200, { householdId: home, role: 'user' });
    console.log('PASS Dashboard, Reportes, Configuración, Usuarios and user role updates');

    await open(b, 'familia', 'Familia');
    await b.getByRole('button', { name: 'Salir del hogar' }).click();
    await b.locator('#cf-ok').click();
    await b.getByRole('button', { name: 'Recuperar mi hogar anterior' }).click();
    await b.getByRole('heading', { name: 'Hogar individual de ensayo' }).waitFor();
    assert.equal((await request(b, 'GET', '/api/household', 200)).id, previous);
    await request(b, 'GET', `/api/reports/export?year=2026&month=10&format=csv&householdId=${home}`, 409);
    await request(b, 'GET', `/api/transactions/${shared.id}`, 404);
    await request(b, 'GET', `/api/transactions/${personal.id}`, 200);
    assert.equal((await request(a, 'GET', `/api/transactions/${shared.id}`, 200)).transaction.authorId, member);
    console.log('PASS exit and restore with history and personal data preserved');

    const signIn = await fetch(new URL('/token?grant_type=password', auth), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `member-${suffix}@example.test`, password }),
    });
    assert.equal(signIn.status, 200);
    const proof = (await signIn.json()).access_token;
    const sessionId = JSON.parse(Buffer.from(proof.split('.')[1], 'base64url')).session_id;
    const directReset = async (payload, status, useProof = true) => {
      const response = await fetch(new URL('/rpc/wipe_own_household', rest), {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(useProof ? { Authorization: `Bearer ${proof}` } : {}) },
        body: JSON.stringify(payload),
      });
      assert.equal(response.status, status, 'Reset RPC must enforce claim, scope and single use');
    };
    await directReset({ p_household_id: previous, p_reauth_session_id: sessionId }, 401, false);
    await directReset({ p_household_id: previous, p_reauth_session_id: home }, 403);
    await directReset({ p_household_id: home, p_reauth_session_id: sessionId }, 403);
    await directReset({ p_household_id: previous, p_reauth_session_id: sessionId }, 204);
    await directReset({ p_household_id: previous, p_reauth_session_id: sessionId }, 403);
    await request(b, 'POST', '/api/data/wipe', 409, { householdId: home, password });
    await request(b, 'POST', '/api/data/wipe', 400, { householdId: previous, password: 'Incorrecta123!' });
    await request(b, 'POST', '/api/data/wipe', 200, { householdId: previous, password });
    await request(b, 'GET', `/api/transactions/${personal.id}`, 200);
    await request(a, 'GET', `/api/transactions/${shared.id}`, 200);
    console.log('PASS real password authorization, unauthenticated and foreign refusal, replay protection and scoped HTTP reset');
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => gateway.close(resolve));
  }
}

run().catch((error) => {
  console.error(fixturePassword ? error.message.replaceAll(fixturePassword, '[redacted]') : error.message);
  process.exitCode = 1;
});
