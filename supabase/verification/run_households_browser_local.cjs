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
  const [authUrl, restUrl, playwrightPrefix, browserPath, mode] = process.argv.slice(2);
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
    assert.equal(config.supabaseUrl, gatewayUrl);
    assert.ok(config.useSupabase);
    // Both fixture accounts share one loopback IP and run all scenarios back to back.
    config.rateLimit.enabled = false;
    const { createApp } = require('../../server/app');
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
      if (response.status() !== status) {
        assert.equal(response.status(), status, `${method} ${route}: ${await response.text()}`);
      }
      return status < 300 ? response.json() : null;
    };
    if (mode === '--react' || mode === '--react-before-migrations') {
      const verifyReactFinance = require('./react_finance_scenarios.cjs');
      await verifyReactFinance({ a, b, origin, suffix, password, request, beforeMigration: mode === '--react-before-migrations' });
      return;
    }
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
      const privateSummary = await request(page, 'GET', '/api/reports/summary?year=2026&month=10&visibility=personal', 200);
      assert.equal(privateSummary.txCount, 0);
      await request(page, 'GET', '/api/reports/monthly?year=2026&month=10&visibility=personal', 200);
      await request(page, 'GET', '/api/reports/export?year=2026&month=10&visibility=shared&format=csv', 409);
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
    const movement = async (name, { visibility, type = 'gasto', category, amount = '41' } = {}) => {
      await b.locator('#top-add').click();
      await b.locator('#tx-visibility').selectOption(visibility);
      await b.locator(`#tx-form input[value=${type}]`).check();
      if (category) await b.locator(visibility === 'personal' ? '#tx-personal-category' : '#tx-cat').selectOption(category);
      await b.locator('#tx-amount').fill(amount);
      await b.locator('#tx-desc').fill(name);
      const response = b.waitForResponse((r) => r.url().endsWith('/api/transactions') && r.request().method() === 'POST');
      await b.locator('#tx-form button[type=submit]').click();
      const saved = await response;
      assert.equal(saved.status(), 201, 'Create movement');
      await b.locator('#tx-form').waitFor({ state: 'hidden' });
      return (await saved.json()).transaction;
    };
    const checkFormLayout = async (width, height, categoryId) => {
      await b.setViewportSize({ width, height });
      await b.locator('#top-add:visible, #tabbar .fab:visible').click();
      const form = b.locator('#tx-form');
      const picker = form.locator('#tx-visibility');
      const personalCategory = form.locator('#tx-personal-category');
      const familyCategory = form.locator('#tx-cat');
      const memberField = form.locator('#tx-mem');
      const dimensions = () => form.evaluate((element) => {
        const modal = element.closest('.modal');
        const box = modal.getBoundingClientRect();
        const category = element.dataset.visibility === 'personal' ? '#tx-personal-category' : '#tx-cat';
        return [
          box.width, box.height, modal.scrollHeight,
          ...['.segmented', '#tx-visibility', '#tx-amount', '.hint', '#tx-desc', category, '#tx-date', '#tx-note', '.modal-actions']
            .map((selector) => {
              const rect = element.querySelector(selector).getBoundingClientRect();
              return [rect.left - box.left, rect.top - box.top + modal.scrollTop, rect.width, rect.height]
                .map((value) => Math.round(value * 100) / 100);
            }),
        ];
      });
      await picker.selectOption('shared');
      await familyCategory.selectOption(categoryId);
      assert.equal(await memberField.inputValue(), 'Integrante de ensayo');
      assert.equal(await memberField.evaluate((input) => input.readOnly), true);
      await form.locator('#tx-amount').fill('19.50');
      await form.locator('#tx-desc').fill('Borrador de ensayo');
      await form.evaluate((element) => Promise.all(element.closest('.modal').getAnimations().map((animation) => animation.finished)));
      const sharedLayout = await dimensions();
      assert.equal(await form.locator('#tx-currency').textContent(), 'Moneda del hogar · USD');
      for (let i = 0; i < 3; i++) {
        await picker.selectOption('personal');
        assert.deepEqual(await dimensions(), sharedLayout, `Modal personal ${width}px`);
        assert.equal(await memberField.isVisible(), false);
        assert.equal(await memberField.isDisabled(), true);
        assert.equal(await familyCategory.isVisible(), false);
        assert.equal(await form.locator('#tx-currency').textContent(), 'Moneda personal · COP');
        if (i === 0) await personalCategory.selectOption('Transporte');
        assert.equal(await personalCategory.inputValue(), 'Transporte');
        assert.equal(await personalCategory.locator('option:checked').textContent(), '🚌 Transporte');
        await picker.selectOption('shared');
        assert.deepEqual(await dimensions(), sharedLayout, `Modal familiar ${width}px`);
        assert.equal(await memberField.isVisible(), true);
        assert.equal(await memberField.inputValue(), 'Integrante de ensayo');
        assert.equal(await familyCategory.inputValue(), categoryId);
      }
      assert.equal(await form.locator('#tx-amount').inputValue(), '19.50');
      assert.equal(await form.locator('#tx-desc').inputValue(), 'Borrador de ensayo');
      await form.getByRole('button', { name: 'Cancelar', exact: true }).click();
    };

    if (mode === '--before-personal-migration') {
      await register(a, 'Presupuesto antes de migrar', 'before-migration');
      const response = await a.request.put(origin + '/api/personal-finance', {
        data: { monthlyBudget: 90000, antLimit: 5000, categoryBudgets: [{ name: 'Transporte', budget: 30000 }] },
        headers: { 'X-Requested-With': 'FINPRO' },
      });
      assert.equal(response.status(), 503);
      assert.equal((await response.json()).error.code, 'DATABASE_MIGRATION_REQUIRED');
      await open(a, 'dashboard', 'Resumen');
      await a.getByRole('button', { name: 'Presupuesto personal', exact: true }).click();
      const unavailable = a.getByRole('dialog', { name: 'Presupuesto personal no disponible' });
      await unavailable.waitFor();
      assert.match(await unavailable.locator('.msg').textContent(), /La base de datos necesita una actualización/);
      assert.equal(await a.locator('[data-personal-finance-error]:visible').count(), 0);
      await unavailable.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
      await unavailable.waitFor({ state: 'hidden' });
      console.log('PASS real PostgREST 503 before migration and budget availability dialog');
      await open(a, 'familia', 'Familia');
      await create(a, 'Hogar antes de la migración de asignaciones');
      await a.locator('#top-add').click();
      const transactionForm = a.locator('#tx-form');
      await transactionForm.locator('#tx-visibility').selectOption('shared');
      assert.equal(await transactionForm.locator('#tx-mem').inputValue(), 'Presupuesto antes de migrar');
      await transactionForm.locator('#tx-member-preview').getByText('Presupuesto antes de migrar', { exact: true }).waitFor();
      await transactionForm.locator('#tx-amount').fill('20000');
      await transactionForm.locator('#tx-desc').fill('Gasto que requiere el perfil de la cuenta');
      const automatic = a.waitForResponse((r) => r.url().endsWith('/api/transactions') && r.request().method() === 'POST');
      await transactionForm.locator('button[type=submit]').click();
      assert.equal((await automatic).status(), 503);
      await transactionForm.getByText(/migración de asignaciones/).waitFor();
      const absent = await request(a, 'GET', '/api/transactions?visibility=shared', 200);
      assert.equal(absent.total, 0);
      console.log('PASS missing assignment migration does not silently save an unassigned expense');
      return;
    }

    await request(a, 'GET', '/api/household', 401);
    const owner = await register(a, 'Titular de ensayo', 'owner');
    const member = await register(b, 'Integrante de ensayo', 'member');
    assert.notEqual(owner, member);
    await open(b, 'dashboard', 'Resumen');
    await b.getByRole('heading', { name: 'Sin movimientos personales en este período' }).waitFor();
    await open(b, 'reportes', 'Reportes');
    await b.getByRole('button', { name: 'Exportar período', exact: true }).waitFor();
    await open(b, 'config', 'Configuración');
    await b.getByRole('button', { name: 'Editar presupuesto personal' }).waitFor();
    assert.equal(await b.locator('#cfg-form').count(), 0);
    await open(b, 'familia', 'Familia');
    await b.locator('#top-add').click();
    assert.equal(await b.locator('#tx-visibility').inputValue(), 'Personal · solo yo');
    assert.equal(await b.locator('#tx-mem').isVisible(), false);
    await b.locator('#tx-personal-category').selectOption('Salud');
    await b.locator('#tx-form').getByRole('button', { name: 'Cancelar', exact: true }).click();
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

    const { settings } = await request(a, 'GET', '/api/settings', 200);
    await request(a, 'PUT', '/api/settings', 200, {
      householdName: settings.householdName, currency: 'USD', cutoffDay: settings.cutoffDay,
      alertPct: settings.alertPct, antLimit: settings.antLimit, monthlyBudget: 950,
    });
    const { member: assigned } = await request(a, 'POST', '/api/members', 201,
      { name: 'Perfil de ensayo', role: 'Joven', emoji: '🧑', color: '#4fd1a5' });
    const { categories, members } = await request(b, 'GET', '/api/bootstrap', 200);
    assert.ok(members.some((profile) => profile.id === assigned.id));
    const accountProfile = members.find((profile) => profile.accountId === member);
    assert.ok(accountProfile?.accountGenerated);
    assert.equal(accountProfile.accountName, 'Integrante de ensayo');
    const food = categories.find((category) => category.name === 'Alimentación');
    const income = categories.find((category) => category.name === 'Ingresos');
    await request(a, 'PUT', '/api/categories/budgets', 200, { budgets: [{ id: food.id, budget: 230 }] });
    await open(b, 'gastos?visibility=shared', 'Movimientos');
    await b.reload();
    await heading(b, 'Movimientos');
    await checkFormLayout(1280, 800, food.id);
    await checkFormLayout(390, 844, food.id);
    await b.setViewportSize({ width: 1280, height: 800 });
    const byAccount = await movement('Asignación a la cuenta', { visibility: 'shared', category: food.id });
    assert.equal(byAccount.memberId, accountProfile.id);
    const { transaction: shared } = await request(b, 'POST', '/api/transactions', 201, {
      type: 'gasto', visibility: 'shared', amount: 41, description: 'Gasto compartido de ensayo',
      date: byAccount.date, categoryId: food.id, memberId: assigned.id, note: '',
    });
    await request(b, 'PUT', `/api/members/${assigned.id}/account`, 403, { householdId: home, accountId: member });
    await request(a, 'PUT', `/api/members/${assigned.id}/account`, 409, { householdId: previous, accountId: member });
    await open(a, 'familia', 'Familia');
    await a.reload();
    await heading(a, 'Familia');
    const linkProfile = a.locator(`[data-link-profile="${assigned.id}"]`);
    try {
      await linkProfile.click({ timeout: 5000 });
    } catch (error) {
      throw new Error(`Vincular cuenta no está disponible en Familia: ${(await a.locator('#view').innerText()).slice(0, 1200)}`, { cause: error });
    }
    const linking = a.getByRole('dialog', { name: 'Vincular cuenta' });
    await linking.getByLabel('Cuenta del hogar').selectOption(member);
    await linking.getByRole('button', { name: 'Vincular', exact: true }).click();
    await a.getByText('Cuenta vinculada al integrante', { exact: true }).waitFor();
    const { members: linkedMembers } = await request(b, 'GET', '/api/members', 200);
    assert.deepEqual(linkedMembers.filter((profile) => profile.accountId === member).map((profile) => profile.id), [assigned.id]);
    assert.equal(linkedMembers.some((profile) => profile.id === accountProfile.id), false);
    const assignedMoves = await request(b, 'GET', '/api/transactions?' + new URLSearchParams({
      visibility: 'shared', householdId: home, memberId: assigned.id,
    }), 200);
    assert.deepEqual(new Set(assignedMoves.items.map((row) => row.id)), new Set([shared.id, byAccount.id]));
    assert.equal(assignedMoves.totals.expense, shared.amount + byAccount.amount);
    assert.ok(assignedMoves.items.every((row) => row.authorId === member && row.memberId === assigned.id));
    const householdPanel = a.locator('[data-household]');
    await householdPanel.getByText('Perfil de asignación: Perfil de ensayo', { exact: true }).waitFor();
    assert.equal(await householdPanel.getByRole('heading', { name: 'Integrante de ensayo', exact: true }).count(), 1, 'La cuenta tiene una sola tarjeta en Familia');
    await b.locator('#top-add').click();
    await b.locator('#tx-mem').waitFor();
    assert.equal(await b.locator('select#tx-mem').count(), 0);
    assert.equal(await b.locator('#tx-mem').inputValue(), 'Integrante de ensayo');
    await b.locator('#tx-member-preview').getByText('Integrante de ensayo', { exact: true }).waitFor();
    await b.locator('#tx-form').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await a.locator('#top-add').click();
    assert.equal(await a.locator('#tx-mem').inputValue(), 'Titular de ensayo');
    await a.locator('#tx-member-preview').getByText('Titular de ensayo', { exact: true }).waitFor();
    await a.locator('#tx-form').getByRole('button', { name: 'Cancelar', exact: true }).click();
    console.log('PASS real account assignment, manager-only linking, deduplication and preserved assignments and totals');
    const { transaction: ownerExpense } = await request(a, 'POST', '/api/transactions', 201, {
      type: 'gasto', visibility: 'shared', amount: 17, description: 'Gasto del titular para prueba',
      date: shared.date, categoryId: food.id, note: '',
    });
    const ownerProfile = members.find((profile) => profile.accountId === owner);
    assert.ok(ownerProfile);
    assert.equal(ownerExpense.memberId, ownerProfile.id, 'Guardar sin elegir otro integrante asigna al titular');
    await open(b, 'familia', 'Familia');
    const memberHistory = b.locator('[data-family-history]');
    await memberHistory.getByText(ownerExpense.description, { exact: true }).waitFor();
    assert.equal(await memberHistory.getByRole('button', { name: `Borrar gasto: ${byAccount.description}`, exact: true }).count(), 1);
    assert.equal(await memberHistory.getByRole('button', { name: `Borrar gasto: ${ownerExpense.description}`, exact: true }).count(), 0);
    await request(b, 'DELETE', `/api/transactions/${ownerExpense.id}`, 403);

    const removeFromHistory = async (page, transaction) => {
      const history = page.locator('[data-family-history]');
      const button = history.getByRole('button', { name: `Borrar gasto: ${transaction.description}`, exact: true });
      const confirmation = page.getByRole('dialog', { name: 'Eliminar movimiento', exact: true });
      await button.click();
      await confirmation.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await request(page, 'GET', `/api/transactions/${transaction.id}`, 200);
      await button.click();
      const pending = page.waitForResponse((response) => response.url().endsWith(`/api/transactions/${transaction.id}`) && response.request().method() === 'DELETE');
      await confirmation.getByRole('button', { name: 'Eliminar', exact: true }).click();
      assert.equal((await pending).status(), 200);
      await history.getByText(transaction.description, { exact: true }).waitFor({ state: 'hidden' });
      await request(page, 'GET', `/api/transactions/${transaction.id}`, 404);
    };
    await a.reload();
    await heading(a, 'Familia');
    const ownerCard = a.locator('.member').filter({ has: a.getByRole('heading', { name: 'Titular de ensayo', exact: true }) });
    await ownerCard.getByText(/1 gasto/).waitFor();
    await removeFromHistory(a, byAccount);
    await removeFromHistory(a, ownerExpense);
    const remaining = await request(a, 'GET', '/api/transactions?' + new URLSearchParams({ visibility: 'shared', householdId: home }), 200);
    assert.deepEqual(remaining.items.map((row) => row.id), [shared.id]);
    assert.equal(remaining.totals.expense, shared.amount);
    await open(b, 'gastos?visibility=shared', 'Movimientos');
    console.log('PASS family expense deletion confirms the action, enforces permissions and updates totals');
    const personal = await movement('Gasto personal de ensayo', { visibility: 'personal', category: 'Transporte' });
    const disposable = await movement('Movimiento temporal de ensayo', { visibility: 'shared', type: 'ingreso', category: income.id });
    const privateIncome = await movement('Ingreso personal de ensayo', { visibility: 'personal', type: 'ingreso', category: 'Ingresos' });
    const { transaction: legacyCategoryMovement } = await request(b, 'POST', '/api/transactions', 201, {
      type: 'ingreso', amount: 10, description: 'Categoría personal anterior', note: '', date: personal.date,
      visibility: 'personal', personalCategory: 'Ahorro privado anterior',
    });
    assert.equal(shared.authorId, member);
    assert.equal(shared.categoryId, food.id);
    assert.equal(shared.memberId, assigned.id);
    assert.equal(disposable.type, 'ingreso');
    assert.equal(disposable.categoryId, income.id);
    for (const [transaction, category, type] of [[personal, 'Transporte', 'gasto'], [privateIncome, 'Ingresos', 'ingreso']]) {
      assert.equal(transaction.authorId, member);
      assert.equal(transaction.visibility, 'personal');
      assert.equal(transaction.memberId, null);
      assert.equal(transaction.categoryId, null);
      assert.equal(transaction.personalCategory, category);
      assert.equal(transaction.category.name, category);
      assert.equal(transaction.type, type);
    }
    assert.deepEqual((await request(a, 'GET', '/api/transactions/personal-categories', 200)).categories, []);
    assert.deepEqual((await request(b, 'GET', '/api/transactions/personal-categories', 200)).categories,
      ['Ahorro privado anterior', 'Ingresos', 'Transporte']);
    assert.equal((await request(a, 'GET', '/api/transactions', 200)).items.some((row) => row.id === shared.id), true);
    await request(a, 'GET', `/api/transactions/${personal.id}`, 404);
    assert.equal((await request(a, 'GET', '/api/transactions?visibility=personal', 200)).total, 0);
    await b.getByRole('button', { name: 'Editar Movimiento temporal de ensayo' }).click();
    await b.locator('#tx-form input[value=gasto]').check();
    await b.locator('#tx-cat').selectOption(food.id);
    const sharedEdit = b.waitForResponse((r) => r.url().endsWith(`/api/transactions/${disposable.id}`) && r.request().method() === 'PUT');
    await b.locator('#tx-form button[type=submit]').click();
    const editedShared = await sharedEdit;
    assert.equal(editedShared.status(), 200);
    assert.equal((await editedShared.json()).transaction.categoryId, food.id);
    await b.getByRole('button', { name: 'Eliminar Movimiento temporal de ensayo' }).click();
    const deletion = b.waitForResponse((r) => r.url().endsWith(`/api/transactions/${disposable.id}`) && r.request().method() === 'DELETE');
    await b.locator('#cf-ok').click();
    assert.equal((await deletion).status(), 200);
    await b.getByRole('button', { name: 'Personales' }).click();
    await b.getByRole('button', { name: 'Editar Gasto personal de ensayo' }).click();
    assert.equal(await b.locator('#tx-personal-category').inputValue(), 'Transporte');
    assert.equal(await b.locator('#tx-currency').textContent(), 'Moneda personal · COP');
    assert.equal(await b.locator('#tx-mem').isVisible(), false);
    await b.locator('#tx-amount').fill('42');
    await b.locator('#tx-form input[value=ingreso]').check();
    await b.locator('#tx-personal-category option[value="Ahorro privado anterior"]').waitFor({ state: 'attached' });
    await b.locator('#tx-personal-category').selectOption('Ahorro privado anterior');
    assert.equal(await b.locator('#tx-personal-category option:checked').textContent(), '🏷️ Ahorro privado anterior');
    const edit = b.waitForResponse((r) => r.url().endsWith(`/api/transactions/${personal.id}`) && r.request().method() === 'PUT');
    await b.locator('#tx-form button[type=submit]').click();
    assert.equal((await edit).status(), 200);
    const updated = (await request(b, 'GET', `/api/transactions/${personal.id}`, 200)).transaction;
    assert.equal(updated.type, 'ingreso');
    assert.equal(updated.amount, 42);
    assert.equal(updated.visibility, 'personal');
    assert.equal(updated.personalCategory, 'Ahorro privado anterior');
    assert.equal(updated.authorId, member);
    await b.getByRole('button', { name: 'Eliminar Ingreso personal de ensayo' }).click();
    const privateDeletion = b.waitForResponse((r) => r.url().endsWith(`/api/transactions/${privateIncome.id}`) && r.request().method() === 'DELETE');
    await b.locator('#cf-ok').click();
    assert.equal((await privateDeletion).status(), 200);
    await request(b, 'GET', `/api/transactions/${privateIncome.id}`, 404);
    await request(b, 'DELETE', `/api/transactions/${legacyCategoryMovement.id}`, 200);
    assert.deepEqual((await request(b, 'GET', '/api/transactions/personal-categories', 200)).categories, ['Ahorro privado anterior']);
    console.log('PASS stable desktop/mobile modal, distinct currency and categories, authorship, privacy and CRUD for both modes');

    const small = await movement('Gasto personal pequeño', { visibility: 'personal', category: 'Transporte', amount: '10' });
    const ordinary = await movement('Gasto personal transporte', { visibility: 'personal', category: 'Transporte' });
    const tagged = await movement('Gasto personal hormiga', { visibility: 'personal', category: 'Gastos Hormiga' });
    const familyIncome = await movement('Ingreso compartido de ensayo', { visibility: 'shared', type: 'ingreso', category: income.id });
    const { transaction: ownerPrivate } = await request(a, 'POST', '/api/transactions', 201, {
      type: 'gasto', amount: 701, description: 'Gasto privado de titular', note: '', date: personal.date,
      visibility: 'personal', personalCategory: 'Salud',
    });
    const ownerBudget = { monthlyBudget: 700, antLimit: 0, categoryBudgets: [{ name: 'Salud', budget: 250 }] };
    const ownerSaved = await request(a, 'PUT', '/api/personal-finance', 200, {
      ...ownerBudget, user_id: member,
    });
    assert.equal(ownerSaved.settings.monthlyBudget, 700);
    assert.equal((await request(b, 'GET', '/api/personal-finance', 200)).settings.monthlyBudget, 0);
    const financePath = '**/api/personal-finance';
    const migrationMessage = 'Guardar el presupuesto personal requiere la migración de finanzas personales.';
    const missingFinance = (route) => route.fulfill({
      status: 503, json: { error: { code: 'DATABASE_MIGRATION_REQUIRED', message: migrationMessage } },
    });
    let failedReads = 0;
    const rejectReads = (route) => {
      failedReads++;
      return missingFinance(route);
    };
    await open(b, 'dashboard', 'Resumen');
    await b.reload();
    await heading(b, 'Resumen');
    await b.route(financePath, rejectReads);
    const dashboardBudget = b.getByRole('button', { name: 'Presupuesto personal', exact: true });
    await dashboardBudget.evaluate((button) => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const unavailable = b.getByRole('dialog', { name: 'Presupuesto personal no disponible' });
    await unavailable.waitFor();
    assert.equal(failedReads, 1);
    await unavailable.getByRole('button', { name: 'Reintentar' }).click();
    await unavailable.waitFor();
    assert.equal(failedReads, 2);
    assert.equal(await unavailable.count(), 1);
    assert.equal(await b.locator('[data-personal-finance-error]:visible').count(), 0);
    await b.unroute(financePath, rejectReads);
    await unavailable.getByRole('button', { name: 'Reintentar' }).click();
    const readyDialog = b.getByRole('dialog', { name: 'Presupuesto personal', exact: true });
    await readyDialog.waitFor();
    assert.equal(await unavailable.count(), 0);
    await readyDialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await open(b, 'config', 'Configuración');
    const budgetDialog = b.getByRole('dialog', { name: 'Presupuesto personal' });
    const openBudget = async () => {
      await b.getByRole('button', { name: 'Editar presupuesto personal' }).click();
      await budgetDialog.waitFor();
    };
    const budgetFields = {
      monthly: budgetDialog.getByLabel('Presupuesto mensual (COP)'),
      ant: budgetDialog.getByLabel('Límite por gasto hormiga (COP)'),
      transport: budgetDialog.getByLabel('🚌 Transporte'),
    };
    const saveBudget = async () => {
      const pending = b.waitForResponse((response) => response.url().endsWith('/api/personal-finance') && response.request().method() === 'PUT');
      await budgetDialog.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
      const response = await pending;
      assert.equal(response.status(), 200);
      await budgetDialog.waitFor({ state: 'hidden' });
      return (await response.json()).settings;
    };
    await openBudget();
    await budgetFields.ant.fill('40');
    await budgetFields.transport.fill('100');
    assert.deepEqual(await Promise.all(Object.values(budgetFields).map((input) => input.inputValue())), ['0', '40', '100']);
    let failedWrites = 0;
    const rejectWrites = (route) => {
      failedWrites++;
      return missingFinance(route);
    };
    await b.route(financePath, rejectWrites);
    await budgetDialog.locator('form').evaluate((form) => {
      form.requestSubmit();
      form.requestSubmit();
    });
    const savingError = budgetDialog.locator('.form-error:visible');
    await savingError.waitFor();
    assert.equal(failedWrites, 1);
    assert.equal(await savingError.textContent(), migrationMessage);
    assert.equal(await b.getByText(migrationMessage, { exact: true }).count(), 1);
    assert.deepEqual(await Promise.all(Object.values(budgetFields).map((input) => input.inputValue())), ['0', '40', '100']);
    await b.unroute(financePath, rejectWrites);
    const initial = await saveBudget();
    assert.deepEqual([initial.monthlyBudget, initial.antLimit, initial.categoryBudgets], [0, 40, [{ name: 'Transporte', budget: 100 }]]);
    assert.equal(await b.getByText(migrationMessage, { exact: true }).count(), 0);
    const [year, month] = personal.date.split('-').map(Number);
    const query = `year=${year}&month=${month - 1}`;
    const personalSummaryUrl = `/api/reports/summary?${query}&visibility=personal`;
    const personalSummary = await request(b, 'GET', personalSummaryUrl, 200);
    const ownerSummary = await request(a, 'GET', personalSummaryUrl, 200);
    assert.deepEqual([personalSummary.income, personalSummary.spent, personalSummary.balance, personalSummary.txCount], [42, 92, -50, 4]);
    assert.deepEqual([personalSummary.categoryBudgetTotal, personalSummary.budgetTotal, personalSummary.available], [100, 100, 8]);
    assert.equal(personalSummary.pct, 92);
    assert.deepEqual([personalSummary.antCount, personalSummary.antTotal], [2, 51]);
    assert.deepEqual([ownerSummary.spent, ownerSummary.txCount, ownerSummary.budgetTotal, ownerSummary.available, ownerSummary.antTotal], [701, 1, 700, -1, 0]);
    const accessToken = (await accountB.cookies(origin)).find(({ name }) => name === 'finpro_sb_at').value;
    const permittedBudgets = await fetch(new URL('/personal_finance_settings?select=user_id', rest), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(permittedBudgets.status, 200);
    assert.deepEqual(await permittedBudgets.json(), [{ user_id: member }]);
    for (const [tx, expected] of [[small, true], [ordinary, false], [tagged, true]]) {
      assert.equal((await request(b, 'GET', `/api/transactions/${tx.id}`, 200)).transaction.isAnt, expected);
    }
    await b.reload();
    await openBudget();
    assert.deepEqual(await Promise.all(Object.values(budgetFields).map((input) => input.inputValue())), ['0', '40', '100']);
    await budgetFields.monthly.fill('150.25');
    await budgetFields.ant.fill('42');
    await budgetFields.transport.fill('125.75');
    const editedBudget = await saveBudget();
    assert.deepEqual([editedBudget.monthlyBudget, editedBudget.antLimit, editedBudget.categoryBudgets],
      [150.25, 42, [{ name: 'Transporte', budget: 125.75 }]]);
    await b.reload();
    await openBudget();
    assert.deepEqual(await Promise.all(Object.values(budgetFields).map((input) => input.inputValue())), ['150.25', '42', '125.75']);
    await budgetDialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    assert.deepEqual((await request(a, 'GET', '/api/personal-finance', 200)).settings, ownerSaved.settings);
    const withBudget = await request(b, 'GET', personalSummaryUrl, 200);
    assert.deepEqual([withBudget.budgetTotal, withBudget.categoryBudgetTotal, withBudget.available, withBudget.pct, withBudget.antTotal],
      [150.25, 125.75, 58.25, 61, 92]);
    const householdSummary = await request(b, 'GET', `/api/reports/summary?${query}&visibility=shared&householdId=${home}`, 200);
    assert.deepEqual([householdSummary.spent, householdSummary.income, householdSummary.txCount, householdSummary.budgetTotal,
      householdSummary.categoryBudgetTotal], [41, 41, 2, 950, 230]);
    await request(b, 'GET', `/api/reports/summary?${query}&visibility=personal&householdId=${home}`, 400);
    const personalMonthly = await request(b, 'GET', `/api/reports/monthly?${query}&visibility=personal`, 200);
    const familyMonthly = await request(b, 'GET', `/api/reports/monthly?${query}&visibility=shared&householdId=${home}`, 200);
    assert.deepEqual([personalMonthly.months.at(-1).spent, personalMonthly.months.at(-1).income], [92, 42]);
    assert.deepEqual([familyMonthly.months.at(-1).spent, familyMonthly.months.at(-1).income], [41, 41]);
    await open(b, 'dashboard', 'Resumen');
    const personalView = b.locator('#view');
    await personalView.getByText(/61% usado/).waitFor();
    await personalView.getByText(ordinary.description, { exact: true }).waitFor();
    await personalView.getByRole('img', { name: 'Ingresos y gastos personales por mes' }).waitFor();
    for (const tx of [shared, familyIncome, ownerPrivate]) assert.equal(await personalView.getByText(tx.description, { exact: true }).count(), 0);
    await open(a, 'dashboard', 'Resumen');
    await a.locator('#view').getByText(ownerPrivate.description, { exact: true }).waitFor();
    assert.equal(await a.locator('#view').getByText(ordinary.description, { exact: true }).count(), 0);
    assert.equal(await a.locator('#view').getByText(shared.description, { exact: true }).count(), 0);
    const personalJson = await request(b, 'GET', '/api/data/export.json?visibility=personal', 200);
    const householdJson = await request(b, 'GET', `/api/data/export.json?visibility=shared&householdId=${home}`, 200);
    assert.deepEqual(new Set(personalJson.transactions.map(({ id }) => id)), new Set([personal.id, small.id, ordinary.id, tagged.id]));
    assert.deepEqual(new Set(householdJson.transactions.map(({ id }) => id)), new Set([shared.id, familyIncome.id]));
    console.log('PASS personal budgets, ant expenses, monthly evolution, separate dashboards and JSON for two accounts');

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
    assert.equal(await history.getByText('Integrante de ensayo', { exact: true }).count(), 2);
    await history.getByText(familyIncome.description, { exact: true }).waitFor();
    assert.equal(await history.getByText('Gasto personal de ensayo', { exact: true }).count(), 0);
    assert.equal(await dashboard.locator('.family-kpis dd').last().textContent(), '2');
    await dashboard.getByRole('img', { name: 'Gráfico de barras de gastos por integrante' }).waitFor();
    await dashboard.getByRole('img', { name: 'Gráfico circular de gastos por categoría' }).waitFor();
    assert.deepEqual(await a.evaluate(() => [
      window.Chart.getChart('family-author-chart').config.type,
      window.Chart.getChart('family-category-chart').config.type,
    ]), ['bar', 'pie']);
    await dashboard.getByLabel('Registrado por').selectOption(owner);
    await dashboard.getByText('No hay movimientos para estos filtros.').waitFor();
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
    await dashboard.getByText('No hay movimientos para estos filtros.').waitFor();
    await dashboard.getByLabel('Mes').selectOption(String(originalMonth));
    await expectShared('Restore original month');
    const originalYear = Number(await dashboard.getByLabel('Año').inputValue());
    await dashboard.getByLabel('Año').fill(String(originalYear - 1));
    await dashboard.getByLabel('Año').press('Tab');
    await dashboard.getByText('No hay movimientos para estos filtros.').waitFor();
    await dashboard.getByLabel('Año').fill(String(originalYear));
    await dashboard.getByLabel('Año').press('Tab');
    await expectShared('Restore original year');
    await a.setViewportSize({ width: 1280, height: 720 });
    console.log('PASS Familia charts, history, privacy, mobile layout and filters');

    await open(a, 'reportes', 'Reportes');
    await open(b, 'reportes?visibility=shared', 'Reportes');
    await b.locator('#months').selectOption('12');
    const exportButton = b.getByRole('button', { name: 'Exportar período', exact: true });
    const reportFile = async (format, personal = false) => {
      await exportButton.click();
      const pending = b.waitForEvent('download');
      await b.getByRole('button', { name: `Descargar ${format}`, exact: true }).click();
      const download = await pending;
      await b.getByRole('dialog', { name: 'Exportar período', exact: true }).waitFor({ state: 'hidden' });
      assert.match(download.suggestedFilename(), personal ? /^finpro-personal-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.(xlsx|pdf|csv)$/
        : /^finpro-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.(xlsx|pdf|csv)$/);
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
    await b.getByRole('link', { name: 'Personal', exact: true }).click();
    await b.locator('#view .page-head p').filter({ hasText: 'Personal' }).waitFor();
    const privateWorkbook = new (require('exceljs').Workbook)();
    await privateWorkbook.xlsx.load(await reportFile('Excel', true));
    const privateSheet = privateWorkbook.getWorksheet('Movimientos');
    assert.match(privateSheet.getRow(5).values.join(' '), /Monto \(COP\)/);
    assert.doesNotMatch(privateSheet.getRow(5).values.join(' '), /Miembro/);
    const descriptions = privateSheet.getColumn(3).values;
    assert.ok(descriptions.includes(ordinary.description));
    assert.ok(!descriptions.includes(shared.description) && !descriptions.includes(ownerPrivate.description));
    assert.match((await reportFile('PDF', true)).subarray(0, 8).toString(), /^%PDF-/);
    const privateCsv = (await reportFile('CSV', true)).toString();
    assert.match(privateCsv, /Gasto personal transporte/);
    assert.doesNotMatch(privateCsv, /Gasto compartido de ensayo|Gasto privado de titular/);
    console.log('PASS Reportes scope selector and all formats for personal and shared data');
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
