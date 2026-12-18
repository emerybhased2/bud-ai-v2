'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, download } from '@/lib/api';

type Status = { branch: string; clean: boolean; files: { x: string; y: string; path: string }[] };
export function GitPanel({ projectId, onFilesChanged }: { projectId: string; onFilesChanged: () => void }) {
  const [st, setSt] = useState<Status | null>(null); const [log, setLog] = useState<any[]>([]); const [branches, setBranches] = useState<any[]>([]);
  const [msg, setMsg] = useState(''); const [info, setInfo] = useState(''); const [err, setErr] = useState(''); const [diff, setDiff] = useState<{ title: string; text: string } | null>(null);
  const [nb, setNb] = useState(''); const [merge, setMerge] = useState(''); const [proj, setProj] = useState<any>(null);
  const [repo, setRepo] = useState(''); const [create, setCreate] = useState(''); const [priv, setPriv] = useState(true); const [prTitle, setPrTitle] = useState(''); const [prBase, setPrBase] = useState('main');
  const load = useCallback(async () => {
    try { const [s, l, b, p] = await Promise.all([api('GET', `/projects/${projectId}/git/status`), api('GET', `/projects/${projectId}/git/log`), api('GET', `/projects/${projectId}/git/branches`), api('GET', `/projects/${projectId}`)]); setSt(s); setLog(l); setBranches(b); setProj(p); }
    catch (e: any) { setErr(e.message); }
  }, [projectId]);
  useEffect(() => { load(); }, [load]);
  const act = async (label: string, fn: () => Promise<any>, refreshFiles = false) => { setErr(''); setInfo(''); try { await fn(); setInfo(label); await load(); if (refreshFiles) onFilesChanged(); } catch (e: any) { setErr(e.message); } };
  const showDiff = async (title: string, qs: string) => { try { setDiff({ title, text: (await api('GET', `/projects/${projectId}/git/diff?${qs}`)).diff || '(no changes)' }); } catch (e: any) { setErr(e.message); } };
  const cur = st?.branch ?? '';
  return <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-sm" data-testid="git-panel">
    {err && <p role="alert" className="rounded bg-red-500/10 p-2 text-red-300">{err}</p>}{info && <p role="status" className="rounded bg-green-500/10 p-2 text-green-300">{info}</p>}
    <section className="panel space-y-2 p-3"><div className="flex items-center gap-2"><h2 className="font-medium">Changes</h2><span className="rounded bg-white/10 px-2 py-0.5 text-xs">branch: {cur || '…'}</span>
      <button className="btn-ghost ml-auto" onClick={() => showDiff('All changes', '')}>View diff</button><button className="btn-ghost" onClick={() => download(`/projects/${projectId}/export.zip`, 'project.zip').catch(e => setErr(e.message))}>Download ZIP</button></div>
      {st && (st.clean ? <p className="text-[var(--muted)]">Working tree clean.</p> : <ul className="space-y-1">{st.files.map(f => <li key={f.path} className="flex items-center gap-2"><code className="w-8 text-[var(--accent)]">{(f.x + f.y).trim() || '??'}</code><button className="truncate text-left hover:underline" onClick={() => showDiff(f.path, `path=${encodeURIComponent(f.path)}`)}>{f.path}</button>
        <button className="btn-ghost ml-auto !py-0" aria-label={`Discard ${f.path}`} onClick={() => confirm(`Discard changes to ${f.path}?`) && act('Discarded', () => api('POST', `/projects/${projectId}/git/discard`, { path: f.path }), true)}>discard</button></li>)}</ul>)}
      <div className="flex gap-2"><input className="input" aria-label="Commit message" placeholder="Commit message" value={msg} onChange={e => setMsg(e.target.value)} />
        <button className="btn" disabled={!msg.trim() || st?.clean} onClick={() => act('Committed', async () => { await api('POST', `/projects/${projectId}/git/commit`, { message: msg }); setMsg(''); })}>Commit all</button></div></section>
    {diff && <section className="panel p-3"><div className="mb-1 flex"><b>{diff.title}</b><button className="btn-ghost ml-auto !py-0" onClick={() => setDiff(null)}>close</button></div>
      <pre className="max-h-72 overflow-auto text-xs">{diff.text.split('\n').map((l, i) => <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'text-green-300' : l.startsWith('-') && !l.startsWith('---') ? 'text-red-300' : l.startsWith('@@') ? 'text-sky-300' : ''}>{l || ' '}</div>)}</pre></section>}
    <section className="panel space-y-2 p-3"><h2 className="font-medium">Branches</h2>
      <ul className="space-y-1">{branches.map(b => <li key={b.name} className="flex items-center gap-2"><span className={b.current ? 'font-semibold' : ''}>{b.current ? '● ' : ''}{b.name}</span><code className="text-xs text-[var(--muted)]">{b.sha}</code>
        {!b.current && <><button className="btn-ghost ml-auto !py-0" onClick={() => act(`Switched to ${b.name}`, () => api('POST', `/projects/${projectId}/git/checkout`, { branch: b.name }), true)}>checkout</button>
          <button className="btn-ghost !py-0" onClick={() => act(`Merged ${b.name}`, () => api('POST', `/projects/${projectId}/git/merge`, { branch: b.name }), true)}>merge into {cur}</button>
          <button className="btn-ghost !py-0" onClick={() => confirm(`Delete branch ${b.name}?`) && act('Deleted', () => api('DELETE', `/projects/${projectId}/git/branches/${encodeURIComponent(b.name)}`))}>delete</button></>}</li>)}</ul>
      <div className="flex gap-2"><input className="input" aria-label="New branch name" placeholder="new-branch" value={nb} onChange={e => setNb(e.target.value)} /><button className="btn" disabled={!nb} onClick={() => act(`Created ${nb}`, async () => { await api('POST', `/projects/${projectId}/git/branches`, { name: nb, checkout: true }); setNb(''); })}>Create &amp; switch</button></div></section>
    <section className="panel space-y-2 p-3"><h2 className="font-medium">GitHub</h2>
      {proj?.githubRepo ? <>
        <p>Linked to <a className="underline" target="_blank" rel="noreferrer" href={`https://github.com/${proj.githubRepo}`}>{proj.githubRepo}</a> (default branch {proj.githubBranch})</p>
        <div className="flex flex-wrap gap-2"><button className="btn" onClick={() => act('Pushed', () => api('POST', `/projects/${projectId}/git/push`, {}))}>Push</button>
          <button className="btn-ghost" onClick={() => confirm('Force push overwrites the remote branch. Continue?') && act('Force-pushed', () => api('POST', `/projects/${projectId}/git/push`, { force: true }))}>Force push</button>
          <button className="btn-ghost" onClick={() => act('Pulled', () => api('POST', `/projects/${projectId}/git/pull`, {}), true)}>Pull</button></div>
        <div className="flex gap-2"><input className="input" aria-label="PR title" placeholder={`Pull request title (head: ${cur})`} value={prTitle} onChange={e => setPrTitle(e.target.value)} /><input className="input !w-28" aria-label="PR base" value={prBase} onChange={e => setPrBase(e.target.value)} />
          <button className="btn" disabled={!prTitle} onClick={() => act('', async () => { const r = await api('POST', `/projects/${projectId}/github/pr`, { title: prTitle, head: cur, base: prBase }); setInfo(`PR #${r.number}: ${r.url}`); setPrTitle(''); })}>Open PR</button></div></>
      : <><p className="text-[var(--muted)]">Connect GitHub in Settings → Integrations first, then link or create a repository.</p>
        <div className="flex gap-2"><input className="input" aria-label="Existing repo" placeholder="owner/name" value={repo} onChange={e => setRepo(e.target.value)} /><button className="btn" disabled={!repo} onClick={() => act('Linked', () => api('PUT', `/projects/${projectId}/github`, { repo }))}>Link</button></div>
        <div className="flex items-center gap-2"><input className="input" aria-label="New repo name" placeholder="new-repo-name" value={create} onChange={e => setCreate(e.target.value)} /><label className="flex items-center gap-1 whitespace-nowrap"><input type="checkbox" checked={priv} onChange={e => setPriv(e.target.checked)} />private</label>
          <button className="btn" disabled={!create} onClick={() => act('Created & linked', () => api('PUT', `/projects/${projectId}/github`, { create, private: priv }))}>Create repo</button></div></>}</section>
    <section className="panel p-3"><h2 className="mb-1 font-medium">History</h2>{log.length === 0 ? <p className="text-[var(--muted)]">No commits yet.</p> : <ul className="space-y-1">{log.map(c => <li key={c.sha} className="flex gap-2"><code className="text-[var(--accent)]">{c.sha.slice(0, 7)}</code><button className="truncate text-left hover:underline" onClick={() => showDiff(`${c.sha.slice(0, 7)} ${c.subject}`, `sha=${c.sha}`)}>{c.subject}</button><span className="ml-auto whitespace-nowrap text-xs text-[var(--muted)]">{c.author} · {new Date(c.date).toLocaleDateString()}</span></li>)}</ul>}</section>
  </div>;
}
