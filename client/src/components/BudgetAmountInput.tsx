import type { InputHTMLAttributes } from 'react';

export const parseBudgetAmount = (value: FormDataEntryValue | number | null | undefined) =>
  typeof value === 'number' ? value : Number(String(value ?? '').replace(/\./g, '').replace(',', '.'));

const format = (value: string) => {
  const [integer, ...decimals] = value.replace(/[^\d,]/g, '').split(',');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return decimals.length ? `${grouped},${decimals.join('').slice(0, 2)}` : grouped;
};

export function BudgetAmountInput({ defaultValue = 0, onChange, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'defaultValue'> & { defaultValue?: number | string }) {
  return <input {...props} type="text" inputMode="decimal" pattern="[0-9]{1,3}([.][0-9]{3})*(,[0-9]{1,2})?" defaultValue={format(String(defaultValue).replace('.', ','))}
    onChange={(event) => {
      const input = event.currentTarget;
      const cursor = input.selectionStart ?? input.value.length;
      const prefix = format(input.value.slice(0, cursor));
      input.value = format(input.value);
      input.setSelectionRange(prefix.length, prefix.length);
      onChange?.(event);
    }} />;
}
