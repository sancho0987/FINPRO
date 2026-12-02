import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { money } from '../lib';
import type { HouseholdSettlement } from '../types';
import { Dialog } from './Dialog';

export function HouseholdSettlementPanel({ settlement, currency, canEdit, onSaved }: {
  settlement: HouseholdSettlement; currency: string; canEdit: boolean; onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      await api.put('/api/household/contributions', {
        mode: form.get('mode'),
        shares: settlement.members.map((member) => ({ userId: member.userId, sharePct: Number(form.get(`share-${member.userId}`) || 0) })),
      });
      await onSaved(); setEditing(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo guardar el reparto.'); }
    finally { setBusy(false); }
  };
  return <>
    <section className="panel household-settlement" aria-label="Balance del hogar">
      <div className="panel-head"><div><h2>Balance del hogar</h2><p className="sub">Aportes calculados sobre gastos compartidos registrados en el período.</p></div>
        {canEdit && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setError(''); setEditing(true); }}>Configurar reparto</button>}</div>
      {settlement.members.length ? <>
        <div className="settlement-list">{settlement.members.map((member) => <div className="settlement-member" key={member.userId}><b>{member.name}</b>
          <span>Pagó <strong>{money(member.paid, currency)}</strong></span><span>Le corresponde <strong>{money(member.expected, currency)}</strong></span>
          <em className={member.net >= 0 ? 'pill pos' : 'pill neg'}>{member.net >= 0 ? `A favor +${money(member.net, currency)}` : `Por aportar −${money(Math.abs(member.net), currency)}`}</em>
        </div>)}</div>
        <div className="settlement-summary"><b>Para quedar al día…</b>{settlement.transfers.length
          ? <ul>{settlement.transfers.map((transfer) => <li key={`${transfer.fromUserId}-${transfer.toUserId}`}>{transfer.fromName} → {transfer.toName}: <strong>{money(transfer.amount, currency)}</strong></li>)}</ul>
          : <span>no hay transferencias pendientes.</span>}
          {settlement.unattributed > 0 && <p className="sub">{money(settlement.unattributed, currency)} corresponde a pagos históricos sin una cuenta activa para liquidar.</p>}</div>
      </> : <p className="sub">Cuando haya integrantes con cuenta activa, aquí verás sus aportes y la liquidación sugerida.</p>}
    </section>
    {editing && <Dialog title="Reparto de aportes" busy={busy} onClose={() => setEditing(false)}><form onSubmit={(event) => void save(event)}>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="field"><label htmlFor="contribution-mode">Modo de reparto</label><select className="select" id="contribution-mode" name="mode" defaultValue={settlement.mode}><option value="equal">Partes iguales</option><option value="custom">Porcentaje personalizado</option></select></div>
      <p className="msg">En porcentaje personalizado, los porcentajes sin definir comparten equitativamente el saldo hasta 100%.</p>
      <div className="stack">{settlement.members.map((member) => <label className="field" key={member.userId}>{member.name}<input className="input mono" name={`share-${member.userId}`} type="number" min="0" max="100" step="0.01" defaultValue={member.sharePct ?? 0} /></label>)}</div>
      <div className="actions modal-actions"><button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setEditing(false)}>Cancelar</button><button className="btn btn-primary" disabled={busy}>Guardar reparto</button></div>
    </form></Dialog>}
  </>;
}
