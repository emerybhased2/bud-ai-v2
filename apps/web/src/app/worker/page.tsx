'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getToken, streamEvents, MODELS, loadOpencodeModels } from '@/lib/api';

type Tab = 'tasks' | 'skills' | 'memory' | 'automations' | 'machines' | 'channels';
type Item = { kind: 'text' | 'tool' | 'error' | 'note' | 'approval' | 'shot'; text: string; id?: string; tool?: string; done?: boolean; isError?: boolean; decided?: string; n?: number };

export default function WorkerPage() {
  const [wid, setWid] = useState(''); const [role, setRole] = useState(''); const [tab, setTab] = useState<Tab>('tasks'); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { loadOpencodeModels(); api('GET', '/me').then(m => { const w = m.workspaces.find((x: any) => x.id === localStorage.getItem('bloom_ws')) ?? m.workspaces[0]; setWid(w.id); setRole(w.role); }).catch(e => setErr(e.message)); }, []);
  const guard = <A extends any[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => { setErr(''); try { await fn(...a); } catch (e: any) { setErr(e.message); } };
  const note = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 4000); };
  const tabs: Tab[] = ['tasks', 'skills', 'memory', 'automations', 'machines', 'channels'];
  return <main className="mx-auto max-w-5xl space-y-4 p-6">
    <header className="flex items-center gap-3"><Link href="/dashboard" className="btn-ghost">← Projects</Link><h1 className="text-xl font-semibold">AI Worker</h1>
      <nav className="ml-4 flex gap-1" role="tablist">{tabs.map(t => <button key={t} role="tab" data-testid={`wtab-${t}`} className={t === tab ? 'btn' : 'btn-ghost'} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}</nav></header>
    {err && <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 p-2 text-sm text-red-300">{err}</div>}
    {msg && <div role="status" className="rounded border border-emerald-500/40 bg-emerald-500/10 p-2 text-sm text-emerald-300">{msg}</div>}
    {wid && (tab === 'tasks' ? <Tasks wid={wid} guard={guard} /> : tab === 'skills' ? <Skills wid={wid} guard={guard} note={note} /> : tab === 'memory' ? <Memory wid={wid} guard={guard} /> : tab === 'automations' ? <Automations wid={wid} guard={guard} note={note} admin={['OWNER', 'ADMIN'].includes(role)} /> : tab === 'machines' ? <Machines wid={wid} guard={guard} admin={['OWNER', 'ADMIN'].includes(role)} /> : <Channels wid={wid} guard={guard} note={note} />)}
  </main>;
}
type P = { wid: string; guard: <A extends any[]>(fn: (...a: A) => Promise<unknown>) => (...a: A) => Promise<void>; note?: (m: string) => void; admin?: boolean };

function ModelPick({ v, set }: { v: { provider: string; model: string }; set: (x: { provider: string; model: string }) => void }) {
  return <><select aria-label="Provider" className="input" value={v.provider} onChange={e => set({ provider: e.target.value, model: MODELS[e.target.value][0] })}>{Object.keys(MODELS).map(p => <option key={p}>{p}</option>)}</select>
    <select aria-label="Model" className="input" value={v.model} onChange={e => set({ ...v, model: e.target.value })}>{(MODELS[v.provider] ?? []).map(m => <option key={m}>{m}</option>)}</select></>;
}

function Tasks({ wid, guard }: P) {
  const [list, setList] = useState<any[]>([]); const [prompt, setPrompt] = useState(''); const [pm, setPm] = useState({ provider: 'anthropic', model: MODELS.anthropic[0] }); const [autonomy, setAutonomy] = useState('ask'); const [machine, setMachine] = useState(''); const [machines, setMachines] = useState<any[]>([]);
  const [cur, setCur] = useState<any>(null); const [items, setItems] = useState<Item[]>([]); const [shots, setShots] = useState<Record<number, string>>({}); const abort = useRef<AbortController | null>(null);
  const load = useCallback(() => api('GET', `/workspaces/${wid}/worker/tasks`).then(setList).catch(() => {}), [wid]);
  useEffect(() => { load(); api('GET', `/workspaces/${wid}/machines`).then(setMachines).catch(() => {}); }, [wid, load]);
  const fetchShot = async (id: string, n: number) => { const r = await fetch(`/api/worker/tasks/${id}/artifacts/${n}`, { headers: { authorization: `Bearer ${getToken()}` } }); if (r.ok) { const u = URL.createObjectURL(await r.blob()); setShots(s => ({ ...s, [n]: u })); } };
  const apply = (id: string) => ({ event, data }: { event: string; data: any }) => {
    if (event === 'text') setItems(i => [...i, { kind: 'text', text: data.text }]);
    else if (event === 'tool_start') setItems(i => [...i, { kind: 'tool', id: data.call.id, tool: data.call.name, text: JSON.stringify(data.call.args).slice(0, 200) }]);
    else if (event === 'tool_result') setItems(i => i.map(x => x.id === data.call.id && x.kind === 'tool' ? { ...x, done: true, isError: data.isError, text: x.text + `\n→ ${String(data.result).slice(0, 600)}` } : x));
    else if (event === 'approval_required') setItems(i => [...i, { kind: 'approval', id: data.call.id, tool: data.call.name, text: `${data.reason}\n${JSON.stringify(data.call.args).slice(0, 200)}` }]);
    else if (event === 'artifact' && data.kind === 'screenshot') { setItems(i => [...i, { kind: 'shot', text: 'screenshot', n: data.n }]); void fetchShot(id, data.n); }
    else if (event === 'error') setItems(i => [...i, { kind: 'error', text: data.error }]);
    else if (event === 'retry') setItems(i => [...i, { kind: 'note', text: `Provider hiccup — retrying (attempt ${data.attempt})` }]);
  };
  async function watch(t: any) {
    abort.current?.abort(); const a = new AbortController(); abort.current = a; setCur(t); setItems([]); setShots({});
    try { await streamEvents(t.id, apply(t.id), a.signal, `/worker/tasks/${t.id}/events`); } catch (e: any) { if (e.name !== 'AbortError') setItems(i => [...i, { kind: 'error', text: e.message }]); }
    if (!a.signal.aborted) { setCur(await api('GET', `/worker/tasks/${t.id}`)); load(); }
  }
  useEffect(() => () => abort.current?.abort(), []);
  const start = guard(async () => { const t = await api('POST', `/workspaces/${wid}/worker/tasks`, { prompt, ...pm, autonomy, ...(machine ? { machineId: machine } : {}) }); setPrompt(''); await load(); void watch({ ...t, prompt }); });
  const decide = (callId: string, approve: boolean) => guard(async () => { await api('POST', `/worker/tasks/${cur.id}/approvals/${callId}`, { approve }); setItems(i => i.map(x => x.id === callId ? { ...x, decided: approve ? 'approved' : 'denied' } : x)); })();
  return <div className="grid gap-4 md:grid-cols-[1fr_2fr]">
    <section className="panel space-y-2 p-4"><h2 className="font-medium">New task</h2>
      <textarea aria-label="Task prompt" className="input min-h-24 w-full" placeholder="What should the worker do? e.g. Research competitor pricing and summarise it" value={prompt} onChange={e => setPrompt(e.target.value)} />
      <div className="flex flex-wrap gap-2"><ModelPick v={pm} set={setPm} />
        <select aria-label="Autonomy" className="input" value={autonomy} onChange={e => setAutonomy(e.target.value)}><option value="ask">Ask before every browser action</option><option value="auto">Auto (ask only for risky actions)</option></select>
        <select aria-label="Machine" className="input" value={machine} onChange={e => setMachine(e.target.value)}><option value="">No machine</option>{machines.filter(m => !m.revokedAt).map(m => <option key={m.id} value={m.id}>{m.name}{m.online ? ' (online)' : ' (offline)'}</option>)}</select></div>
      <button className="btn" disabled={!prompt.trim()} onClick={start}>Start task</button>
      <h3 className="pt-2 text-sm text-[var(--muted)]">Recent</h3>
      <ul className="space-y-1" data-testid="task-list">{list.map(t => <li key={t.id}><button className="w-full truncate text-left text-sm hover:underline" onClick={() => void watch(t)}><span className="text-[var(--muted)]">{t.status}</span> · {t.prompt}</button></li>)}</ul></section>
    <section className="panel space-y-2 p-4" data-testid="task-view">{!cur ? <p className="text-sm text-[var(--muted)]">Start or pick a task to watch it work.</p> : <>
      <div className="flex items-center gap-2"><b className="truncate">{cur.prompt}</b><span data-testid="task-status" className="ml-auto text-sm text-[var(--muted)]">{cur.status}</span>
        {cur.status === 'RUNNING' && <button className="btn-ghost" onClick={guard(async () => { await api('POST', `/worker/tasks/${cur.id}/abort`); })}>Stop</button>}</div>
      <div className="space-y-2">{items.map((x, k) => x.kind === 'approval'
        ? <div key={k} className="rounded border border-amber-500/50 bg-amber-500/10 p-2 text-sm" data-testid="approval"><b>Approval needed: {x.tool}</b><pre className="whitespace-pre-wrap text-xs">{x.text}</pre>
            {x.decided ? <i>{x.decided}</i> : <div className="flex gap-2"><button className="btn" onClick={() => decide(x.id!, true)}>Approve</button><button className="btn-ghost" onClick={() => decide(x.id!, false)}>Deny</button></div>}</div>
        : x.kind === 'shot' ? <div key={k}>{x.n !== undefined && shots[x.n] ? <img alt={`screenshot ${x.n}`} src={shots[x.n]} className="max-h-72 rounded border border-[var(--line)]" /> : <i className="text-xs">loading screenshot…</i>}</div>
        : <pre key={k} className={`whitespace-pre-wrap text-sm ${x.kind === 'tool' ? 'text-[var(--muted)]' : x.kind === 'error' ? 'text-red-400' : ''}`}>{x.kind === 'tool' ? `🔧 ${x.tool} ${x.text}${x.done ? '' : ' …'}` : x.text}</pre>)}</div>
      {cur.result && <div className="rounded border border-[var(--line)] p-2" data-testid="task-result"><b className="text-xs text-[var(--muted)]">Result</b><pre className="whitespace-pre-wrap text-sm">{cur.result}</pre></div>}
      {cur.error && <p className="text-sm text-red-400">{cur.error}</p>}</>}</section></div>;
}

function Skills({ wid, guard, note }: P) {
  const [rows, setRows] = useState<any[]>([]); const [f, setF] = useState({ name: '', description: '', instructions: '', triggers: '' }); const load = useCallback(() => api('GET', `/workspaces/${wid}/skills`).then(setRows), [wid]); useEffect(() => { load().catch(() => {}); }, [load]);
  return <section className="panel space-y-3 p-4"><h2 className="font-medium">Skills</h2><p className="text-xs text-[var(--muted)]">Reusable instructions. A skill whose trigger words appear in the task is loaded automatically; others are listed and loaded on demand.</p>
    <div className="grid gap-2"><input aria-label="Skill name" className="input" placeholder="name (e.g. invoice-style)" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /><input aria-label="Skill description" className="input" placeholder="one-line description" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
      <textarea aria-label="Skill instructions" className="input min-h-20" placeholder="instructions" value={f.instructions} onChange={e => setF({ ...f, instructions: e.target.value })} /><input aria-label="Skill triggers" className="input" placeholder="trigger words, comma separated (optional)" value={f.triggers} onChange={e => setF({ ...f, triggers: e.target.value })} />
      <button className="btn w-fit" disabled={!f.name || !f.description || !f.instructions} onClick={guard(async () => { await api('POST', `/workspaces/${wid}/skills`, { name: f.name, description: f.description, instructions: f.instructions, triggers: f.triggers.split(',').map(s => s.trim()).filter(Boolean) }); setF({ name: '', description: '', instructions: '', triggers: '' }); await load(); note?.('Skill saved'); })}>Add skill</button></div>
    <ul className="space-y-1" data-testid="skill-list">{rows.map(s => <li key={s.id} className="flex items-center gap-2 border-t border-[var(--line)] pt-1 text-sm"><b>{s.name}</b><span className="text-[var(--muted)]">{s.description}</span><button className="btn-ghost ml-auto" onClick={guard(async () => { await api('DELETE', `/workspaces/${wid}/skills/${s.id}`); await load(); })}>Delete</button></li>)}</ul></section>;
}

function Memory({ wid, guard }: P) {
  const [rows, setRows] = useState<any[]>([]); const [text, setText] = useState(''); const load = useCallback(() => api('GET', `/workspaces/${wid}/memories`).then(setRows), [wid]); useEffect(() => { load().catch(() => {}); }, [load]);
  return <section className="panel space-y-3 p-4"><h2 className="font-medium">Memory</h2><p className="text-xs text-[var(--muted)]">Facts the worker can recall. The most relevant ones (keyword match) are included in each task.</p>
    <div className="flex gap-2"><input aria-label="Memory text" className="input flex-1" placeholder="e.g. I prefer prices in EUR" value={text} onChange={e => setText(e.target.value)} /><button className="btn" disabled={!text.trim()} onClick={guard(async () => { await api('POST', `/workspaces/${wid}/memories`, { content: text }); setText(''); await load(); })}>Remember</button></div>
    <ul className="space-y-1" data-testid="memory-list">{rows.map(m => <li key={m.id} className="flex gap-2 border-t border-[var(--line)] pt-1 text-sm"><span>{m.content}</span><button className="btn-ghost ml-auto" onClick={guard(async () => { await api('DELETE', `/workspaces/${wid}/memories/${m.id}`); await load(); })}>Forget</button></li>)}</ul></section>;
}

function Automations({ wid, guard, note, admin }: P) {
  const [rows, setRows] = useState<any[]>([]); const [f, setF] = useState({ name: '', prompt: '', cron: '', webhook: false }); const [pm, setPm] = useState({ provider: 'anthropic', model: MODELS.anthropic[0] }); const [hook, setHook] = useState('');
  const load = useCallback(() => api('GET', `/workspaces/${wid}/automations`).then(setRows), [wid]); useEffect(() => { load().catch(() => {}); }, [load]);
  return <section className="panel space-y-3 p-4"><h2 className="font-medium">Automations</h2><p className="text-xs text-[var(--muted)]">Run a task on a schedule (5-field cron, at most every 5 minutes) or when a webhook is called. Scheduled runs use the “ask” autonomy by default, so risky actions still wait for you.</p>
    {admin && <div className="grid gap-2"><input aria-label="Automation name" className="input" placeholder="name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /><textarea aria-label="Automation prompt" className="input min-h-16" placeholder="prompt" value={f.prompt} onChange={e => setF({ ...f, prompt: e.target.value })} />
      <div className="flex flex-wrap items-center gap-2"><ModelPick v={pm} set={setPm} /><input aria-label="Cron" className="input" placeholder="cron, e.g. 0 9 * * 1-5" value={f.cron} onChange={e => setF({ ...f, cron: e.target.value })} /><label className="text-sm"><input type="checkbox" checked={f.webhook} onChange={e => setF({ ...f, webhook: e.target.checked })} /> webhook trigger</label></div>
      <button className="btn w-fit" disabled={!f.name || !f.prompt || (!f.cron && !f.webhook)} onClick={guard(async () => { const a = await api('POST', `/workspaces/${wid}/automations`, { name: f.name, prompt: f.prompt, ...pm, ...(f.cron ? { cron: f.cron } : {}), webhook: f.webhook }); setHook(a.webhookUrl ? `${location.origin}/api${a.webhookUrl}` : ''); setF({ name: '', prompt: '', cron: '', webhook: false }); await load(); note?.('Automation created'); })}>Create automation</button></div>}
    {hook && <p className="rounded border border-amber-500/50 p-2 text-sm" data-testid="hook-url">Webhook URL (shown once): <code className="break-all">{hook}</code></p>}
    <ul className="space-y-1" data-testid="automation-list">{rows.map(a => <li key={a.id} className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-1 text-sm"><b>{a.name}</b><span className="text-[var(--muted)]">{a.cron ?? 'webhook'}{a.webhook && a.cron ? ' + webhook' : ''}{a.enabled ? '' : ' (paused)'}</span>
      {admin && <span className="ml-auto flex gap-1"><button className="btn-ghost" onClick={guard(async () => { await api('POST', `/workspaces/${wid}/automations/${a.id}/run`); note?.('Run started'); })}>Run now</button><button className="btn-ghost" onClick={guard(async () => { await api('PATCH', `/workspaces/${wid}/automations/${a.id}`, { enabled: !a.enabled }); await load(); })}>{a.enabled ? 'Pause' : 'Resume'}</button><button className="btn-ghost" onClick={guard(async () => { await api('DELETE', `/workspaces/${wid}/automations/${a.id}`); await load(); })}>Delete</button></span>}</li>)}</ul></section>;
}

function Machines({ wid, guard, admin }: P) {
  const [rows, setRows] = useState<any[]>([]); const [code, setCode] = useState(''); const load = useCallback(() => api('GET', `/workspaces/${wid}/machines`).then(setRows), [wid]); useEffect(() => { load().catch(() => {}); }, [load]);
  return <section className="panel space-y-3 p-4"><h2 className="font-medium">Machines</h2><p className="text-xs text-[var(--muted)]">Let the worker act on your own computer through an outbound-only daemon. Pair with a one-time code (valid 10 minutes). Commands and file writes always need your approval. Note: the daemon CLI package is not shipped yet; the server-side protocol is implemented and tested.</p>
    {admin && <button className="btn w-fit" onClick={guard(async () => { setCode((await api('POST', `/workspaces/${wid}/machines/pair-code`)).code); })}>Generate pairing code</button>}
    {code && <p data-testid="pair-code" className="font-mono text-lg">{code}</p>}
    <ul className="space-y-1" data-testid="machine-list">{rows.map(m => <li key={m.id} className="flex items-center gap-2 border-t border-[var(--line)] pt-1 text-sm"><b>{m.name}</b><span className="text-[var(--muted)]">{m.revokedAt ? 'revoked' : m.online ? 'online' : 'offline'}</span>{admin && !m.revokedAt && <button className="btn-ghost ml-auto" onClick={guard(async () => { await api('DELETE', `/workspaces/${wid}/machines/${m.id}`); await load(); })}>Revoke</button>}</li>)}</ul></section>;
}

function Channels({ wid, guard, note }: P) {
  const [rows, setRows] = useState<any[]>([]); const [code, setCode] = useState(''); const load = useCallback(() => api('GET', `/workspaces/${wid}/channels`).then(setRows), [wid]); useEffect(() => { load().catch(() => {}); }, [load]);
  return <section className="panel space-y-3 p-4"><h2 className="font-medium">Channels</h2><p className="text-xs text-[var(--muted)]">Get task updates and approve actions from Telegram or SMS. Connect the bot/Twilio credentials under Settings → Integrations first.</p>
    <div className="flex flex-wrap gap-2"><button className="btn" onClick={guard(async () => { setCode((await api('POST', `/workspaces/${wid}/channels/link-code`, { kind: 'telegram' })).instructions); })}>Link Telegram</button><button className="btn" onClick={guard(async () => { setCode((await api('POST', `/workspaces/${wid}/channels/link-code`, { kind: 'sms' })).instructions); })}>Link SMS</button>
      <button className="btn-ghost" onClick={guard(async () => { await api('POST', `/workspaces/${wid}/channels/telegram/webhook`); note?.('Telegram webhook registered'); })}>Register Telegram webhook</button></div>
    {code && <p data-testid="link-code" className="rounded border border-[var(--line)] p-2 text-sm">{code}</p>}
    <ul className="space-y-1" data-testid="channel-list">{rows.map(l => <li key={l.id} className="flex items-center gap-2 border-t border-[var(--line)] pt-1 text-sm"><b>{l.kind}</b><span className="text-[var(--muted)]">{l.externalId}</span><button className="btn-ghost ml-auto" onClick={guard(async () => { await api('DELETE', `/workspaces/${wid}/channels/${l.id}`); await load(); })}>Unlink</button></li>)}</ul></section>;
}
