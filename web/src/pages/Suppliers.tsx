import { useQuery } from '@tanstack/react-query';
import { api, type Me, type Supplier, type SupplierState, useAction } from '../api';
import { Button, Loaded, Problem, Status } from '../ui';

const VERB: Partial<Record<SupplierState, string>> = { approved: 'Approve', blocked: 'Block' };

export function Suppliers({ me }: { me: Me }) {
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Supplier[]>('/staff/suppliers') });
  const move = useAction(({ id, to }: { id: string; to: SupplierState }) => api(`/staff/suppliers/${id}/state`, { body: { to } }));
  return (
    <>
      <div className="head"><h1>Suppliers</h1></div>
      <Problem error={move.error} />
      <Loaded query={suppliers}>
        {(rows) => (
          <table className="list">
            <thead><tr><th>Supplier</th><th>Country</th><th>State</th><th>Can be invited</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s._id}>
                  <td>{s.name}</td><td>{s.country}</td><td><Status value={s.state} /></td><td>{s.eligible ? 'Yes' : 'No'}</td>
                  <td className="right">
                    {/* Active is not offered: a supplier becomes Active only by winning business. */}
                    {me.role === 'manager' && s.next.filter((to) => VERB[to]).map((to) => (
                      <Button key={to} tone={to === 'blocked' ? 'danger' : 'primary'} busy={move.isPending} onClick={() => { if (to !== 'blocked' || confirm(`Block ${s.name}? This cannot be undone in the portal.`)) move.mutate({ id: s._id, to }); }}>{VERB[to]}</Button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loaded>
      <p className="muted">A supplier becomes Active when it wins business. Blocking cannot be undone here; it needs a new assessment.</p>
    </>
  );
}
