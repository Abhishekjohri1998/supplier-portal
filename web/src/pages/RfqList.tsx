import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, type Me, type Part, type RfqRow, type Supplier, useAction } from '../api';
import { Button, Dialog, Empty, formatDate, Loaded, Problem, Status, TimeLeft } from '../ui';

export function RfqList({ me }: { me: Me }) {
  const rfqs = useQuery({ queryKey: ['rfqs'], queryFn: () => api<RfqRow[]>('/staff/rfqs') });
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="head">
        <h1>Requests for quotation</h1>
        {me.role === 'buyer' && <Button tone="primary" onClick={() => setCreating(true)}>New RFQ</Button>}
      </div>
      <Loaded query={rfqs}>
        {(rows) => rows.length === 0 ? <Empty>No RFQs yet. {me.role === 'buyer' ? 'Create the first one with New RFQ.' : 'The buyer creates them.'}</Empty> : (
          <table className="list">
            <thead><tr><th>RFQ</th><th>Status</th><th>Suppliers</th><th>Quotes</th><th>Deadline</th><th><span className="sr">Next step</span></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id}>
                  <td><Link to={`/rfqs/${r._id}`}>{r.code}</Link><div className="muted">{r.title} · {r.partNumber}</div></td>
                  <td><Status value={r.status} />{r.escalatedAt && (r.status === 'pending_approval' || r.status === 'award_pending') && <> <Status value="failed" label="Overdue" /></>}</td>
                  <td>{r.bidList.map((b) => b.name).join(', ') || '–'}</td>
                  <td>{r.sentAt ? `${r.quotesReceived} of ${r.bidList.length}` : '–'}</td>
                  <td>{r.deadline ? <>{formatDate(r.deadline)}<div>{r.status === 'sent' && <TimeLeft deadline={r.deadline} />}</div></> : `${r.responseDays} days once sent`}</td>
                  <td className="right"><NextStep rfq={r} me={me} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loaded>
      {creating && <NewRfq onClose={() => setCreating(false)} />}
    </>
  );
}

/** The one thing this person can do next, without opening the RFQ. It keeps routine work to a few clicks. */
export function NextStep({ rfq, me }: { rfq: RfqRow; me: Me }) {
  const step = useAction((action: string) => api(`/staff/rfqs/${rfq._id}/${action}`, { method: 'POST' }));
  const offer = me.role === 'manager'
    ? rfq.status === 'pending_approval' ? ['approve', 'Approve bid list'] : null
    : rfq.status === 'draft' ? ['submit', 'Send for approval'] : rfq.status === 'approved' ? ['send', 'Send to suppliers'] : null;
  if (!offer) return null;
  return <><Button tone="primary" busy={step.isPending} onClick={() => step.mutate(offer[0]!)}>{offer[1]}</Button><Problem error={step.error} /></>;
}

function NewRfq({ onClose }: { onClose: () => void }) {
  const parts = useQuery({ queryKey: ['parts'], queryFn: () => api<Part[]>('/staff/parts') });
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Supplier[]>('/staff/suppliers') });
  return (
    <Dialog title="New RFQ" onClose={onClose}>
      <Loaded query={parts}>{(p) => <Loaded query={suppliers}>{(s) => <NewRfqForm parts={p} suppliers={s} onClose={onClose} />}</Loaded>}</Loaded>
    </Dialog>
  );
}

function NewRfqForm({ parts, suppliers, onClose }: { parts: Part[]; suppliers: Supplier[]; onClose: () => void }) {
  const [partId, setPartId] = useState(parts[0]?._id ?? '');
  const [quantity, setQuantity] = useState(10_000);
  const [currency, setCurrency] = useState('EUR');
  const [responseDays, setDays] = useState(21);
  // Everyone who may be invited starts ticked, so the usual case needs no extra clicks.
  const [chosen, setChosen] = useState(() => new Set(suppliers.filter((s) => s.eligible).map((s) => s._id)));
  const create = useAction((submit: boolean) => api('/staff/rfqs', { body: { partId, quantity, currency, responseDays, supplierIds: [...chosen], submit } }), { onSuccess: onClose });
  const part = parts.find((p) => p._id === partId);
  return (
    <form onSubmit={(e) => { e.preventDefault(); create.mutate(true); }}>
      <label>Part<select value={partId} onChange={(e) => setPartId(e.target.value)}>{parts.map((p) => <option key={p._id} value={p._id}>{p.partNumber} · {p.name}</option>)}</select></label>
      <p className="muted">{part?.items.map((i) => i.name).join(', ')}</p>
      <div className="row">
        <label>Quantity per year<input type="number" min={1} required value={quantity} onChange={(e) => setQuantity(e.target.valueAsNumber)} /></label>
        <label>Currency<select value={currency} onChange={(e) => setCurrency(e.target.value)}>{['EUR', 'USD', 'INR', 'JPY'].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Days to respond<input type="number" min={1} max={90} required value={responseDays} onChange={(e) => setDays(e.target.valueAsNumber)} /></label>
      </div>
      <SupplierPicker suppliers={suppliers} chosen={chosen} onChange={setChosen} />
      <Problem error={create.error} />
      <footer>
        <Button busy={create.isPending} onClick={() => create.mutate(false)}>Save as draft</Button>
        <Button type="submit" tone="primary" busy={create.isPending} disabled={!chosen.size}>Send for approval</Button>
      </footer>
    </form>
  );
}

export function SupplierPicker({ suppliers, chosen, onChange }: { suppliers: Supplier[]; chosen: Set<string>; onChange: (next: Set<string>) => void }) {
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    onChange(next);
  };
  return (
    <fieldset>
      <legend>Bid list</legend>
      {suppliers.map((s) => (
        <label key={s._id} className={`pick ${s.eligible ? '' : 'off'}`}>
          <input type="checkbox" checked={chosen.has(s._id)} disabled={!s.eligible} onChange={() => toggle(s._id)} />
          <span>{s.name} <span className="muted">{s.country}</span></span><Status value={s.state} label={s.state === 'approved' ? 'Approved' : undefined} />
        </label>
      ))}
      <p className="muted">Only Approved and Active suppliers can be invited.</p>
    </fieldset>
  );
}
