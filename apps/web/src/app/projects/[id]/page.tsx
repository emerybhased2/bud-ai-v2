'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { api, getToken, streamEvents, screenshot, MODELS, loadOpencodeModels } from '@/lib/api';
import { GitPanel } from '@/components/GitPanel';
import { DeployPanel } from '@/components/DeployPanel';
const Terminal = dynamic(() => import('@/components/Terminal'), { ssr: false });
const Monaco = dynamic(() => import('@monaco-editor/react'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--muted)]">Loading editor…</div> });

type Item = { kind: 'user' | 'text' | 'tool' | 'error' | 'note' | 'approval'; text: string; tool?: string; done?: boolean; isError?: boolean; id?: string; stream?: boolean; decided?: 'approved' | 'denied' };
const LANG: Record<string, string> = { ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', json: 'json', html: 'html', css: 'css', md: 'markdown', py: 'python', go: 'go', sql: 'sql', yml: 'yaml', yaml: 'yaml', sh: 'shell' };
const langOf = (p: string) => LANG[p.split('.').pop() ?? ''] ?? 'plaintext';
const VIEWPORTS = { desktop: '100%', tablet: '768px', mobile: '390px' } as const;

/** Inline same-project css/js into index.html so the static preview works from srcDoc. */
function buildPreview(files: Record<string, string>): string | null {
  const html = files['index.html']; if (html == null) return null;
  return html
    .replace(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/g, (m, h) => files[h.replace(/^\.?\//, '')] != null ? `<style>${files[h.replace(/^\.?\//, '')]}</style>` : m)
    .replace(/<script([^>]*)src=["']([^"']+\.js)["']([^>]*)><\/script>/g, (m, a, s, b) => files[s.replace(/^\.?\//, '')] != null ? `<script${a}${b}>${files[s.replace(/^\.?\//, '')].replace(/<\/script/gi, '<\\/script')}</script>` : m);
}

export default function Workbench() {
  const { id } = useParams<{ id: string }>(); const router = useRouter();
  const [files, setFiles] = useState<string[]>([]); const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string[]>([]); const [active, setActive] = useState<string | null>(null);
  const [buffers, setBuffers] = useState<Record<string, string>>({}); const [saved, setSaved] = useState<Record<string, string>>({});
  const [items, setItems] = useState<Item[]>([]); const [prompt, setPrompt] = useState('');
  const [prov, setProv] = useState('anthropic'); const [model, setModel] = useState(MODELS.anthropic[0]);
  const [running, setRunning] = useState(false); const runId = useRef<string | null>(null); const ac = useRef<AbortController | null>(null);
  const [view, setView] = useState<'code' | 'preview' | 'git' | 'deploy'>('code'); const [vp, setVp] = useState<keyof typeof VIEWPORTS>('desktop');
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [showTerm, setShowTerm] = useState(false); const [live, setLive] = useState<string | null>(null); const [port, setPort] = useState(3000); const [liveErr, setLiveErr] = useState('');
  const [mode, setMode] = useState<'files' | 'content'>('files'); const [hits, setHits] = useState<{ path: string; line: number; text: string }[]>([]);
  const [cps, setCps] = useState<any[]>([]); const chatEnd = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const loadFiles = useCallback(async () => setFiles((await api('GET', `/projects/${id}/files`)).map((f: any) => f.path)), [id]);
  const loadCps = useCallback(async () => setCps(await api('GET', `/projects/${id}/checkpoints`)), [id]);
  const readFile = useCallback(async (p: string) => { const f = await api('GET', `/projects/${id}/file?path=${encodeURIComponent(p)}`); setBuffers(b => ({ ...b, [p]: f.content })); setSaved(s => ({ ...s, [p]: f.content })); }, [id]);

  const openFile = useCallback(async (p: string) => { setOpen(o => o.includes(p) ? o : [...o, p]); setActive(p); setView('code'); if (buffers[p] == null) await readFile(p); }, [buffers, readFile]);
  const closeTab = (p: string) => { setOpen(o => { const n = o.filter(x => x !== p); if (active === p) setActive(n.at(-1) ?? null); return n; }); };
  const dirty = (p: string) => buffers[p] != null && buffers[p] !== saved[p];
  async function save(p = active) { if (!p || !dirty(p)) return; await api('PUT', `/projects/${id}/file`, { path: p, content: buffers[p] }); setSaved(s => ({ ...s, [p]: buffers[p] })); }

  async function openLive() { setLiveErr(''); try { const r = await api('POST', `/projects/${id}/preview`, { port }); setLive(r.url); } catch (e: any) { setLiveErr(e.message); } }
  useEffect(() => { loadOpencodeModels(); }, []);
  const [vrep, setVrep] = useState<any>(null); const [validating, setValidating] = useState(false); const [tpls, setTpls] = useState<any[]>([]);
  useEffect(() => { api('GET', '/templates').then(setTpls).catch(() => {}); }, []);
  async function validate(install = false) { setValidating(true); setVrep(null); try { setVrep(await api('POST', `/projects/${id}/validate`, { install })); } catch (e: any) { setVrep({ ok: false, summary: e.message, checks: [] }); } finally { setValidating(false); } }
  async function addTemplate(tid: string) { if (!tid) return; try { const r = await api('POST', `/projects/${id}/templates/${tid}`, {}); await loadFiles(); alert(`Added ${r.created.length} file(s)${r.skipped.length ? `; kept ${r.skipped.length} existing` : ''}`); } catch (e: any) { alert(e.message); } }
  const [inspecting, setInspecting] = useState(false);
  const inspectBody = () => ({ mode: live ? 'live' : 'static', port, width: VIEWPORTS[vp] === '100%' ? 1280 : parseInt(String(VIEWPORTS[vp]), 10) || 1280 });
  async function takeScreenshot() { setInspecting(true); setLiveErr(''); try { await screenshot(id, inspectBody()); } catch (e: any) { setLiveErr(e.message); } finally { setInspecting(false); } }
  async function debugWithAi() {
    setInspecting(true); setLiveErr('');
    try { const r = await api('POST', `/projects/${id}/inspect`, inspectBody()); setPrompt(`The preview looks wrong. Here is a report from a headless browser. Find and fix the problems.\n\n${r.report}`); }
    catch (e: any) { setLiveErr(e.message); } finally { setInspecting(false); }
  }
  async function refreshPreview() {
    const all: Record<string, string> = {};
    await Promise.all(files.filter(f => /\.(html|css|js)$/.test(f) && !f.includes('node_modules')).map(async f => { all[f] = (await api('GET', `/projects/${id}/file?path=${encodeURIComponent(f)}`)).content; }));
    for (const [p, c] of Object.entries(buffers)) if (p in all) all[p] = c;
    setPreviewSrc(buildPreview(all));
  }

  /** Apply one server event to the chat transcript. */
  const apply = useCallback(({ event, data }: { event: string; data: any }) => {
    if (event === 'run') runId.current = data.id;
    else if (event === 'text_delta') setItems(i => { const l = i.at(-1); return l?.kind === 'text' && l.stream ? [...i.slice(0, -1), { ...l, text: l.text + data.delta }] : [...i, { kind: 'text', text: data.delta, stream: true }]; });
    else if (event === 'text') setItems(i => { const l = i.at(-1); return l?.kind === 'text' && l.stream ? [...i.slice(0, -1), { kind: 'text', text: data.text }] : [...i, { kind: 'text', text: data.text }]; });
    else if (event === 'tool_start') setItems(i => [...i, { kind: 'tool', id: data.call.id, tool: data.call.name, text: summarize(data.call) }]);
    else if (event === 'tool_result') setItems(i => i.map(x => x.id === data.call.id && x.kind === 'tool' ? { ...x, done: true, isError: data.isError, text: x.text + (data.call.name === 'run_command' || data.isError ? `\n${data.result.slice(0, 1500)}` : '') } : x));
    else if (event === 'approval_required') setItems(i => [...i, { kind: 'approval', id: data.call.id, tool: data.call.name, text: `${data.call.args?.command ?? ''}\nReason: ${data.reason}` }]);
    else if (event === 'retry') setItems(i => [...i, { kind: 'note', text: `Provider hiccup — retrying in ${Math.round(data.delayMs / 1000)}s (attempt ${data.attempt})` }]);
    else if (event === 'error') setItems(i => [...i, { kind: 'error', text: data.error }]);
    else if (event === 'done' && data.reason !== 'completed') setItems(i => [...i, { kind: 'note', text: `Run ended: ${data.reason}${data.error ? ` — ${data.error}` : ''}` }]);
    else if (event === 'files_synced') { loadFiles(); open.forEach(p => readFile(p)); }
  }, [loadFiles, open, readFile]);

  async function watch(rid: string) {
    setRunning(true); runId.current = rid; const a = new AbortController(); ac.current = a;
    try { await streamEvents(rid, apply, a.signal); } catch (e: any) { if (e.name !== 'AbortError') setItems(i => [...i, { kind: 'error', text: e.message }]); }
    finally { setRunning(false); runId.current = null; loadFiles(); }
  }
  async function run(text: string, provider = prov, mdl = model) {
    if (!text.trim() || running) return;
    setItems(i => [...i, { kind: 'user', text }]); setPrompt('');
    try { const { runId: rid } = await api('POST', `/projects/${id}/runs`, { prompt: text, provider, model: mdl }); await watch(rid); }
    catch (e: any) { setItems(i => [...i, { kind: 'error', text: e.message }]); }
  }
  async function decide(callId: string, approve: boolean) {
    if (!runId.current) return; await api('POST', `/runs/${runId.current}/approvals/${callId}`, { approve });
    setItems(i => i.map(x => x.kind === 'approval' && x.id === callId ? { ...x, decided: approve ? 'approved' : 'denied' } : x));
  }
  function stop() { if (runId.current) api('POST', `/runs/${runId.current}/abort`).catch(() => {}); }

  useEffect(() => { if (!getToken()) router.replace('/login'); }, [router]);
  useEffect(() => { loadFiles().catch(() => {}); loadCps().catch(() => {}); }, [loadFiles, loadCps]);
  useEffect(() => { // restore saved conversation (and re-attach to a run that is still going)
    const hadInitial = !!sessionStorage.getItem(`bloom_initial_${id}`); // the other effect consumes it, so read it now
    api('GET', `/projects/${id}/conversation`).then(async (c: any) => {
      const out: Item[] = []; const results = new Map<string, any>();
      for (const m of c.messages) if (m.role === 'tool') results.set(m.toolCallId, m);
      for (const m of c.messages) {
        if (m.role === 'user') out.push({ kind: 'user', text: m.content });
        else if (m.role === 'assistant') { if (m.content) out.push({ kind: 'text', text: m.content }); for (const t of m.toolCalls ?? []) { const r = results.get(t.id); out.push({ kind: 'tool', id: t.id, tool: t.name, done: !!r, isError: r?.content?.startsWith('Error:'), text: summarize(t) + (t.name === 'run_command' && r ? `\n${r.content.slice(0, 1500)}` : '') }); } }
      }
      if (!hadInitial) setItems(out);
      if (c.activeRunId && !hadInitial && !runId.current) { const r = await api('GET', `/runs/${c.activeRunId}`); setItems(i => [...i, { kind: 'user', text: r.prompt }]); watch(c.activeRunId); }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    if (started.current) return; started.current = true;
    const raw = sessionStorage.getItem(`bloom_initial_${id}`); if (!raw) return;
    sessionStorage.removeItem(`bloom_initial_${id}`); const s = JSON.parse(raw);
    setProv(s.provider); setModel(s.model); run(s.prompt, s.provider, s.model);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: 'smooth' }); }, [items]);
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); } }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); });
  useEffect(() => { if (view === 'preview') refreshPreview(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [view, files]);

  const shown = useMemo(() => files.filter(f => f.toLowerCase().includes(filter.toLowerCase())), [files, filter]);

  async function newFile() {
    const p = window.prompt('New file path (e.g. src/app.js)'); if (!p) return;
    try { await api('PUT', `/projects/${id}/file`, { path: p, content: '' }); await loadFiles(); await openFile(p); } catch (e: any) { alert(e.message); }
  }
  async function renameFile(p: string) {
    const n = window.prompt('Rename to', p); if (!n || n === p) return;
    try { const f = await api('GET', `/projects/${id}/file?path=${encodeURIComponent(p)}`); await api('PUT', `/projects/${id}/file`, { path: n, content: buffers[p] ?? f.content }); await api('DELETE', `/projects/${id}/file?path=${encodeURIComponent(p)}`);
      closeTab(p); setBuffers(b => { const { [p]: _, ...rest } = b; return rest; }); await loadFiles(); await openFile(n); } catch (e: any) { alert(e.message); }
  }
  async function deleteFile(p: string) {
    if (!confirm(`Delete ${p}?`)) return; await api('DELETE', `/projects/${id}/file?path=${encodeURIComponent(p)}`); closeTab(p); await loadFiles();
  }
  useEffect(() => { if (mode !== 'content' || filter.length < 2) { setHits([]); return; } const t = setTimeout(() => api('GET', `/projects/${id}/search?q=${encodeURIComponent(filter)}`).then(setHits).catch(() => setHits([])), 250); return () => clearTimeout(t); }, [mode, filter, id]);
  async function makeCheckpoint() { await api('POST', `/projects/${id}/checkpoints`, { label: `Checkpoint ${new Date().toLocaleTimeString()}` }); loadCps(); }
  async function restore(cid: string) {
    if (!confirm('Restore this checkpoint? Current files will be replaced.')) return;
    await api('POST', `/projects/${id}/checkpoints/${cid}/restore`); setBuffers({}); setSaved({}); setOpen([]); setActive(null); loadFiles();
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-2 text-sm">
        <Link href="/dashboard" className="font-semibold">🌸 Bloom</Link>
        <div className="ml-4 flex gap-1">{(['code', 'preview', 'git', 'deploy'] as const).map(v => <button key={v} className={`btn-ghost ${view === v ? '!border-[var(--accent)]' : ''}`} onClick={() => setView(v)}>{{ code: 'Code', preview: 'Preview', git: 'Git', deploy: 'Deploy' }[v]}</button>)}</div>
        <div className="ml-auto flex items-center gap-2">
          <button className={`btn-ghost ${showTerm ? '!border-[var(--accent)]' : ''}`} onClick={() => setShowTerm(t => !t)}>Terminal</button>
          <select aria-label="Add template" className="input !w-auto !py-1" value="" onChange={e => addTemplate(e.target.value)}><option value="">Add template…</option>{tpls.map(t => <option key={t.id} value={t.id}>{t.addon ? '＋ ' : ''}{t.name}</option>)}</select>
          <button className="btn-ghost" disabled={validating} onClick={() => validate()}>{validating ? 'Validating…' : 'Validate'}</button>
          <button className="btn-ghost" onClick={makeCheckpoint}>＋ Checkpoint</button>
          <select className="input !w-auto !py-1" value="" onChange={e => e.target.value && restore(e.target.value)} aria-label="Restore checkpoint">
            <option value="">Restore…</option>{cps.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
          <a className="btn-ghost" href="#" onClick={e => { e.preventDefault(); exportJson(files, id); }}>Export</a>
        </div>
      </header>
      <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: '220px 1fr 380px' }}>
        <aside className="overflow-auto border-r border-[var(--line)] p-2 text-sm">
          <div className="mb-2 flex gap-1"><input className="input !py-1" aria-label="Search" placeholder={mode === 'files' ? 'Filter files…' : 'Search in files…'} value={filter} onChange={e => setFilter(e.target.value)} />
            <button className="btn-ghost" aria-label={mode === 'files' ? 'Switch to content search' : 'Switch to filename filter'} title="Toggle filename / content search" onClick={() => setMode(m => m === 'files' ? 'content' : 'files')}>{mode === 'files' ? 'Aa' : '⌕'}</button><button className="btn-ghost" aria-label="New file" onClick={newFile}>＋</button></div>
          {mode === 'content' ? (hits.length === 0 ? <p className="p-2 text-[var(--muted)]">{filter.length < 2 ? 'Type 2+ characters' : 'No matches'}</p> : hits.map((h, i) => <button key={i} onClick={() => openFile(h.path)} className="block w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-white/5" title={h.text}><b>{h.path}:{h.line}</b> {h.text.trim()}</button>))
          : <>{shown.length === 0 && <p className="p-2 text-[var(--muted)]">No files yet. Ask Bloom to build something →</p>}
            {shown.map(f => <div key={f} className={`group flex items-center rounded hover:bg-white/5 ${f === active ? 'bg-white/10' : ''}`}><button onClick={() => openFile(f)} className="min-w-0 flex-1 truncate px-2 py-1 text-left" title={f}>{f}</button>
              <button aria-label={`Rename ${f}`} className="hidden px-1 text-[var(--muted)] group-hover:block" onClick={() => renameFile(f)}>✎</button><button aria-label={`Delete ${f}`} className="hidden px-1 text-[var(--muted)] group-hover:block" onClick={() => deleteFile(f)}>🗑</button></div>)}</>}
        </aside>
        <main className="flex min-w-0 flex-col">
          {view === 'git' ? <GitPanel projectId={id} onFilesChanged={() => { setBuffers({}); setSaved({}); setOpen([]); setActive(null); loadFiles(); }} /> : view === 'deploy' ? <DeployPanel projectId={id} /> : view === 'code' ? (<>
            <div className="flex overflow-x-auto border-b border-[var(--line)] text-sm">{open.map(p => (
              <div key={p} className={`flex items-center gap-2 border-r border-[var(--line)] px-3 py-1.5 ${p === active ? 'bg-white/10' : ''}`}>
                <button onClick={() => setActive(p)}>{p.split('/').pop()}{dirty(p) ? ' ●' : ''}</button><button aria-label={`Close ${p}`} className="text-[var(--muted)]" onClick={() => closeTab(p)}>×</button></div>))}
              {active && dirty(active) && <button className="btn-ghost ml-auto my-1 mr-2" onClick={() => save()}>Save (⌘S)</button>}</div>
            <div className="min-h-0 flex-1">{active ? <Monaco theme="vs-dark" path={active} language={langOf(active)} value={buffers[active] ?? ''} onChange={v => setBuffers(b => ({ ...b, [active]: v ?? '' }))} options={{ minimap: { enabled: false }, fontSize: 13, automaticLayout: true }} />
              : <div className="grid h-full place-items-center text-[var(--muted)]">Select a file to edit</div>}</div>
          </>) : (<>
            <div className="flex gap-1 border-b border-[var(--line)] p-2">{(Object.keys(VIEWPORTS) as (keyof typeof VIEWPORTS)[]).map(k => <button key={k} className={`btn-ghost ${vp === k ? '!border-[var(--accent)]' : ''}`} onClick={() => setVp(k)}>{k}</button>)}
              <input aria-label="Dev server port" className="input !w-24 !py-1" type="number" value={port} onChange={e => setPort(Number(e.target.value))} />
              <button className="btn-ghost" onClick={openLive}>Live (dev server)</button>
              {live && <button className="btn-ghost" onClick={() => { setLive(null); refreshPreview(); }}>Static</button>}
              <button className="btn-ghost ml-auto" disabled={inspecting} onClick={takeScreenshot}>Screenshot</button><button className="btn-ghost" disabled={inspecting} onClick={debugWithAi} title="Inspect the page in a headless browser and send the report to the agent">Debug with AI</button>
              <button className="btn-ghost" onClick={() => live ? setLive(l => l + '') : refreshPreview()}>Reload</button></div>
            {liveErr && <p className="px-3 py-1 text-xs text-red-300">{liveErr}</p>}
            <div className="grid min-h-0 flex-1 place-items-start justify-center overflow-auto bg-[#222] p-3">
              {live ? <iframe title="live preview" src={live} sandbox="allow-scripts allow-forms allow-same-origin" className="h-full min-h-[70vh] bg-white" style={{ width: VIEWPORTS[vp], maxWidth: '100%' }} /> : previewSrc == null ? <p className="p-6 text-[var(--muted)]">No index.html yet. Ask Bloom to start a dev server, then press “Live (dev server)”.</p> :
                <iframe title="preview" sandbox="allow-scripts allow-forms" srcDoc={previewSrc} className="h-full min-h-[70vh] bg-white" style={{ width: VIEWPORTS[vp], maxWidth: '100%' }} />}</div>
          </>)}
          {vrep && <div className="max-h-64 overflow-auto border-t border-[var(--line)] p-3 text-xs" data-testid="validation"><div className="mb-1 flex items-center gap-2"><b className={vrep.ok ? 'text-green-300' : 'text-red-300'}>{vrep.summary}</b>
            {vrep.checks?.some((c: any) => c.id === 'install' && c.status === 'skip') && <button className="btn-ghost !py-0" onClick={() => validate(true)}>Install deps &amp; re-run</button>}
            <button className="btn-ghost ml-auto !py-0" onClick={() => setVrep(null)}>close</button>
            <button className="btn-ghost !py-0" onClick={() => { setPrompt(`Validation of the project reported problems. Fix all failures and re-run validate_project.\n\n${vrep.text ?? vrep.summary}`); }}>Fix with AI</button></div>
            <ul className="space-y-1">{vrep.checks?.map((c: any) => <li key={c.id}><span>{{ pass: '✓', fail: '✗', warn: '⚠', skip: '–' }[c.status as 'pass']} </span><b>{c.name}</b>{c.detail && <pre className="ml-4 whitespace-pre-wrap text-[var(--muted)]">{c.detail}</pre>}</li>)}</ul></div>}
          {showTerm && <div className="h-64 border-t border-[var(--line)]"><Terminal projectId={id} onFilesChanged={loadFiles} /></div>}
        </main>
        <section className="flex min-h-0 flex-col border-l border-[var(--line)]">
          <div className="flex-1 space-y-2 overflow-auto p-3 text-sm" aria-live="polite">
            {items.length === 0 && <p className="text-[var(--muted)]">Describe a change or a feature. Bloom plans, edits files and runs commands in a sandbox.</p>}
            {items.map((it, i) => it.kind === 'user' ? <div key={i} className="ml-6 rounded-lg bg-[var(--accent)]/20 p-2">{it.text}</div>
              : it.kind === 'text' ? <div key={i} className="whitespace-pre-wrap">{it.text}</div>
              : it.kind === 'tool' ? <pre key={i} className={`overflow-auto whitespace-pre-wrap rounded-lg border p-2 text-xs ${it.isError ? 'border-red-500/50' : 'border-[var(--line)]'}`}><b>{it.done ? (it.isError ? '✗' : '✓') : '⏳'} {it.tool}</b> {it.text}</pre>
              : it.kind === 'approval' ? <div key={i} className="space-y-2 rounded-lg border border-yellow-500/50 bg-yellow-500/10 p-2 text-xs"><b>⚠️ Approval needed</b><pre className="whitespace-pre-wrap">{it.text}</pre>
                  {it.decided ? <span>{it.decided}</span> : <div className="flex gap-2"><button className="btn !py-1" onClick={() => decide(it.id!, true)}>Approve</button><button className="btn-ghost" onClick={() => decide(it.id!, false)}>Deny</button></div>}</div>
              : <div key={i} className={`rounded-lg p-2 text-xs ${it.kind === 'error' ? 'bg-red-500/10 text-red-300' : 'bg-yellow-500/10 text-yellow-200'}`}>{it.text}</div>)}
            <div ref={chatEnd} />
          </div>
          <form className="space-y-2 border-t border-[var(--line)] p-3" onSubmit={e => { e.preventDefault(); run(prompt); }}>
            <div className="flex gap-2">
              <select className="input !py-1" value={prov} onChange={e => { setProv(e.target.value); setModel(MODELS[e.target.value][0]); }}>{Object.keys(MODELS).map(p => <option key={p}>{p}</option>)}</select>
              <select className="input !py-1" value={model} onChange={e => setModel(e.target.value)}>{MODELS[prov].map(m => <option key={m}>{m}</option>)}</select></div>
            <textarea className="input min-h-20" placeholder="Ask Bloom to build or change something…" value={prompt} disabled={running} onChange={e => setPrompt(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run(prompt); } }} />
            {running ? <button type="button" className="btn w-full !bg-red-600" onClick={stop}>Stop</button> : <button className="btn w-full" disabled={!prompt.trim()}>Send (⌘↵)</button>}
          </form>
        </section>
      </div>
    </div>
  );
}

function summarize(c: { name: string; args: any }) {
  const a = c.args ?? {};
  return c.name === 'run_command' ? `$ ${a.command}` : a.path ?? '';
}
async function exportJson(files: string[], id: string) {
  const out: Record<string, string> = {};
  for (const p of files) out[p] = (await api('GET', `/projects/${id}/file?path=${encodeURIComponent(p)}`)).content;
  const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: `project-${id}.json` }).click(); URL.revokeObjectURL(url);
}
