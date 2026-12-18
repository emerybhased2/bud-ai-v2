'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, download } from '@/lib/api';

const TARGETS = ['vercel', 'netlify', 'aws', 'gcp'] as const; const ACTIVE = ['QUEUED', 'BUILDING', 'UPLOADING'];
export function DeployPanel({ projectId }: { projectId: string }) {
  const [cfg, setCfg] = useState<any>({ target: 'vercel', production: true }); const [list, setList] = useState<any[]>([]); const [sel, setSel] = useState<any>(null); const [err, setErr] = useState(''); const [info, setInfo] = useState('');
  const timer = useRef<any>(null);
  const loadList = useCallback(async () => setList(await api('GET', `/projects/${projectId}/deployments`)), [projectId]);
  useEffect(() => { api('GET', `/projects/${projectId}/deploy-config`).then(c => c && setCfg(c)).catch(e => setErr(e.message)); loadList().catch(e => setErr(e.message)); return () => clearTimeout(timer.current); }, [projectId, loadList]);
  const follow = useCallback(async (id: string) => {
    clearTimeout(timer.current); const d = await api('GET', `/deployments/${id}`); setSel(d);
    if (ACTIVE.includes(d.status)) timer.current = setTimeout(() => follow(id).catch(() => {}), 1500); else loadList().catch(() => {});
  }, [loadList]);
  const set = (k: string, v: any) => setCfg((c: any) => { const n = { ...c, [k]: v === '' ? undefined : v }; return n; });
  const t = cfg.target;
  async function saveCfg() { setErr(''); try { setCfg(await api('PUT', `/projects/${projectId}/deploy-config`, Object.fromEntries(Object.entries(cfg).filter(([, v]) => v !== undefined && v !== null)))); setInfo('Config saved'); } catch (e: any) { setErr(e.message); } }
  async function go() { setErr(''); setInfo(''); try { await saveCfg(); const r = await api('POST', `/projects/${projectId}/deployments`, { target: t }); await loadList(); await follow(r.id); } catch (e: any) { setErr(e.message); } }
  const F = (label: string, k: string, ph = '') => <label className="block text-xs text-[var(--muted)]">{label}<input className="input mt-1" aria-label={label} placeholder={ph} value={cfg[k] ?? ''} onChange={e => set(k, e.target.value)} /></label>;
  return <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-sm" data-testid="deploy-panel">
    {err && <p role="alert" className="rounded bg-red-500/10 p-2 text-red-300">{err}</p>}{info && <p role="status" className="rounded bg-green-500/10 p-2 text-green-300">{info}</p>}
    <section className="panel space-y-3 p-3"><h2 className="font-medium">Deploy target</h2>
      <div className="flex gap-1">{TARGETS.map(x => <button key={x} className={`btn-ghost ${t === x ? '!border-[var(--accent)]' : ''}`} onClick={() => set('target', x)}>{x === 'aws' ? 'AWS S3' : x === 'gcp' ? 'Google Cloud Storage' : x}</button>)}</div>
      <p className="text-xs text-[var(--muted)]">Credentials are managed in Settings → Integrations. Builds run in the Docker sandbox; <code>.env*</code> files are never uploaded.</p>
      <div className="grid grid-cols-2 gap-2">{F('Install command', 'installCommand', 'npm ci')}{F('Build command', 'buildCommand', 'npm run build (empty = static files)')}{F('Output directory', 'outputDir', 'dist (empty = project root)')}
        {(t === 'aws' || t === 'gcp') && F('Bucket', 'bucket', 'my-bucket')}{t === 'aws' && <>{F('Key prefix', 'prefix')}{F('CloudFront distribution ID', 'distributionId')}</>}</div>
      {(t === 'vercel' || t === 'netlify') && <label className="flex items-center gap-2"><input type="checkbox" checked={!!cfg.production} onChange={e => set('production', e.target.checked)} />Production deployment</label>}
      {t === 'aws' && <label className="flex items-center gap-2"><input type="checkbox" checked={!!cfg.pruneStale} onChange={e => set('pruneStale', e.target.checked)} />Delete objects no longer in the project</label>}
      <div className="flex gap-2"><button className="btn-ghost" onClick={saveCfg}>Save config</button><button className="btn" onClick={go} disabled={sel && ACTIVE.includes(sel.status)}>Deploy</button>
        <button className="btn-ghost ml-auto" onClick={() => download(`/projects/${projectId}/deploy/bundle`, 'self-host-bundle.zip').catch(e => setErr(e.message))}>Self-host bundle (Docker)</button></div></section>
    {sel && <section className="panel space-y-2 p-3" data-testid="deploy-detail"><div className="flex items-center gap-2"><h2 className="font-medium">Deployment</h2><span className={`rounded px-2 py-0.5 text-xs ${sel.status === 'READY' ? 'bg-green-500/20' : sel.status === 'FAILED' ? 'bg-red-500/20' : 'bg-yellow-500/20'}`}>{sel.status}</span>
      {sel.url && <a className="underline" href={sel.url} target="_blank" rel="noreferrer">{sel.url}</a>}</div><pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-black/40 p-2 text-xs">{sel.logs || 'Waiting for logs…'}</pre></section>}
    <section className="panel p-3"><h2 className="mb-1 font-medium">History</h2>{list.length === 0 ? <p className="text-[var(--muted)]">No deployments yet.</p> : <ul className="space-y-1">{list.map(d => <li key={d.id} className="flex gap-2"><button className="hover:underline" onClick={() => follow(d.id)}>{d.target}</button><span>{d.status}</span>{d.url && <span className="truncate text-[var(--muted)]">{d.url}</span>}<span className="ml-auto text-xs text-[var(--muted)]">{new Date(d.createdAt).toLocaleString()}</span></li>)}</ul>}</section>
  </div>;
}
