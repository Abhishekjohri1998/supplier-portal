import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, type Me, type Part, type Quote, type Rfq, type Supplier, useAction } from '../api';
import { Button, Dialog, Empty, formatCount, formatDate, formatPrice, Loaded, Problem, Status, TimeLeft } from '../ui';
import { PartReview } from '../viewer/PartReview';
import { Comparison, currentVersion, valueOf } from './Comparison';
import { NextStep, SupplierPicker } from './RfqList';

export function RfqPage({ me }: { me: Me }) {
  const id = useParams().id!;
  const rfq = useQuery({ queryKey: ['rfq', id], queryFn: () => api<Rfq>(`/staff/rfqs/${id}`) });
  const quotes = useQuery({ queryKey: ['quotes', id], queryFn: () => api<Quote[]>(`/staff/rfqs/${id}/quotes`) });
  return (
    <Loaded query={rfq}>
      {(r) => (
        <>
          <p><Link to="/">← All RFQs</Link></p>
          <div className="head"><h1>{r.code} <span className="muted">{r.title}</span></h1><Status value={r.status} /><span className="grow" /><NextStep rfq={r} me={me} /></div>
          <Facts rfq={r} />
          <BidList rfq={r} me={me} />
          {r.sentAt && (
            <Loaded query={quotes}>
              {(q) => (
                <>
                  <section><h2>Compare quotes</h2><Comparison rfq={r} quotes={q} me={me} /></section>
                  <AwardSection rfq={r} quotes={q} me={me} />
                </>
              )}
            </Loaded>
          )}
          {r.sentAt && <PartSection rfq={r} />}
        </>
      )}
    </Loaded>
  );
}

function Facts({ rfq }: { rfq: Rfq }) {
  return (
    <dl className="facts">
      <div><dt>Part</dt><dd>{rfq.partNumber}</dd></div>
      <div><dt>Quantity per year</dt><dd>{formatCount(rfq.quantity)}</dd></div>
      <div><dt>Deadline</dt><dd>{rfq.deadline ? <>{formatDate(rfq.deadline)} {rfq.status === 'sent' && <TimeLeft deadline={rfq.deadline} />}</> : `${rfq.responseDays} days after sending`}</dd></div>
      <div><dt>Created by</dt><dd>{rfq.createdBy.name}</dd></div>
      <div><dt>Bid list approved by</dt><dd>{rfq.approvedBy?.name ?? '–'}</dd></div>
      {rfq.reminderSentAt && <div><dt>Reminder sent</dt><dd>{formatDate(rfq.reminderSentAt)}</dd></div>}
    </dl>
  );
}

function BidList({ rfq, me }: { rfq: Rfq; me: Me }) {
  const [editing, setEditing] = useState(false);
  const canEdit = me.role === 'buyer' && (rfq.status === 'draft' || rfq.status === 'approved');
  return (
    <section>
      <h2>Bid list</h2>
      {rfq.status === 'draft' && rfq.rejectionReason !== null && <p className="problem">The manager sent this back{rfq.rejectionReason ? `: ${rfq.rejectionReason}` : '.'}</p>}
      <p>{rfq.bidList.map((b) => b.name).join(', ') || 'No suppliers yet.'} {canEdit && <Button tone="link" onClick={() => setEditing(true)}>Change</Button>}</p>
      {rfq.status === 'pending_approval' && <p className="muted">Approval is due by {formatDate(rfq.approvalDueAt)}.{rfq.escalatedAt && ' It is overdue and has been escalated.'}</p>}
      {me.role === 'manager' && rfq.status === 'pending_approval' && <SendBack path={`/staff/rfqs/${rfq._id}/reject`} />}
      {editing && <EditBidList rfq={rfq} onClose={() => setEditing(false)} />}
    </section>
  );
}

function SendBack({ path }: { path: string }) {
  const [reason, setReason] = useState('');
  const send = useAction(() => api(path, { body: { reason } }));
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
      <label className="grow">Reason for sending back<input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <Button type="submit" busy={send.isPending}>Send back</Button><Problem error={send.error} />
    </form>
  );
}

function EditBidList({ rfq, onClose }: { rfq: Rfq; onClose: () => void }) {
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Supplier[]>('/staff/suppliers') });
  const [chosen, setChosen] = useState(() => new Set(rfq.bidList.map((b) => b.supplierId)));
  const save = useAction(() => api(`/staff/rfqs/${rfq._id}/bid-list`, { method: 'PUT', body: { supplierIds: [...chosen] } }), { onSuccess: onClose });
  return (
    <Dialog title="Change bid list" onClose={onClose}>
      {rfq.status === 'approved' && <p className="why">This list was already approved. Changing it means the manager has to approve it again.</p>}
      <Loaded query={suppliers}>{(s) => <SupplierPicker suppliers={s} chosen={chosen} onChange={setChosen} />}</Loaded>
      <Problem error={save.error} />
      <footer><Button tone="primary" busy={save.isPending} onClick={() => save.mutate()}>Save</Button></footer>
    </Dialog>
  );
}

