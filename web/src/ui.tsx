import { useQuery } from '@tanstack/react-query';
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useRef, useState } from 'react';
import { api } from './api';

const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const plain = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
export const formatDate = (value: string | Date | null) => (value ? dateTime.format(new Date(value)) : '–');
export const formatPrice = (value: number) => plain.format(value);
export const formatCount = (value: number) => value.toLocaleString('en-GB');
export const formatSize = (bytes: number) => (bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} kB`);

const LABELS: Record<string, [string, string]> = {
  draft: ['Draft', 'grey'], pending_approval: ['Waiting for approval', 'amber'], approved: ['Approved', 'blue'], sent: ['Sent, open for quotes', 'blue'],
  closed: ['Closed', 'grey'], award_pending: ['Award waiting for approval', 'amber'], awarded: ['Awarded', 'green'],
  queued: ['Waiting to be read', 'grey'], reading: ['Reading the workbook…', 'blue'], to_confirm: ['To confirm', 'amber'], confirmed: ['Confirmed', 'green'], failed: ['Could not be read', 'red'],
  candidate: ['Candidate', 'grey'], active: ['Active', 'green'], blocked: ['Blocked', 'red'],
};
export function Status({ value, label }: { value: string; label?: string }) {
  const [text, tone] = LABELS[value] ?? [value, 'grey'];
  return <span className={`status ${tone}`}>{label ?? text}</span>;
}

export function Button({ busy, tone = 'plain', children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; tone?: 'primary' | 'plain' | 'danger' | 'link' }) {
  return <button type="button" {...rest} className={`btn ${tone} ${rest.className ?? ''}`} disabled={busy || rest.disabled} aria-busy={busy}>{children}</button>;
}

export const Problem = ({ error }: { error: Error | null | undefined }) => (error ? <p className="problem" role="alert">{error.message}</p> : null);
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

/** Shows the last answer while a new one is loading, so screens do not flash on every live update. */
export function Loaded<T>({ query, children }: { query: { data: T | undefined; error: Error | null }; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  return query.error ? <Problem error={query.error} /> : <p className="empty">Loading…</p>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <header><h2>{title}</h2><Button tone="link" onClick={() => ref.current?.close()} aria-label="Close">Close</Button></header>
      {children}
    </dialog>
  );
}

/** The portal's own time, which testers can move forward. */
export function usePortalNow(): Date | null {
  const { data } = useQuery({ queryKey: ['clock'], queryFn: () => api<{ offsetMs: number }>('/clock') });
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 10_000);
    return () => clearInterval(timer);
  }, []);
  return data ? new Date(Date.now() + data.offsetMs) : null;
}

export function TimeLeft({ deadline }: { deadline: string | null }) {
  const now = usePortalNow();
  if (!deadline || !now) return null;
  const minutes = Math.floor((new Date(deadline).getTime() - now.getTime()) / 60_000);
  if (minutes < 0) return <span className="muted">deadline passed</span>;
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  const text = d > 0 ? `${d} d ${h} h left` : h > 0 ? `${h} h ${m} min left` : `${m} min left`;
  return <span className={minutes < 1440 ? 'urgent' : 'muted'}>{text}</span>;
}
