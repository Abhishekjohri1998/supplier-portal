import { useIsMutating } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, type Cell, COST_FIELDS, type CostField, type Me, queryClient, type Quote, type Rfq, useAction } from '../api';
import { Button, Empty, formatDate, formatPrice, Problem, Status } from '../ui';

const NAMES: Record<CostField, string> = { material: 'Material', process: 'Process', overhead: 'Overhead', tooling: 'Tooling', logistics: 'Logistics', margin: 'Margin', total: 'Total unit price' };
export const fieldName = (f: CostField) => NAMES[f];
export const valueOf = (cell: Cell) => cell.resolutions.at(-1)?.value ?? cell.original;

/** Accepts 1234.5, 1234,5, 1,234.50 and 1.234,50. It asks rather than guesses when "1,234" could mean two things. */
export function parsePrice(text: string): number | Error {
  const typed = text.replace(/\s/g, '');
  if (/^\d{1,3}[.,]\d{3}$/.test(typed) && typed.includes(',')) return new Error(`“${typed}” could be ${typed.replace(',', '')} or ${typed.replace(',', '.')}. Please type one of these.`);
  const decimal = Math.max(typed.lastIndexOf('.'), typed.lastIndexOf(','));
  const whole = decimal < 0 ? typed : typed.slice(0, decimal);
  const grouped = /^\d{1,3}([.,]\d{3})+$/.test(whole) && whole.split(/\d+/).filter(Boolean).every((c) => c !== typed[decimal]);
  if (!/^\d+$/.test(whole) && !grouped) return new Error('Type a price such as 1234.50.');
  const rest = decimal < 0 ? '' : typed.slice(decimal + 1);
  return /^\d*$/.test(rest) ? Number(`${whole.replace(/[.,]/g, '')}.${rest || 0}`) : new Error('Type a price such as 1234.50.');
}

/** The version that counts: the newest one that could be read. Versions come newest first. The API applies the same rule to awards. */
export const currentVersion = (versions: Quote[]) => versions.find((v) => v.status !== 'failed') ?? versions[0];

