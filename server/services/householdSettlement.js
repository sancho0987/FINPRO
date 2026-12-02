'use strict';

// Keep this calculation independent from Supabase so its cent-level invariants
// are testable and the API only has to provide the period's payers and expenses.
function allocateCents(totalCents, entries, mode = 'equal') {
  if (!entries.length || totalCents <= 0) return new Map(entries.map(({ userId }) => [userId, 0]));
  const ordered = [...entries].sort((a, b) => String(a.userId).localeCompare(String(b.userId)));
  const rawWeights = mode === 'custom' ? ordered.map(({ sharePct }) => Number(sharePct) || 0) : ordered.map(() => 1);
  const specified = rawWeights.reduce((sum, value) => sum + value, 0);
  // A partial custom plan gives its remainder to the participants without a
  // percentage. If every participant has one, normalize the declared weights.
  if (mode === 'custom' && specified < 100) {
    const missing = rawWeights.map((value, index) => value === 0 ? index : -1).filter((index) => index >= 0);
    const recipients = missing.length ? missing : rawWeights.map((_, index) => index);
    const extra = (100 - specified) / recipients.length;
    for (const index of recipients) rawWeights[index] += extra;
  }
  const weightTotal = rawWeights.reduce((sum, value) => sum + value, 0) || ordered.length;
  const drafts = ordered.map((entry, index) => {
    const exact = totalCents * rawWeights[index] / weightTotal;
    const cents = Math.floor(exact);
    return { id: entry.userId, cents, remainder: exact - cents };
  });
  let remaining = totalCents - drafts.reduce((sum, entry) => sum + entry.cents, 0);
  drafts.sort((a, b) => b.remainder - a.remainder || String(a.id).localeCompare(String(b.id)));
  for (let index = 0; remaining > 0; index = (index + 1) % drafts.length, remaining--) drafts[index].cents++;
  return new Map(drafts.map(({ id, cents }) => [id, cents]));
}

function suggestedTransfers(rows) {
  const debtors = rows.filter((row) => row.netCents < 0).map((row) => ({ ...row, remaining: -row.netCents }));
  const creditors = rows.filter((row) => row.netCents > 0).map((row) => ({ ...row, remaining: row.netCents }));
  const transfers = [];
  let debt = 0; let credit = 0;
  while (debt < debtors.length && credit < creditors.length) {
    const cents = Math.min(debtors[debt].remaining, creditors[credit].remaining);
    if (cents) transfers.push({ fromUserId: debtors[debt].userId, fromName: debtors[debt].name, toUserId: creditors[credit].userId, toName: creditors[credit].name, cents });
    debtors[debt].remaining -= cents; creditors[credit].remaining -= cents;
    if (!debtors[debt].remaining) debt++;
    if (!creditors[credit].remaining) credit++;
  }
  return transfers;
}

function calculateHouseholdSettlement(expenses, accounts, mode = 'equal') {
  const active = accounts.filter(({ active = true }) => active);
  const paid = new Map(active.map(({ userId }) => [userId, 0]));
  const totalExpensesCents = expenses.reduce((sum, row) => sum + Number(row.amount_cents || row.cents || 0), 0);
  for (const row of expenses) {
    const payer = row.created_by || row.authorId;
    if (paid.has(payer)) paid.set(payer, paid.get(payer) + Number(row.amount_cents || row.cents || 0));
  }
  // A historic payer who is no longer a household account is disclosed but is
  // not asked to settle again. The listed balances always close to zero.
  const settleableCents = [...paid.values()].reduce((sum, cents) => sum + cents, 0);
  const expected = allocateCents(settleableCents, active, mode);
  const members = active.map((account) => {
    const paidCents = paid.get(account.userId) || 0;
    const expectedCents = expected.get(account.userId) || 0;
    return { userId: account.userId, name: account.name, avatar: account.avatar || {}, sharePct: account.sharePct ?? null,
      paidCents, expectedCents, netCents: paidCents - expectedCents };
  });
  return { mode, totalExpensesCents, settleableCents, unattributedCents: totalExpensesCents - settleableCents,
    members, transfers: suggestedTransfers(members) };
}

module.exports = { allocateCents, calculateHouseholdSettlement };
