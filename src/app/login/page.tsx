'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client';

declare global { interface Window { google?: any } }

interface Config { googleClientId: string; problem: string }

export default function LoginPage() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const btnRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<Config>('GET', 'auth/config').then(setCfg).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!cfg?.googleClientId || !btnRef.current) return;
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => {
      window.google.accounts.id.initialize({
        client_id: cfg.googleClientId,
        callback: async (resp: { credential: string }) => {
          setBusy(true); setError('');
          try {
            await api('POST', 'auth/google', { credential: resp.credential });
            window.location.href = '/';
          } catch (e: any) { setError(e.message); setBusy(false); }
        },
      });
      window.google.accounts.id.renderButton(btnRef.current, { theme: 'outline', size: 'large', width: 320, text: 'signin_with' });
    };
    document.head.appendChild(s);
    return () => { s.remove(); };
  }, [cfg]);


  return (
    <div className="login">
      <div className="login-art">
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark">PD</span><div><b style={{ color: '#fff' }}>PSM Dashboard</b><small style={{ color: '#c7d4ee' }}>Placements, live</small></div></div>
        <div>
          <h2>Every interview update for your candidates — the moment it happens.</h2>
          <p>Company sheets are watched every minute. When an ISE updates a round, the candidate&apos;s own PSM is notified — matched by mobile number.</p>
          <ul>
            <li><i>✓</i>One notification per real change — never duplicates</li>
            <li><i>✓</i>Complete round-by-round history for every company</li>
            <li><i>✓</i>Each PSM sees and manages only their own pool</li>
          </ul>
        </div>
        <small style={{ color: '#9fb0d0' }}>Read-only access to company sheets · access granted by your admin</small>
      </div>
      <div className="login-side">
        <div className="login-box">
          <h1>Sign in</h1>
          <div className="muted">Use your work Google account.</div>
          <div style={{ marginTop: 24 }}>
            {cfg?.googleClientId ? <div ref={btnRef} /> : cfg ? (
              <div className="err">{cfg.problem || 'Google sign-in is not configured yet (GOOGLE_CLIENT_ID).'}</div>
            ) : null}
            {!cfg && !error && <div className="sk" style={{ height: 44 }} />}
            {busy && <div className="small muted" style={{ marginTop: 12 }}>Signing in…</div>}
            {error && <div className="err">{error}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
