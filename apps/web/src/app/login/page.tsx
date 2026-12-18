'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api, setToken } from '@/lib/api';

export default function Login() {
  const r = useRouter(); const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [name, setName] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try { const res = await api('POST', `/auth/${mode}`, mode === 'login' ? { email, password } : { email, password, name: name || undefined }); setToken(res.token); r.push('/dashboard'); }
    catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  }
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <form onSubmit={submit} className="panel w-full max-w-sm space-y-4 p-6">
        <div><h1 className="text-xl font-semibold">🌸 Bloom</h1><p className="text-sm text-[var(--muted)]">{mode === 'login' ? 'Sign in to your workspace' : 'Create your workspace'}</p></div>
        {mode === 'register' && <input className="input" placeholder="Name" value={name} onChange={e => setName(e.target.value)} />}
        <input className="input" type="email" required placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} />
        <input className="input" type="password" required minLength={8} placeholder="Password (8+ chars)" value={password} onChange={e => setPassword(e.target.value)} />
        {err && <p role="alert" className="text-sm text-red-400">{err}</p>}
        <button className="btn w-full" disabled={busy}>{busy ? '…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        <a href="/api/auth/github" className="btn-ghost block w-full text-center">Continue with GitHub</a>
        <a href="/api/auth/google" className="btn-ghost block w-full text-center">Continue with Google</a>
        {mode === 'login' && <Link href="/forgot" className="block text-center text-sm text-[var(--muted)]">Forgot password?</Link>}
        <button type="button" className="w-full text-sm text-[var(--muted)]" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Need an account? Register' : 'Have an account? Sign in'}</button>
      </form>
    </main>
  );
}
