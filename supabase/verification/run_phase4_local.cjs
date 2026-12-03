'use strict';
const assert = require('node:assert/strict');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHmac, randomBytes, randomInt } = require('node:crypto');

// Only an executable directory is accepted. All network clients target the loopback cluster created below.
const bin = fs.realpathSync(process.argv[2]);
const gatewayBinary = process.argv[3] && fs.realpathSync(process.argv[3]);
const executable = (name) => path.join(bin, process.platform === 'win32' ? name + '.exe' : name);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'finpro-phase4-pg-'));
const cluster = path.join(folder, 'data');
const port = randomInt(55000, 60000);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG[A-Z_]+$/i.test(key)));
env.PGCLIENTENCODING = 'UTF8';
env.PGCONNECT_TIMEOUT = '4';

const admin = '10000000-0000-4000-8000-000000000001';
const member = '10000000-0000-4000-8000-000000000002';
const outsider = '10000000-0000-4000-8000-000000000003';
const sqlArg = (value) => value === null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'";
const mark = (actor) => actor ? "set role authenticated; set request.jwt.claim.sub = " + sqlArg(actor) + "; " : "";
const connection = ['-XqAtw','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'];
const run = (name, args, extra) => execFileSync(executable(name), args,
  { env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, timeout: 45000, ...extra });
const query = (text, actor) => run('psql', connection,
  { input: "set statement_timeout = '15s'; " + mark(actor) + text }).trim();
