'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
export default function Forgot() {
  const [email, setEmail] = useState(''); const [sent, setSent] = useState(false); const [err, setErr] = useState('');
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <form className="panel w-full max-w-sm space-y-4 p-6" onSubmit={async e => { e.preventDefault(); try { await api('POST', '/auth/forgot', { email }); setSent(true); } catch (x: any) { setErr(x.message); } }}>
        <h1 className="text-xl font-semibold">Reset your password</h1>
        {sent ? <p className="text-sm text-[var(--muted)]">If an account exists for that email, a reset link is on its way.</p> : <>
          <input className="input" type="email" required placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} />
          {err && <p role="alert" className="text-sm text-red-400">{err}</p>}<button className="btn w-full">Send reset link</button></>}
        <Link href="/login" className="block text-center text-sm text-[var(--muted)]">Back to sign in</Link>
      </form>
    </main>
  );
}