function AwardSection({ rfq, quotes, me }: { rfq: Rfq; quotes: Quote[]; me: Me }) {
  const decide = useAction((action: 'approve' | 'reject') => api(`/staff/rfqs/${rfq._id}/award/${action}`, { method: 'POST' }));
  if (rfq.status === 'sent') return null;
  return (
    <section>
      <h2>Award</h2>
      {rfq.award && (
        <>
          <ul>{rfq.award.splits.map((s) => <li key={s.supplierId}><b>{s.share}%</b> {s.name}</li>)}</ul>
          <p>{rfq.award.reason && `“${rfq.award.reason}” `}<span className="muted">Recommended by {rfq.award.recommendedBy.name}{rfq.award.decidedBy && `, approved by ${rfq.award.decidedBy.name}`}</span></p>
        </>
      )}
      {rfq.status === 'award_pending' && (me.role === 'manager'
        ? <div className="row"><Button tone="primary" busy={decide.isPending} onClick={() => decide.mutate('approve')}>Approve award</Button><Button busy={decide.isPending} onClick={() => decide.mutate('reject')}>Send back</Button></div>
        : <p className="muted">Waiting for the manager.</p>)}
      <Problem error={decide.error} />
      {rfq.status === 'closed' && (me.role === 'buyer' ? <Recommend rfq={rfq} quotes={quotes} /> : <p className="muted">The buyer has not recommended a winner yet.</p>)}
    </section>
  );
}

function Recommend({ rfq, quotes }: { rfq: Rfq; quotes: Quote[] }) {
  const options = rfq.bidList.flatMap((b) => {
    const latest = currentVersion(quotes.filter((q) => q.supplierId === b.supplierId));
    if (latest?.status !== 'confirmed') return [];
    return [{ ...b, total: latest.lines.reduce((sum, l) => sum + (valueOf(l.cells.total) ?? 0), 0) }];
  }).sort((a, b) => a.total - b.total);
  const [typed, setTyped] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const shares = options.map((o, i) => typed[o.supplierId] ?? (i === 0 && !Object.keys(typed).length ? 100 : 0)); // the lowest price starts with everything
  const sum = shares.reduce((a, b) => a + (b || 0), 0);
  const send = useAction(() => api(`/staff/rfqs/${rfq._id}/award`, { body: { reason, splits: options.map((o, i) => ({ supplierId: o.supplierId, share: shares[i]! })).filter((s) => s.share > 0) } }));
  if (!options.length) return <Empty>Confirm at least one quote above. Then you can recommend a winner here.</Empty>;
  return (
    <form onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
      <table className="list narrow">
        <thead><tr><th>Supplier</th><th>Price per set, {rfq.currency}</th><th>Share of business</th></tr></thead>
        <tbody>
          {options.map((o, i) => (
            <tr key={o.supplierId}><td>{o.name}</td><td>{formatPrice(o.total)}</td>
              <td><label><span className="sr">Share for {o.name}</span><input type="number" min={0} max={100} value={shares[i]} onChange={(e) => setTyped({ ...Object.fromEntries(options.map((x, k) => [x.supplierId, shares[k]!])), [o.supplierId]: e.target.valueAsNumber || 0 })} /> %</label></td></tr>
          ))}
        </tbody>
      </table>
      <label>Reason<input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this choice" /></label>
      {sum !== 100 && <p className="why">Shares add up to {sum}%. They must add up to 100%.</p>}
      <Problem error={send.error} />
      <Button type="submit" tone="primary" busy={send.isPending} disabled={sum !== 100}>Send award for approval</Button>
    </form>
  );
}

/** One supplier's thread at a time, so the buyer cannot answer the wrong one by accident. */
function PartSection({ rfq }: { rfq: Rfq }) {
  const [supplierId, setSupplier] = useState(rfq.bidList[0]!.supplierId);
  const parts = useQuery({ queryKey: ['parts'], queryFn: () => api<Part[]>('/staff/parts') });
  return (
    <section>
      <h2>3D part</h2>
      <div className="tabs" role="group" aria-label="Comment thread">
        {rfq.bidList.map((b) => <button key={b.supplierId} type="button" aria-pressed={b.supplierId === supplierId} onClick={() => setSupplier(b.supplierId)}>{b.name}</button>)}
        <span className="muted small">Each supplier sees only its own comments.</span>
      </div>
      <PartReview rfqId={rfq._id} threadKey={supplierId} commentsPath={`/staff/rfqs/${rfq._id}/suppliers/${supplierId}/comments`} modelUrl={`/api/staff/parts/${rfq.partId}/model`} canComment attribution={parts.data?.find((p) => p._id === rfq.partId)?.model.attribution} />
    </section>
  );
}
