'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Pickaxe, Loader2, Lock } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();
  const [next, setNext] = useState('/');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const id = requestAnimationFrame(() => {
      const n = q.get('next');
      if (n && n.startsWith('/')) setNext(n);
      const err = q.get('error');
      if (err) setError(err);
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const d = await r.json();
      if (r.ok && d.ok) {
        router.replace(next);
        router.refresh();
      } else {
        setError(d.error || 'Could not sign in.');
      }
    } catch {
      setError('Network error — try again.');
    }
    setBusy(false);
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 page-glow relative bg-bg">
      <form onSubmit={submit} className="w-full max-w-sm card p-6 sm:p-7 pop-in">
        <div className="flex items-center gap-3 mb-6">
          <span
            className="flex items-center justify-center w-9 h-9 rounded-lg shrink-0"
            style={{ background: 'var(--accent)' }}
          >
            <Pickaxe size={17} color="#0a0a0a" strokeWidth={2.4} />
          </span>
          <h1 className="font-display font-bold text-[17px] tracking-tight text-ink leading-none">Everstoke Studio</h1>
        </div>

        <label className="overline block mb-2" htmlFor="studio-password">Password</label>
        <div className="relative">
          <Lock size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input
            id="studio-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            placeholder="Enter password"
            className="w-full h-11 pl-9 pr-3 rounded-xl border border-line bg-surface-2 text-[14px] text-ink placeholder:text-faint outline-none focus:border-line-strong"
          />
        </div>

        {error ? <p className="text-[12px] mt-3 px-1" style={{ color: 'var(--bad)' }}>{error}</p> : null}

        <button type="submit" disabled={busy || !password} className="btn btn-primary w-full mt-5 h-11">
          {busy ? <Loader2 size={15} className="animate-spin" /> : null}
          {busy ? 'Checking…' : 'Open the studio'}
        </button>
      </form>
    </div>
  );
}
