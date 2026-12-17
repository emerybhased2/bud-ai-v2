'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { setToken } from '@/lib/api';
/** OAuth landing: the API redirects here with #token=… (fragment never reaches servers/logs). */
export default function Callback() {
  const r = useRouter();
  useEffect(() => { const t = new URLSearchParams(location.hash.slice(1)).get('token'); if (t) { setToken(t); history.replaceState(null, '', '/auth/callback'); r.replace('/dashboard'); } else r.replace('/login'); }, [r]);
  return <main className="grid min-h-screen place-items-center">Signing you in…</main>;
}
