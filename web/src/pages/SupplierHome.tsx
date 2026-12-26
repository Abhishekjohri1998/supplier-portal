import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type Invitation, type SupplierState } from '../api';
import { Empty, formatCount, formatDate, Loaded, Status, TimeLeft } from '../ui';

export interface Company { name: string; state: SupplierState; canQuote: boolean }
export const useCompany = () => useQuery({ queryKey: ['company'], queryFn: () => api<Company>('/supplier/company') });

export const invitationLabel = (i: Invitation) => (i.status === 'awarded' ? (i.yourShare ? `Awarded to you: ${i.yourShare}%` : 'Awarded to others') : i.status === 'closed' ? 'Closed' : i.quoteCount ? 'Open, quote sent' : 'Open, waiting for your quote');

export function SupplierHome() {
  const company = useCompany();
  const invitations = useQuery({ queryKey: ['rfqs'], queryFn: () => api<Invitation[]>('/supplier/rfqs') });
  return (
    <>
      <div className="head"><h1>{company.data?.name ?? 'Your company'}</h1>{company.data && <Status value={company.data.state} label={company.data.state === 'approved' ? 'Approved' : undefined} />}</div>
      <Loaded query={invitations}>
        {(rows) => rows.length === 0 ? <Empty>{company.data?.state === 'candidate' ? 'Your registration is being assessed. Invitations to quote will appear here once you are approved.' : 'No invitations to quote yet.'}</Empty> : (
          <table className="list">
            <thead><tr><th>Request</th><th>Quantity per year</th><th>Status</th><th>Deadline</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id}>
                  <td><Link to={`/rfqs/${r._id}`}>{r.code}</Link><div className="muted">{r.title} · {r.partNumber}</div></td><td>{formatCount(r.quantity)}</td>
                  <td><Status value={r.status === 'awarded' && !r.yourShare ? 'closed' : r.status} label={invitationLabel(r)} /></td>
                  <td>{formatDate(r.deadline)}<div>{r.status === 'sent' && <TimeLeft deadline={r.deadline} />}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loaded>
    </>
  );
}
