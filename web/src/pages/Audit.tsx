import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, type AuditEntry } from '../api';
import { Button, formatDate, Loaded, Status } from '../ui';

export function AuditPage() {
  const log = useInfiniteQuery({
    queryKey: ['audit', 'list'], initialPageParam: 0,
    queryFn: ({ pageParam }) => api<AuditEntry[]>(`/staff/audit${pageParam ? `?before=${pageParam}` : ''}`),
    getNextPageParam: (page) => (page.length === 100 ? page.at(-1)!.seq : undefined),
  });
  const check = useQuery({ queryKey: ['audit', 'verify'], queryFn: () => api<{ entries: number; intact: boolean; broken: { seq: number; reason: string } | null }>('/staff/audit/verify') });
  return (
    <>
      <div className="head">
        <h1>Audit log</h1>
        {check.data && (check.data.intact
          ? <Status value="confirmed" label={`Chain intact: ${check.data.entries} entries`} />
          : <Status value="failed" label={`Broken at entry ${check.data.broken?.seq}: ${check.data.broken?.reason}`} />)}
      </div>
      <Loaded query={log}>
        {({ pages }) => (
          <table className="list small">
            <thead><tr><th>#</th><th>Portal time</th><th>Who</th><th>What</th><th>On</th><th>Details</th><th>Seal</th></tr></thead>
            <tbody>
              {pages.flat().map((e) => (
                <tr key={e.seq}>
                  <td>{e.seq}</td><td className="nowrap">{formatDate(e.at)}</td><td>{e.actor.name}</td><td>{e.action.replace(/[._]/g, ' ')}</td><td className="nowrap">{e.entity.label}</td>
                  <td>{Object.entries(e.data).filter(([, v]) => v !== '' && v !== null && !(Array.isArray(v) && !v.length)).map(([k, v]) => `${k}: ${describe(v)}`).join(' · ')}</td>
                  <td><code>{e.hash.slice(0, 8)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loaded>
      {log.hasNextPage && <Button busy={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>Show older entries</Button>}
    </>
  );
}

const describe = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(describe).join(', ');
  if (value && typeof value === 'object') return Object.values(value).map(describe).join(' ');
  const text = String(value);
  return /^\d{4}-\d\d-\d\dT/.test(text) ? formatDate(text) : text.length === 64 ? `${text.slice(0, 8)}…` : text;
};
