'use strict';
const { validate } = require('../middleware/validate');
const S = require('../validators/schemas');
const { debtNotFound, paymentNotFound, debtDto, paymentDto, installmentDto, scheduleDto, listDebts, sortEntities } = require('../services/debts');

function registerDebtRoutes(router, storeFor, idSchema) {
  const parseId = (value, missing) => {
    const parsed = idSchema.safeParse(value);
    if (!parsed.success) throw missing();
    return parsed.data;
  };
  const debtId = (req) => parseId(req.params.id, debtNotFound);

  router.get('/debts', validate('query', S.debtQuery), async (req, res) => {
    const store = storeFor(req);
    const [rows, schedules, installments] = await Promise.all([store.list(), store.schedules(), store.installments()]);
    res.json(listDebts(rows, req.valid.query, schedules, installments));
  });
  router.get('/debts/schedules', async (req, res) => {
    res.json({ schedules: (await storeFor(req).schedules()).map(scheduleDto) });
  });
  router.put('/debts/schedules', validate('body', S.paymentSchedule), async (req, res) => {
    res.json({ schedule: scheduleDto(await storeFor(req).saveSchedule(req.valid.body)) });
  });
  router.delete('/debts/schedules/:entityName', validate('query', S.scheduleRemoval), async (req, res) => {
    await storeFor(req).removeSchedule(req.params.entityName, req.valid.query.paymentMethod);
    res.json({ ok: true });
  });
  router.get('/debts/entities', async (req, res) => {
    res.json({ entities: sortEntities(await storeFor(req).entities()) });
  });
  router.post('/debts', validate('body', S.debt), async (req, res) => {
    res.status(201).json({ debt: debtDto(await storeFor(req).create(req.valid.body)) });
  });
  router.patch('/debts/:id', validate('body', S.debtPaymentDay), async (req, res) => {
    res.json({ debt: debtDto(await storeFor(req).updatePaymentDay(debtId(req), req.valid.body.paymentDay)) });
  });
  router.get('/debts/:id/payments', async (req, res) => {
    const payments = await storeFor(req).payments(debtId(req));
    res.json({ payments: payments.map(paymentDto) });
  });
  router.get('/debts/:id/installments', async (req, res) => {
    res.json({ installments: (await storeFor(req).installmentCalendar(debtId(req))).map(installmentDto) });
  });
  router.post('/debts/card-payments', validate('body', S.cardPayment), async (req, res) => {
    res.status(201).json({ debts: (await storeFor(req).recordCardPayment(req.valid.body)).map(debtDto) });
  });
  router.post('/debts/:id/payments', validate('body', S.debtPayment), async (req, res) => {
    res.status(201).json({ debt: debtDto(await storeFor(req).recordPayment(debtId(req), req.valid.body)) });
  });
  router.delete('/debts/:id/payments/:paymentId', async (req, res) => {
    const id = debtId(req);
    const paymentId = parseId(req.params.paymentId, paymentNotFound);
    res.json({ debt: debtDto(await storeFor(req).removePayment(id, paymentId)) });
  });
  router.delete('/debts/:id', async (req, res) => {
    await storeFor(req).remove(debtId(req));
    res.json({ ok: true });
  });
}

module.exports = { registerDebtRoutes };
