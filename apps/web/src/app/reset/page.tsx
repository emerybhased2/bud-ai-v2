'use client';
import { Suspense, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
function Inner() {
  const token = useSearchParams().get('token') ?? ''; const r = useRouter(); const [pw, setPw] = useState(''); const [err, setErr] = useState('');
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <form className="panel w-full max-w-sm space-y-4 p-6" onSubmit={async e => { e.preventDefault(); try { await api('POST', '/auth/reset', { token, password: pw }); r.push('/login'); } catch (x: any) { setErr(x.message); } }}>
        <h1 className="text-xl font-semibold">Choose a new password</h1>
        <input className="input" type="password" minLength={8} required placeholder="New password (8+ chars)" value={pw} onChange={e => setPw(e.target.value)} />
        {err && <p role="alert" className="text-sm text-red-400">{err}</p>}<button className="btn w-full">Update password</button>
      </form>
    </main>
  );
}
export default function Reset() { return <Suspense><Inner /></Suspense>; }
