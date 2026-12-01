'use strict';
const { fromCents } = require('../utils/money');
const { addDays } = require('../utils/period');
const { personalCategory } = require('../../public/js/personal-categories.mjs');

const defaults = {
  currency: 'COP', cutoffDay: 1, alertPct: 80, monthlyBudget: 0, antLimit: 30000, categoryBudgets: [],
};

function isPersonalAnt(row, antLimitCents, cents = row.amount_cents) {
  return row.type === 'gasto' && (personalCategory(row.personal_category).isAnt
    || (antLimitCents > 0 && cents < antLimitCents));
}

function personalSummary(period, today, rows, settings) {
  const categories = new Map(settings.categoryBudgets.map(({ name, budget }) => [
    name, { ...personalCategory(name), budget, spent: 0, income: 0, count: 0 },
  ]));
  const end = today >= period.from && today <= period.to ? today : period.to;
  const start = addDays(end, -13);
  const daily = new Map();
  const antLimitCents = Math.round(settings.antLimit * 100);
  let spent = 0;
  let income = 0;
  let ant = 0;
  let antCount = 0;
  for (const row of rows) {
    const name = row.personal_category || '';
    const category = categories.get(name) || { ...personalCategory(name), budget: 0, spent: 0, income: 0, count: 0 };
    const cents = Number(row.amount_cents);
    category.count++;
    if (row.type === 'ingreso') {
      income += cents;
      category.income += cents;
    } else {
      spent += cents;
      category.spent += cents;
      if (isPersonalAnt(row, antLimitCents, cents)) {
        ant += cents;
        antCount++;
      }
      if (row.date >= start && row.date <= end) daily.set(row.date, (daily.get(row.date) || 0) + cents);
    }
    categories.set(name, category);
  }

  const categoryBudgetCents = settings.categoryBudgets.reduce((sum, { budget }) => sum + Math.round(budget * 100), 0);
  const budgetCents = Math.round(settings.monthlyBudget * 100) || categoryBudgetCents;
  return {
    period, settings, budgetTotal: fromCents(budgetCents), monthlyBudget: settings.monthlyBudget,
    categoryBudgetTotal: fromCents(categoryBudgetCents),
    spent: fromCents(spent), income: fromCents(income), balance: fromCents(income - spent),
    available: budgetCents ? fromCents(budgetCents - spent) : null,
    pct: budgetCents ? Math.round(spent / budgetCents * 100) : null,
    txCount: rows.length, antTotal: fromCents(ant), antCount,
    byCategory: [...categories.values()].map((row) => ({ ...row, spent: fromCents(row.spent), income: fromCents(row.income) })),
    daily: Array.from({ length: 14 }, (_, index) => {
      const date = addDays(start, index);
      return { date, amount: fromCents(daily.get(date)) };
    }),
  };
}

module.exports = { defaults, personalSummary, isPersonalAnt, personalCategory };
