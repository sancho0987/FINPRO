export function InstallmentSelect({ method, value, onChange, historicalCount }: {
  method: 'credit' | 'credit_card'; value: number; onChange: (value: number) => void; historicalCount?: number;
}) {
  const maximum = method === 'credit_card' ? 36 : 48;
  return <label className="field">Número de cuotas
    <select className="select" name="installmentCount" value={value} onChange={(event) => onChange(Number(event.target.value))}>
      {Array.from({ length: maximum }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} {index === 0 ? 'cuota' : 'cuotas'}</option>)}
      {historicalCount && historicalCount > maximum && value === historicalCount && <option value={historicalCount}>{historicalCount} cuotas (registradas anteriormente)</option>}
    </select>
  </label>;
}
