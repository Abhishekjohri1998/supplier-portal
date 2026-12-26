import { useQuery } from '@tanstack/react-query';
import { NavLink, Navigate, Route, Routes } from 'react-router';
import { api, ApiError, type Me, type Notice, queryClient, useAction } from './api';
import { useLive } from './live';
import { AuditPage } from './pages/Audit';
import { Login } from './pages/Login';
import { RfqList } from './pages/RfqList';
import { RfqPage } from './pages/RfqPage';
import { SupplierHome } from './pages/SupplierHome';
import { SupplierRfq } from './pages/SupplierRfq';
import { Suppliers } from './pages/Suppliers';
import { Button, formatDate, usePortalNow } from './ui';

const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401;

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), staleTime: Infinity, refetchInterval: ({ state }) => (state.data || isSignedOut(state.error) ? false : 3000) });
  if (isSignedOut(me.error)) return <Login />;
  if (me.error && !me.data) return <main><p className="empty">The portal is starting or cannot be reached. Trying again…</p></main>;
  return me.data ? <Shell me={me.data} /> : null;
}

function Shell({ me }: { me: Me }) {
  const connected = useLive();
  const staff = me.role !== 'supplier';
  const signOut = async () => {
    await api('/logout', { method: 'POST' });
    queryClient.clear(); // nothing of this user may stay on screen for the next one
    location.assign('/');
  };
  return (
    <>
      <header className="top">
        <strong>Supplier Portal</strong>
        <nav>
          <NavLink to="/" end>{staff ? 'RFQs' : 'Invitations'}</NavLink>
          {staff && <NavLink to="/suppliers">Suppliers</NavLink>}
          {me.role === 'manager' && <NavLink to="/audit">Audit log</NavLink>}
        </nav>
        <PortalClock canMove={staff} />
        <span className="who">{me.name}{staff && ` · ${me.role}`}</span>
        <Button tone="link" onClick={signOut}>Sign out</Button>
      </header>
      {!connected && <p className="offline" role="status">Live updates are reconnecting…</p>}
      <main>
        <Notices path={staff ? '/staff/notifications' : '/supplier/notifications'} />
        <Routes>
          <Route path="/" element={staff ? <RfqList me={me} /> : <SupplierHome />} />
          <Route path="/rfqs/:id" element={staff ? <RfqPage me={me} /> : <SupplierRfq />} />
          {staff && <Route path="/suppliers" element={<Suppliers me={me} />} />}
          {me.role === 'manager' && <Route path="/audit" element={<AuditPage />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}

const STEPS = [['+1 hour', 1], ['+1 day', 24], ['+20 days', 480]] as const;

function PortalClock({ canMove }: { canMove: boolean }) {
  const now = usePortalNow();
  const move = useAction((hours: number) => api('/staff/clock/advance', { body: { hours } }));
  return (
    <div className="clock" title="The portal's own clock. Move it forward to test reminders and deadlines.">
      <span>Portal time {formatDate(now)}</span>
      {canMove && STEPS.map(([label, hours]) => <Button key={label} busy={move.isPending} onClick={() => move.mutate(hours)}>{label}</Button>)}
    </div>
  );
}

const DAY = 86_400_000;

/** Stands in for email in this build: reminders and overdue approvals of the last day. */
function Notices({ path }: { path: string }) {
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api<Notice[]>(path) });
  const now = usePortalNow();
  const latest = data?.filter((n) => n.type !== 'rfq_received' && now && now.getTime() - new Date(n.at).getTime() < DAY).slice(0, 2) ?? [];
  return latest.length ? <ul className="notices">{latest.map((n) => <li key={n._id}>{n.message} <span className="muted">{formatDate(n.at)}</span></li>)}</ul> : null;
}
