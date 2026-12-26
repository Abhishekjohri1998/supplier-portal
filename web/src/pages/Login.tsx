import { type FormEvent, useState } from 'react';
import { api, queryClient } from '../api';
import { Button, Problem } from '../ui';

const DEMO = [
  ['buyer', 'Buyer'], ['manager', 'Manager'], ['approved', 'Supplier: Nordform (Approved)'], ['active', 'Supplier: Sahyadri (Active)'],
  ['candidate', 'Supplier: Hanseong (Candidate)'], ['blocked', 'Supplier: Delta (Blocked)'],
] as const;

export function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = async (credentials: { email: string; password: string }) => {
    setBusy(true);
    setError(null);
    try {
      await api('/login', { body: credentials });
      queryClient.clear();
      location.assign('/');
    } catch (e) {
      setError(e as Error);
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void signIn({ email, password });
  };
  return (
    <main className="login">
      <h1>Supplier Portal</h1>
      <form onSubmit={submit} className="card">
        <label>Email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <Problem error={error} />
        <Button type="submit" tone="primary" busy={busy}>Sign in</Button>
      </form>
      <section className="card">
        <h2>Demo accounts</h2>
        <div className="demo">
          {DEMO.map(([who, label]) => <Button key={who} busy={busy} onClick={() => signIn({ email: `${who}@portal.test`, password: 'demo1234' })}>{label}</Button>)}
        </div>
      </section>
    </main>
  );
}
