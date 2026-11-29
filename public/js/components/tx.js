import { html, raw, money, fmtDate } from '../utils.js';
import { avatarMarkup } from './avatar.js';

export const antPill = html`<span class="pill" title="Gasto hormiga: compra pequeña o de una categoría hormiga">🐜 hormiga</span>`;

export function txRow(t) {
  const sub = [t.category?.name, t.member?.name, fmtDate(t.date), t.authorName && `Registrado por ${t.authorName}`].filter(Boolean).join(' · ');
  const content = html`<span class="tx-ico" style="--c:${t.category?.color || '#64748b'}">${t.category?.emoji}</span>
    <span class="tx-body"><span class="tx-title"><span class="tx-text">${t.description}</span>${t.isAnt ? antPill : ''}</span><span class="tx-sub">${t.member ? avatarMarkup(t.member.avatar, { size: 20, label: `Avatar de ${t.member.name}`, background: t.member.color }) : ''}${sub}</span></span>
    <span class="amt ${t.type === 'ingreso' ? 'pos' : 'neg'}">${t.type === 'ingreso' ? '+' : '−'}${money(t.amount)}</span>`;
  return t.canEdit === false ? html`<div class="tx">${content}</div>`
    : html`<button class="tx" type="button" data-edit-tx="${t.id}" aria-label="Editar ${t.description}">${content}</button>`;
}

// Estado de uso de presupuesto
export function budgetStatus(spent, budget, alertPct) {
  if (!budget) return { key: 'none', label: 'Sin presupuesto', cls: 'info', pct: null };
  const pct = Math.round((spent / budget) * 100);
  if (pct >= 100) return { key: 'over', label: 'Excedido', cls: 'bad', pct };
  if (pct >= alertPct) return { key: 'warn', label: 'En alerta', cls: 'warn', pct };
  return spent > 0 ? { key: 'ok', label: 'Dentro del límite', cls: 'ok', pct } : { key: 'idle', label: 'Sin uso', cls: '', pct };
}

export const periodQuery = (app) => ({ year: app.period.year, month: app.period.month });
export { raw };
