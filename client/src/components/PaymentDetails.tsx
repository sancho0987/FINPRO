import { useId } from 'react';
import { api } from '../api';
import { useApi } from '../hooks/useApi';
import type { DebtMethod, DebtPaymentMethod, PaymentMethod, PaymentSchedule, Transaction } from '../types';

export const paymentLabels: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia bancaria',
  credit: 'Crédito',
  credit_card: 'Tarjeta de crédito',
};
export const debtMethods: DebtMethod[] = ['credit', 'credit_card'];
export const debtPaymentMethods: DebtPaymentMethod[] = ['cash', 'transfer'];
const legacyNetworks = new Set(['visa', 'mastercard']);
const sharedDebtEntities = ['Bancolombia', 'Nequi', 'Daviplata', 'Nu', 'Davivienda', 'Banco de Bogotá', 'Sistecrédito', 'Addi',
  'Banco Falabella', 'BBVA Colombia', 'Banco de Occidente', 'Banco Caja Social'];
const cardOnlyEntities = ['RappiCard'];

export function paymentEntityOptions(method: PaymentMethod, known: string[] = [], selected = '') {
  const base = method === 'credit_card' ? [...sharedDebtEntities, ...cardOnlyEntities] : sharedDebtEntities;
  const allowedKnown = known.filter((name) => {
    const key = name.trim().toLocaleLowerCase('es');
    return !legacyNetworks.has(key) && !(key === 'rappicard' && method !== 'credit_card');
  });
  const selectedLegacy = selected && !base.some((name) => name.localeCompare(selected, 'es', { sensitivity: 'accent' }) === 0)
    ? [selected] : [];
  const options = new Map([...base, ...allowedKnown, ...selectedLegacy].map((name) => [name.toLocaleLowerCase('es'), name]));
  return [...options.values()].sort((a, b) => a.localeCompare(b, 'es'));
}

export function usePaymentEntities(enabled = true) {
  const request = useApi((signal) => enabled
    ? api.get<{ entities: string[] }>('/api/debts/entities', undefined, { signal })
    : Promise.resolve({ entities: [] }), [enabled]);
  return request.data?.entities ?? [];
}

export function usePaymentSchedules(enabled = true) {
  const request = useApi((signal) => enabled
    ? api.get<{ schedules: PaymentSchedule[] }>('/api/debts/schedules', undefined, { signal })
    : Promise.resolve({ schedules: [] }), [enabled]);
  return request.data?.schedules ?? [];
}

export function PaymentEntityField({ entities, value, onChange, paymentMethod = 'transfer' }: {
  entities: string[]; value?: string; onChange?: (value: string) => void; paymentMethod?: PaymentMethod;
}) {
  const id = useId();
  const options = paymentEntityOptions(paymentMethod, entities, value);
  return <div className="field">
    <label htmlFor={id}>Entidad</label>
    <input className="input" id={id} name="entityName" list={`${id}-list`} maxLength={80} required
      placeholder="Ej. Nequi" value={value} onChange={onChange ? (event) => onChange(event.target.value) : undefined} />
    <datalist id={`${id}-list`}>{options.map((name) => <option key={name} value={name} />)}</datalist>
  </div>;
}

export function PaymentPill({ transaction }: { transaction: Transaction }) {
  if (transaction.visibility === 'shared' || !transaction.paymentMethod) return null;
  return <span className="pill payment-pill">{paymentLabels[transaction.paymentMethod]}
    {transaction.paymentEntity && ` · ${transaction.paymentEntity}`}</span>;
}