/** The version that counts from each invited supplier, unless the buyer picks another one. */
export function Comparison({ rfq, quotes, me }: { rfq: Rfq; quotes: Quote[]; me: Me }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const columns = rfq.bidList.map((b) => {
    const versions = quotes.filter((q) => q.supplierId === b.supplierId);
    return { ...b, versions, quote: versions.find((q) => q._id === picked[b.supplierId]) ?? currentVersion(versions) };
  });
  if (!quotes.length) return <Empty>No quotes yet. They appear here as soon as a supplier uploads a workbook.</Empty>;

  /** Only settled prices are ranked: a line with an open doubt, or in another currency, cannot be the lowest. */
  const lowestTotal = (item: string) => {
    const totals = columns.flatMap(({ quote }) => {
      const cells = quote?.lines.find((l) => l.itemNumber === item)?.cells;
      if (!cells || quote.currency?.open || Object.values(cells).some((c) => c.open)) return [];
      return [valueOf(cells.total)!];
    });
    return new Set(totals).size > 1 ? Math.min(...totals) : null;
  };

  return (
    <div className="scroll">
      <table className="compare">
        <thead>
          <tr>
            <th>Cost per unit, {rfq.currency}</th>
            {columns.map((c) => (
              <th key={c.supplierId}>
                {c.name}
                {c.quote ? (
                  <div className="version">
                    {c.versions.length > 1
                      ? <select aria-label={`Version from ${c.name}`} value={c.quote._id} onChange={(e) => setPicked({ ...picked, [c.supplierId]: e.target.value })}>{c.versions.map((v, i) => <option key={v._id} value={v._id}>Version {v.version}{v.status === 'failed' ? ' (not readable)' : i === 0 ? ' (latest)' : ''}</option>)}</select>
                      : <span className="muted">Version 1</span>}
                    <Status value={c.quote.status} />
                  </div>
                ) : <div className="muted">No quote yet</div>}
                {c.versions[0]?.status === 'failed' && c.quote !== c.versions[0] && <p className="why">A newer file, version {c.versions[0].version}, could not be read.</p>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr><th scope="row">Workbook</th>{columns.map((c) => <td key={c.supplierId}>{c.quote && <SourceInfo quote={c.quote} />}</td>)}</tr>
          <tr><th scope="row">Currency</th>{columns.map((c) => <td key={c.supplierId}>{c.quote?.currency && <CurrencyCell quote={c.quote} rfq={rfq} editable={me.role === 'buyer' && c.quote.status === 'to_confirm'} />}</td>)}</tr>
        </tbody>
        {rfq.items.map((item) => (
          <tbody key={item.itemNumber}>
            <tr className="group"><th scope="rowgroup" colSpan={columns.length + 1}>{item.name} <span className="muted">{item.itemNumber}</span></th></tr>
            {COST_FIELDS.map((field) => {
              const best = field === 'total' ? lowestTotal(item.itemNumber) : null;
              return (
                <tr key={field} className={field === 'total' ? 'total' : ''}>
                  <th scope="row">{NAMES[field]}</th>
                  {columns.map(({ supplierId, name, quote }) => {
                    const cell = quote?.lines.find((l) => l.itemNumber === item.itemNumber)?.cells[field];
                    return cell && quote
                      ? <Figure key={supplierId} label={`${NAMES[field]}, ${item.name}, ${name}`} cell={cell} best={best !== null && valueOf(cell) === best} quote={quote} itemNumber={item.itemNumber} field={field} editable={me.role === 'buyer' && quote.status === 'to_confirm'} />
                      : <td key={supplierId} />;
                  })}
                </tr>
              );
            })}
          </tbody>
        ))}
        <tfoot><tr><th scope="row">Confirm</th>{columns.map((c) => <td key={c.supplierId}>{c.quote && <Confirm key={c.quote._id} quote={c.quote} canConfirm={me.role === 'buyer'} />}</td>)}</tr></tfoot>
      </table>
    </div>
  );
}

/**
 * A change to one quote. The saved quote is shown at once, and its other buttons wait until then.
 * Otherwise two quick clicks would carry the same revision, and the second would be refused as "someone else changed this".
 */
function useQuoteAction<V = void>(quote: Quote, run: (input: V) => Promise<Quote>, onSaved?: () => void) {
  const mutationKey = ['quote', quote._id];
  const waiting = useIsMutating({ mutationKey }) > 0;
  const action = useAction(run, {
    mutationKey,
    onSuccess: (saved) => {
      queryClient.setQueriesData<Quote[]>({ queryKey: ['quotes'] }, (all) => all?.map((q) => (q._id === saved._id ? saved : q)));
      onSaved?.();
    },
  });
  return { ...action, waiting };
}

function SourceInfo({ quote }: { quote: Quote }) {
  return (
    <>
      <a href={`/api/staff/files/${quote.file.id}`}>{quote.file.name}</a>
      <div className="muted small">{formatDate(quote.submittedAt)}</div>
      {quote.statusNote && <div className="small">{quote.statusNote}</div>}
      {quote.notes.length > 0 && <details className="small"><summary>How it was read</summary><ul>{quote.notes.map((n) => <li key={n}>{n}</li>)}</ul></details>}
    </>
  );
}

function CurrencyCell({ quote, rfq, editable }: { quote: Quote; rfq: Rfq; editable: boolean }) {
  const settle = useQuoteAction(quote, () => api<Quote>(`/staff/quotes/${quote._id}/figures`, { body: { target: 'currency', rev: quote.rev } }));
  const currency = quote.currency!;
  return (
    <div className={currency.open ? 'flagged pad' : ''}>
      {currency.resolution ? <><s className="muted">{currency.original ?? 'none'}</s> {currency.resolution.value} <small className="muted">by {currency.resolution.by.name}</small></> : currency.original ?? 'Missing'}
      {currency.open && <><p className="why">{currency.flags.map((f) => f.message).join(' ')}</p>{editable && <Button busy={settle.waiting} onClick={() => settle.mutate()}>Figures are in {rfq.currency}</Button>}</>}
      <Problem error={settle.error} />
    </div>
  );
}

function Figure({ cell, best, quote, itemNumber, field, editable, label }: { cell: Cell; best: boolean; quote: Quote; itemNumber: string; field: CostField; editable: boolean; label: string }) {
  const [text, setText] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const editing = text !== null;
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  const decide = useQuoteAction(quote, (d: { action: 'corrected'; value: number } | { action: 'accepted' }) => api<Quote>(`/staff/quotes/${quote._id}/figures`, { body: { target: 'cell', itemNumber, field, rev: quote.rev, ...d } }), () => setText(null));
  const value = valueOf(cell);
  const last = cell.resolutions.at(-1);
  const suggestion = cell.flags.find((f) => typeof f.suggestion === 'number')?.suggestion;
  const [problem, setProblem] = useState<Error | null>(null);
  const save = () => {
    const number = parsePrice(text!);
    if (number instanceof Error) return setProblem(number);
    setProblem(null);
    decide.mutate({ action: 'corrected', value: number });
  };
  const origin = [cell.source && `Cell ${cell.source}`, cell.raw && `“${cell.raw}”`, `confidence ${Math.round(cell.confidence * 100)}%`].filter(Boolean).join(' · ');
  return (
    <td className={`${cell.open ? 'flagged' : ''} ${best ? 'best' : ''}`} title={origin}>
      {editing ? (
        <form className="edit" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <input ref={input} inputMode="decimal" aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setText(null)} />
          <Button type="submit" tone="primary" busy={decide.waiting}>Save</Button>
        </form>
      ) : (
        <div className="figure">
          {last?.action === 'corrected' && <s className="muted" title="What the workbook said">{cell.original === null ? cell.raw ?? 'missing' : formatPrice(cell.original)}</s>}
          {editable
            ? <button type="button" className="value" aria-label={`Edit ${label}`} onClick={() => { setProblem(null); setText(value === null ? '' : String(value)); }}>{value === null ? 'Missing' : formatPrice(value)}</button>
            : <span>{value === null ? 'Missing' : formatPrice(value)}</span>}
        </div>
      )}
      {cell.open && !editing && (
        <>
          <p className="why">{cell.flags.map((f) => f.message).join(' ')}</p>
          {editable && (
            <div className="choices">
              {typeof suggestion === 'number' && <Button busy={decide.waiting} onClick={() => decide.mutate({ action: 'corrected', value: suggestion })}>Use {formatPrice(suggestion)}</Button>}
              {value !== null && <Button busy={decide.waiting} onClick={() => decide.mutate({ action: 'accepted' })}>Keep {formatPrice(value)}</Button>}
            </div>
          )}
        </>
      )}
      <Problem error={(editing ? problem : null) ?? decide.error} />
    </td>
  );
}

function Confirm({ quote, canConfirm }: { quote: Quote; canConfirm: boolean }) {
  const confirm = useQuoteAction(quote, () => api<Quote>(`/staff/quotes/${quote._id}/confirm`, { body: { rev: quote.rev } }));
  if (quote.status === 'confirmed') return <span className="muted">Confirmed by {quote.confirmedBy?.name}</span>;
  if (quote.status !== 'to_confirm') return null;
  if (quote.openCount) return <span className="urgent">{quote.openCount} {quote.openCount === 1 ? 'figure' : 'figures'} to settle first</span>;
  return canConfirm ? <><Button tone="primary" busy={confirm.waiting} onClick={() => confirm.mutate()}>Confirm figures</Button><Problem error={confirm.error} /></> : <span className="muted">Waiting for the buyer</span>;
}
