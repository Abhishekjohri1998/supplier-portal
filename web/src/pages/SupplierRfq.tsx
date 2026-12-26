import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, COST_FIELDS, type Invitation, type OwnQuote, useAction } from '../api';
import { Button, Empty, formatCount, formatDate, formatPrice, formatSize, Loaded, Problem, Status, TimeLeft, usePortalNow } from '../ui';
import { PartReview } from '../viewer/PartReview';
import { fieldName } from './Comparison';
import { invitationLabel, useCompany } from './SupplierHome';

export function SupplierRfq() {
  const id = useParams().id!;
  const rfq = useQuery({ queryKey: ['rfq', id], queryFn: () => api<Invitation>(`/supplier/rfqs/${id}`) });
  const quotes = useQuery({ queryKey: ['quotes', id], queryFn: () => api<OwnQuote[]>(`/supplier/rfqs/${id}/quotes`) });
  const company = useCompany();
  const now = usePortalNow();
  return (
    <Loaded query={rfq}>
      {(r) => {
        const open = r.status === 'sent' && !!now && now < new Date(r.deadline);
        const canQuote = company.data?.canQuote ?? false;
        return (
          <>
            <p><Link to="/">← All invitations</Link></p>
            <div className="head"><h1>{r.code} <span className="muted">{r.title}</span></h1><Status value={r.status === 'awarded' && !r.yourShare ? 'closed' : r.status} label={invitationLabel(r)} /></div>
            <dl className="facts">
              <div><dt>Part</dt><dd>{r.partNumber}</dd></div><div><dt>Items to price</dt><dd>{r.items.map((i) => i.name).join(', ')}</dd></div>
              <div><dt>Quantity per year</dt><dd>{formatCount(r.quantity)}</dd></div><div><dt>Currency</dt><dd>{r.currency}</dd></div>
              <div><dt>Deadline</dt><dd>{formatDate(r.deadline)} {open && <TimeLeft deadline={r.deadline} />}</dd></div>
            </dl>
            <section>
              <h2>Your quote</h2>
              {open && canQuote ? <Upload rfqId={id} revision={r.quoteCount > 0} /> : <p className="muted">{canQuote ? 'The deadline has passed, so this RFQ no longer accepts quotes.' : 'Your company cannot submit quotes at the moment. Please contact the buyer.'}</p>}
              <Loaded query={quotes}>{(q) => q.length ? <ol className="versions">{q.map((v, i) => <Version key={v.id} quote={v} newest={i === 0} canReplace={open && canQuote} />)}</ol> : <Empty>You have not sent a quote yet.</Empty>}</Loaded>
            </section>
            <section><h2>3D part</h2><PartReview rfqId={id} threadKey="own" commentsPath={`/supplier/rfqs/${id}/comments`} modelUrl={`/api/supplier/rfqs/${id}/model`} canComment={canQuote} attribution="Model: “Car Concept”, Khronos glTF Sample Assets, CC BY 4.0." /></section>
          </>
        );
      }}
    </Loaded>
  );
}

function Upload({ rfqId, revision }: { rfqId: string; revision: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const send = useAction((file: File) => {
    const body = new FormData();
    body.set('file', file);
    return api(`/supplier/rfqs/${rfqId}/quotes`, { body });
  }, { onSettled: () => { if (input.current) input.current.value = ''; } });
  return (
    <div className="upload">
      <p>Fill in the <a href={`/api/supplier/rfqs/${rfqId}/template`}>cost breakdown template</a> and upload it. {revision && 'A new upload becomes your next version; earlier versions are kept.'}</p>
      <input ref={input} type="file" accept=".xlsx" hidden aria-label="Cost breakdown workbook" onChange={(e) => { const file = e.target.files?.[0]; if (file) { setName(file.name); send.mutate(file); } }} />
      <Button tone="primary" busy={send.isPending} onClick={() => input.current?.click()}>{send.isPending ? `Uploading ${name}…` : revision ? 'Upload a new version' : 'Upload cost breakdown'}</Button>
      <Problem error={send.error} />
    </div>
  );
}

const SUPPLIER_STATUS: Partial<Record<OwnQuote['status'], string>> = { to_confirm: 'Read, buyer is checking', confirmed: 'Confirmed by the buyer' };

function Version({ quote, newest, canReplace }: { quote: OwnQuote; newest: boolean; canReplace: boolean }) {
  const doubts = [
    ...(quote.currency?.flags.map((f) => ({ where: 'Currency', text: f.message })) ?? []),
    ...quote.lines.flatMap((l) => COST_FIELDS.flatMap((f) => l.cells[f].flags.map((x) => ({ where: `${l.itemNumber}, ${fieldName(f).toLowerCase()}`, text: x.message })))),
  ];
  return (
    <li className="card">
      <div className="head"><b>Version {quote.version}{newest && ' (latest)'}</b><Status value={quote.status} label={SUPPLIER_STATUS[quote.status]} /><span className="grow" /><a href={`/api/supplier/files/${quote.file.id}`}>{quote.file.name}</a><span className="muted small">{formatSize(quote.file.size)} · {formatDate(quote.submittedAt)} · {quote.submittedBy}</span></div>
      {quote.statusNote && <p>{quote.statusNote}</p>}
      {quote.lines.length > 0 && <p className="small">Total unit price as read: {quote.lines.map((l) => `${l.itemNumber} ${l.cells.total.original === null ? 'missing' : formatPrice(l.cells.total.original)}`).join(' · ')}</p>}
      {newest && quote.status === 'to_confirm' && doubts.length > 0 && <details open><summary>{doubts.length} {doubts.length === 1 ? 'point' : 'points'} the buyer will check.{canReplace && ' You can fix the workbook and upload it again.'}</summary><ul>{doubts.map((d) => <li key={d.where + d.text}><b>{d.where}:</b> {d.text}</li>)}</ul></details>}
    </li>
  );
}
