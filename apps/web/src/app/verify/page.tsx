'use client';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/api';
function Inner() {
  const token = useSearchParams().get('token') ?? ''; const [state, setState] = useState<'working' | 'ok' | 'bad'>('working');
  useEffect(() => { api('POST', '/auth/verify', { token }).then(() => setState('ok')).catch(() => setState('bad')); }, [token]);
  return <main className="grid min-h-screen place-items-center p-6"><div className="panel space-y-3 p-6 text-center">
    <p>{state === 'working' ? 'Verifying…' : state === 'ok' ? '✅ Email verified.' : 'This link is invalid or has expired.'}</p><Link className="btn inline-block" href="/dashboard">Continue</Link></div></main>;
}
export default function Verify() { return <Suspense><Inner /></Suspense>; }
