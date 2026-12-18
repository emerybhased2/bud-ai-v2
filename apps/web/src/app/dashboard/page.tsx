'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api, getToken, setToken, MODELS, loadOpencodeModels } from '@/lib/api';

export default function Dashboard() {
  const r = useRouter(); const [q, setQ] = useState(''); const [dismissed, setDismissed] = useState(true); useEffect(() => setDismissed(localStorage.getItem('bloom_onboarded') === '1'), []);
  const [me, setMe] = useState<any>(null); const [wid, setWid] = useState(''); const [projects, setProjects] = useState<any[]>([]);
  const [keys, setKeys] = useState<any[]>([]); const [prompt, setPrompt] = useState(''); const [prov, setProv] = useState('anthropic');
  const [model, setModel] = useState(MODELS.anthropic[0]); const [newKey, setNewKey] = useState(''); const [err, setErr] = useState('');

  const steps = [{ label: 'Add an AI provider key (or use a free OpenCode model)', done: keys.length > 0, href: '/settings' }, { label: 'Build your first project', done: projects.length > 0 }, { label: 'Optional: connect GitHub to push and deploy', done: false, href: '/settings' }, { label: 'Optional: try the AI Worker', done: false, href: '/worker' }];
  async function load(w: string) { setProjects(await api('GET', `/workspaces/${w}/projects`)); setKeys(await api('GET', `/workspaces/${w}/provider-keys`)); }
  useEffect(() => {
    if (!getToken()) { r.replace('/login'); return; }
    loadOpencodeModels();
    api('GET', '/me').then(m => { setMe(m); const w = m.workspaces.find((x: any) => x.id === localStorage.getItem('bloom_ws'))?.id ?? m.workspaces[0].id; setWid(w); return load(w); }).catch(x => setErr(x.message));
  }, [r]);
  const ws = me?.workspaces.find((w: any) => w.id === wid);
  function switchWs(id: string) { setWid(id); localStorage.setItem('bloom_ws', id); load(id).catch(x => setErr(x.message)); }

  async function create(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    try {
      const name = prompt.trim().split(/\s+/).slice(0, 5).join(' ').slice(0, 60) || 'Untitled';
      const p = await api('POST', `/workspaces/${wid}/projects`, { name, description: prompt, ...(tpl ? { template: tpl } : {}) });
      sessionStorage.setItem(`bloom_initial_${p.id}`, JSON.stringify({ prompt, provider: prov, model }));
      r.push(`/projects/${p.id}`);
    } catch (x: any) { setErr(x.message); }
  }
  async function saveKey() { try { await api('PUT', `/workspaces/${wid}/provider-keys/${prov}`, { apiKey: newKey }); setNewKey(''); await load(wid); } catch (x: any) { setErr(x.message); } }
  const [impRepo, setImpRepo] = useState(''); const [impBranch, setImpBranch] = useState('main'); const [importing, setImporting] = useState(false);
  async function importGh(e: React.FormEvent) { e.preventDefault(); setErr(''); setImporting(true); try { const p = await api('POST', `/workspaces/${wid}/projects/import-github`, { repo: impRepo.trim(), branch: impBranch.trim() || 'main' }); r.push(`/projects/${p.id}`); } catch (x: any) { setErr(x.message); } finally { setImporting(false); } }
  const [tpls, setTpls] = useState<any[]>([]); const [tpl, setTpl] = useState(''); useEffect(() => { api('GET', '/templates').then(setTpls).catch(() => {}); }, []);
  async function createFromTemplate() { setErr(''); try { const t = tpls.find(x => x.id === tpl); const p = await api('POST', `/workspaces/${wid}/projects`, { name: t?.name ?? 'Project', template: tpl }); r.push(`/projects/${p.id}`); } catch (x: any) { setErr(x.message); } }
  const hasKey = keys.some(k => k.provider === prov);

  return (
    <div role="main" className="mx-auto max-w-5xl space-y-6 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">🌸 Bloom</h1>
        <div className="flex items-center gap-3 text-sm text-[var(--muted)]">
          {me && <select aria-label="Workspace" className="input !w-auto !py-1" value={wid} onChange={e => switchWs(e.target.value)}>{me.workspaces.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}
          {ws && <span>{ws.role} · {ws.plan} · {ws.credits} credits</span>}
          <Link href="/worker" className="btn-ghost">AI Worker</Link>
          <Link href="/settings" className="btn-ghost">Settings</Link>
          <button className="btn-ghost" onClick={() => { api('POST', '/auth/logout').catch(() => {}); setToken(null); r.push('/login'); }}>Sign out</button>
        </div>
      </header>
      {me && !me.emailVerified && <p className="rounded-lg bg-yellow-500/10 p-2 text-sm text-yellow-200">Please verify your email — check your inbox for the link.</p>}
      {err && <p role="alert" className="text-sm text-red-400">{err}</p>}
      {me && !dismissed && (steps.some(x => !x.done)) && <section className="panel space-y-2 p-4" data-testid="onboarding"><div className="flex items-center"><h2 className="font-medium">Get started</h2><button className="btn-ghost ml-auto" onClick={() => { localStorage.setItem('bloom_onboarded', '1'); setDismissed(true); }}>Dismiss</button></div>
        <ol className="space-y-1 text-sm">{steps.map(x => <li key={x.label} className={x.done ? 'text-[var(--muted)] line-through' : ''}>{x.done ? '✓' : '○'} {x.href && !x.done ? <Link className="underline" href={x.href}>{x.label}</Link> : x.label}</li>)}</ol>
        <p className="text-xs text-[var(--muted)]">Tip: no API key? Pick the <b>opencode</b> provider for free models. Need help? See the README / docs/OPERATIONS.md, or open an issue at your deployment's support address.</p></section>}
      <form onSubmit={create} className="panel space-y-3 p-5">
        <h2 className="font-medium">What do you want to build?</h2>
        <textarea aria-label="What do you want to build?" className="input min-h-28" required placeholder="A todo app with a Node/Express API and a clean responsive UI…" value={prompt} onChange={e => setPrompt(e.target.value)} />
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Provider" className="input !w-auto" value={prov} onChange={e => { setProv(e.target.value); setModel(MODELS[e.target.value][0]); }}>{Object.keys(MODELS).map(p => <option key={p}>{p}</option>)}</select>
          <select aria-label="Model" className="input !w-auto" value={model} onChange={e => setModel(e.target.value)}>{MODELS[prov].map(m => <option key={m}>{m}</option>)}</select>
          <select aria-label="Starter template" className="input !w-auto" value={tpl} onChange={e => setTpl(e.target.value)}><option value="">Start from scratch</option>{tpls.filter(t => !t.addon).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          {tpl && <button type="button" className="btn-ghost" onClick={createFromTemplate}>Create without AI</button>}
          <button className="btn ml-auto" disabled={!hasKey}>Build it</button>
        </div>
        {!hasKey && <div className="flex gap-2"><input aria-label="Provider API key" className="input" type="password" placeholder={`Add your ${prov} API key (stored encrypted, never shown again)`} value={newKey} onChange={e => setNewKey(e.target.value)} />
          <button type="button" className="btn-ghost whitespace-nowrap" disabled={newKey.length < 8} onClick={saveKey}>Save key</button></div>}
      </form>
      <section>
        <h2 className="mb-3 font-medium">Projects</h2>
        <form onSubmit={importGh} className="panel mb-4 flex flex-wrap items-center gap-2 p-3 text-sm"><b>Import from GitHub</b><input className="input !w-56" aria-label="GitHub repository" placeholder="owner/name" value={impRepo} onChange={e => setImpRepo(e.target.value)} /><input className="input !w-32" aria-label="GitHub branch" placeholder="main" value={impBranch} onChange={e => setImpBranch(e.target.value)} /><button className="btn" disabled={!/^[\w.-]+\/[\w.-]+$/.test(impRepo.trim()) || importing}>{importing ? 'Importing…' : 'Import'}</button><span className="text-xs text-[var(--muted)]">Requires the GitHub integration in Settings.</span></form>
        {projects.length > 3 && <input aria-label="Search projects" className="input mb-3 !w-64" placeholder="Search projects…" value={q} onChange={e => setQ(e.target.value)} />}
        {projects.length === 0 ? <p className="text-sm text-[var(--muted)]">No projects yet.</p> :
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{projects.filter(p => !q || `${p.name} ${p.description ?? ''}`.toLowerCase().includes(q.toLowerCase())).map(p => (
            <div key={p.id} className="panel p-4 hover:border-[var(--accent)]" data-testid="project-card">
              <Link href={`/projects/${p.id}`} className="block"><div className="font-medium">{p.name}</div><div className="line-clamp-2 text-sm text-[var(--muted)]">{p.description}</div></Link>
              <div className="mt-2 flex items-center gap-2 text-xs text-[var(--muted)]"><span>{new Date(p.updatedAt).toLocaleString()}</span>
                <button className="btn-ghost ml-auto !py-0" aria-label={`Rename ${p.name}`} onClick={async () => { const n = window.prompt('New project name', p.name); if (n?.trim()) { try { await api('PATCH', `/projects/${p.id}`, { name: n }); await load(wid); } catch (e: any) { setErr(e.message); } } }}>Rename</button>
                {ws && ['OWNER', 'ADMIN'].includes(ws.role) && <button className="btn-ghost !py-0" aria-label={`Delete ${p.name}`} onClick={async () => { if (window.confirm(`Delete "${p.name}" and all its files? This cannot be undone.`)) { try { await api('DELETE', `/projects/${p.id}`); await load(wid); } catch (e: any) { setErr(e.message); } } }}>Delete</button>}</div></div>))}</div>}
      </section>
    </div>
  );
}