const quietFailure = (error, expected) => expected.test(error.stderr || '');
const scaffold = `
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz);
  create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users(id),
    created_at timestamptz not null, not_after timestamptz);
  create table auth.mfa_amr_claims (id uuid primary key, session_id uuid not null references auth.sessions(id),
    authentication_method text not null, created_at timestamptz not null, updated_at timestamptz not null);
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
  $$;
  grant usage on schema auth to authenticated, anon;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

async function overlap(first, second, actor) {
  const longRunning = 'begin; ' + first + '; select pg_sleep(1); commit;';
  const call = (sql) => new Promise((resolve, reject) => {
    const child = execFile(executable('psql'), connection, { env, windowsHide: true, timeout: 22000 },
      (error, stdout, stderr) => error ? reject(Object.assign(error, { stderr })) : resolve(stdout.trim()));
    child.stdin.end("set statement_timeout = '15s'; " + mark(actor) + sql, 'utf8');
  });
  return Promise.allSettled([call(longRunning), call(second)]);
}


async function verifyGateway(binary, home, rule) {
  process.env.NODE_ENV = 'test';
  const { createClient } = require('@supabase/supabase-js');
  const express = require('express');
  const request = require('supertest');
  const { makeRouterHandlers } = require('../../server/supabase/api');
  const { errorHandler } = require('../../server/middleware/errors');
  const apiPort = randomInt(60001, 64000);
  const origin = 'http://127.0.0.1:' + apiPort;
  const secret = randomBytes(32).toString('hex');
  const jwtHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ sub: admin, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const jwt = jwtHeader + '.' + claims;
  const token = jwt + '.' + createHmac('sha256', secret).update(jwt).digest('base64url');
  query('create role authenticator login noinherit; grant authenticated, anon to authenticator;');
  const logPath = path.join(folder, 'postgrest.log');
  const output = fs.openSync(logPath, 'a');
  const restEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^PGRST_/i.test(key)));
  const pathKey = Object.keys(restEnv).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  restEnv[pathKey] = bin + path.delimiter + (restEnv[pathKey] ?? '');
  Object.assign(restEnv, {
    PGRST_DB_URI: 'postgresql://authenticator@127.0.0.1:' + port + '/postgres',
    PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(apiPort),
    PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: secret,
  });
  const gateway = spawn(binary, [], { env: restEnv, stdio: ['ignore', output, output], windowsHide: true });
  fs.closeSync(output);
  let startupError;
  gateway.once('error', (error) => { startupError = error; });
  try {
    let ready = false;
    for (let i = 0; i < 50 && !ready; i++) {
      if (startupError) throw startupError;
      if (gateway.exitCode !== null) throw new Error('PostgREST terminó con código ' + gateway.exitCode + ': ' + fs.readFileSync(logPath, 'utf8'));
      try {
        ready = (await fetch(origin + '/transactions?select=id&limit=0', {
          headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(600),
        })).ok;
      } catch { /* The process is still starting. */ }
      if (!ready) await delay(200);
    }
    assert.ok(ready, 'PostgREST: ' + fs.readFileSync(logPath, 'utf8'));
    const supabase = createClient(origin, token, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        headers: { Authorization: 'Bearer ' + token },
        fetch: (input, init) => {
          const url = new URL(input.url || input);
          assert.equal(url.origin, origin);
          url.pathname = url.pathname.replace(/^\/rest\/v1/, '');
          return fetch(url, init);
        },
      },
    });
    const api = express();
    api.use(express.json());
    api.use((req, _res, next) => {
      req.user = { id: admin, name: 'Titular prueba' };
      req.householdId = home;
      req.membershipRole = 'owner';
      req.supabase = supabase;
      next();
    });
    makeRouterHandlers(api);
    api.use(errorHandler);
    const client = request(api);
    const recurring = await client.get('/household/recurring?year=2026&month=9').expect(200);
    assert.equal(recurring.body.recurring.find(({ id }) => id === rule)?.applied, true);
    const shared = await client.get('/transactions?visibility=shared').expect(200);
    assert.ok(shared.body.items.length > 0);
    const sharedTx = shared.body.items[0];
    await client.put('/transactions/' + sharedTx.id).send({
      type: 'gasto', amount: sharedTx.amount, description: 'Edición compartida', date: sharedTx.date,
      categoryId: sharedTx.categoryId, memberId: null, visibility: 'shared',
    }).expect(200);
    const income = { type: 'ingreso', visibility: 'personal', description: 'Ingreso API', date: '2026-12-02',
      amount: 20, paymentMethod: 'transfer', paymentEntity: 'Entidad sintética' };
    const created = await client.post('/transactions').send(income).expect(201);
    await client.put('/transactions/' + created.body.transaction.id).send({ ...income, amount: 21 }).expect(200);
    const scheduled = { entityName: 'Tarjeta API', description: 'Manual API', occurredOn: '2026-12-02',
      amount: 80, paymentMethod: 'credit_card', installmentCount: 2, firstInstallmentDueOn: '2026-12-20' };
    const manual = await client.post('/debts').send(scheduled).expect(201);
    assert.equal(manual.body.debt.installmentCount, 2);
    const paid = await client.post('/debts/card-payments').send({
      entityName: 'Tarjeta API', amount: 60, paidOn: '2026-12-02', paymentMethod: 'transfer',
    }).expect(201);
    assert.equal(paid.body.debts[0].paidAmountCents, 6000);
    const history = await client.get('/debts/' + manual.body.debt.id + '/payments').expect(200);
    assert.equal(history.body.payments.length, 1);
    console.log('PostgREST local y rutas HTTP de FINPRO verificados para ingresos, edición, recurrentes y abonos.');
  } finally {
    if (gateway.pid && gateway.exitCode === null && gateway.signalCode === null) {
      gateway.kill();
      await once(gateway, 'exit');
    }
  }
}

async function verify() {
  run('initdb', ['-D', cluster, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  const log = path.join(folder, 'postgres.log');
  const output = fs.openSync(path.join(folder, 'pg_ctl.log'), 'a');
  try {
    run('pg_ctl', ['-D', cluster, '-w', '-t', '25', '-l', log,
      '-o', '-h 127.0.0.1 -p ' + port, 'start'], { stdio: ['ignore', output, output] });
  } finally {
    fs.closeSync(output);
  }
  try {
    query(scaffold);
    const migrations = path.resolve(__dirname, '../migrations');
    const files = fs.readdirSync(migrations).filter((file) => file.endsWith('.sql')).sort();
    for (const file of files) query(fs.readFileSync(path.join(migrations, file), 'utf8'));
    console.log('Migraciones aplicadas en una instancia PostgreSQL local:', files.length);
    const date = '2026-12-02';
    const qDate = sqlArg(date);
    query(`insert into auth.users values
      ('${admin}','admin@example.test','{"full_name":"Titular prueba"}',now()),
      ('${member}','member@example.test','{"full_name":"Integrante prueba"}',now()),
      ('${outsider}','other@example.test','{"full_name":"Otro hogar prueba"}',now());`);
    const home = query('select household_id from public.household_members where user_id=' + sqlArg(admin));
    query(`update public.household_members set household_id='${home}',role='member' where user_id='${member}';`);
    const category = query(`select id from public.categories where household_id='${home}' and name='Otros';`);
    assert.ok(category);
    for (const method of ['cash', 'transfer']) {
      const entity = method === 'cash' ? null : 'Cuenta sintética';
      const created = query(`insert into public.incomes (amount_cents,description,occurred_on,payment_method,payment_entity)
        values (250,'Ingreso sintético',${qDate},${sqlArg(method)},${sqlArg(entity)}) returning payment_method;`, admin);
      assert.equal(created, method);
    }

    const plan = (parts) => sqlArg(JSON.stringify(parts.map((amountCents, index) =>
      ({ installmentNumber: index + 1, dueOn: index === 0 ? '2026-12-20' : '2027-01-20', amountCents }))));
    const writePurchase = (id, amount, parts, description = 'Compra planificada') =>
      `select public.save_personal_debt_purchase(${sqlArg(id)},${id ? "'gasto'" : 'null'},'gasto',${amount},
      ${sqlArg(description)},'',${qDate},null,'credit_card','Águila',true,null::smallint,${plan(parts)},null);`;
    assert.throws(() => query(writePurchase(null, 1, [0, 1]), admin), (error) => quietFailure(error, /Invalid installment total or entries/));
    assert.equal(query("select count(*) from public.expenses where description='Compra planificada';", admin), '0');
    const expense = query(writePurchase(null, 10000, [5000, 5000]), admin);
    const debt = query(`select debt_id from public.transactions where id='${expense}' and installment_count=2;`, admin);
    assert.ok(debt);
    const card = (amount, full = false, entity = 'águila') =>
      `select public.record_personal_card_payment(${sqlArg(entity)},${amount},${qDate},'cash','',${full});`;
    assert.equal(JSON.parse(query(card(8000), admin)).debts[0].paid_amount_cents, 8000);
    assert.equal(query(`select count(*) from public.personal_debt_payments where debt_id='${debt}';`, admin), '1');
    assert.throws(() => query(writePurchase(expense, 15000, [7500, 7500]), admin), (error) => quietFailure(error, /DEBT_HAS_PAYMENTS/));
    assert.equal(query(`select amount_cents from public.expenses where id='${expense}';`, admin), '10000');
    assert.equal(query(writePurchase(expense, 10000, [5000, 5000], 'Descripción editada'), admin), expense);
    assert.equal(query(`select count(*) from public.personal_debts where id='${debt}';`, member), '0');
    assert.equal(query(`select count(*) from public.personal_debt_payments where debt_id='${debt}';`, member), '0');

    const paymentId = query(`select id from public.personal_debt_payments where debt_id='${debt}';`, admin);
    query(card(1000), admin);
    query(`select public.delete_personal_debt_payment('${debt}','${paymentId}');`, admin);
    assert.equal(query(`select i.installment_number||':'||a.amount_cents
      from public.personal_debt_payment_allocations a join public.personal_debt_installments i on i.id=a.installment_id
      where i.debt_id='${debt}';`, admin), '1:1000');
    const manual = query(`select id from public.create_personal_manual_debt('Sin calendario','Sin fechas','credit_card',
      5000,${qDate},'',null::smallint,null,null);`, admin);
    assert.equal(JSON.parse(query(card(1000, false, 'Sin fechas'), admin)).debts[0].id, manual);
    const payments = await overlap(card(9000, true).slice(0, -1), card(9000, true), admin);
    assert.equal(payments.filter((result) => result.status === 'fulfilled').length, 1,
      payments.filter((result) => result.status === 'rejected').map((result) => result.reason.stderr).join('\n'));
    assert.ok(payments.some((result) => result.status === 'rejected' && quietFailure(result.reason, /DEBT_PAYMENT_EXCEEDS_BALANCE|DEBT_BALANCE_CHANGED/)));
    assert.equal(query(`select paid_amount_cents from public.personal_debts where id='${debt}';`, admin), '10000');
    console.log('Ingresos, escritura atómica, RLS de deudas, abono sin cuotas, reversiones y concurrencia verificados.');

    query(`update public.households set cutoff_day=15 where id='${home}';`);
    const rule = query(`insert into public.recurring_expenses(household_id,category_id,description,amount_cents,due_day)
      values ('${home}','${category}','Recurrente sintético',1500,10) returning id;`, admin);
    const apply = (period, due) => `select public.apply_recurring_expense('${home}','${rule}','${period}','${due}');`;
    assert.equal(JSON.parse(query(apply('2026-10-15','2026-11-10'),admin)).applied,true);
    assert.equal(JSON.parse(query(apply('2026-11-15','2026-12-10'),admin)).applied,true);
    assert.equal(JSON.parse(query(apply('2026-10-15','2026-11-10'),admin)).applied,false);
    assert.throws(() => query(apply('2026-12-15','2026-12-10'),admin), (error) => quietFailure(error, /Invalid recurring date/));
    const instances = await overlap(apply('2026-12-15','2027-01-10').slice(0, -1), apply('2026-12-15','2027-01-10'),admin);
    assert.ok(instances.every((item) => item.status === 'fulfilled'),
      instances.filter((item) => item.status === 'rejected').map((item) => item.reason.stderr).join('\n'));
    assert.equal(instances.filter((item) => JSON.parse(item.value).applied).length, 1);
    assert.equal(query(`select count(*) from public.recurring_expense_applications where recurring_id='${rule}';`,member),'3');
    assert.equal(query(`select count(*) from public.recurring_expense_applications where recurring_id='${rule}';`,outsider),'0');
    assert.equal(query(`select count(*) from public.audit_logs where user_id='${admin}' and target_id='${rule}' and action='recurring.apply';`),'3');
    query(`select public.record_audit_event('household.contributions.update','household','${home}');`,admin);
    assert.throws(() => query(`select public.record_audit_event('recurring.create','recurring_expense','${rule}');`,member),
      (error) => quietFailure(error, /Household manager required/));
    console.log('Recurrentes, fechas de corte, historial, RLS, concurrencia y auditoría verificados.');
    if (gatewayBinary) await verifyGateway(gatewayBinary, home, rule);
  } finally {
    run('pg_ctl', ['-D',cluster,'-w','-t','20','-m','fast','stop']);
  }
}

verify().catch((error) => { console.error(error); process.exitCode = 1; });
