'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api, getToken } from '@/lib/api';

const TABS = ['Profile', 'Workspace', 'Providers', 'Integrations', 'Billing', 'Audit log'] as const;
export default function Settings() {
  const r = useRouter(); const [tab, setTab] = useState<(typeof TABS)[number]>('Profile'); const [me, setMe] = useState<any>(null); const [wid, setWid] = useState(''); const [msg, setMsg] = useState('');
  const reload = useCallback(async () => { const m = await api('GET', '/me'); setMe(m); setWid(w => w || localStorage.getItem('bloom_ws') || m.workspaces[0].id); }, []);
  useEffect(() => { if (!getToken()) { r.replace('/login'); return; } reload().catch(() => {}); }, [r, reload]);
  if (!me) return <div className="p-6 text-[var(--muted)]">Loading…</div>;
  const ws = me.workspaces.find((w: any) => w.id === wid) ?? me.workspaces[0];
  const note = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 3000); };
  const guard = (fn: () => Promise<any>) => async () => { try { await fn(); } catch (e: any) { note(e.message); } };
  return (
    <div role="main" className="mx-auto max-w-4xl space-y-4 p-6">
      <header className="flex items-center gap-3"><Link href="/dashboard" className="btn-ghost">← Back</Link><h1 className="text-lg font-semibold">Settings</h1>
        <select aria-label="Workspace" className="input ml-auto !w-auto" value={ws.id} onChange={e => { setWid(e.target.value); localStorage.setItem('bloom_ws', e.target.value); }}>{me.workspaces.map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></header>
      <nav className="flex gap-1">{TABS.map(t => <button key={t} className={`btn-ghost ${tab === t ? '!border-[var(--accent)]' : ''}`} onClick={() => setTab(t)}>{t}</button>)}</nav>
      {msg && <p role="status" className="text-sm text-yellow-200">{msg}</p>}
      {tab === 'Profile' && <ProfileTab me={me} reload={reload} note={note} guard={guard} />}
      {tab === 'Workspace' && <WorkspaceTab ws={ws} me={me} reload={reload} note={note} guard={guard} />}
      {tab === 'Providers' && <ProvidersTab ws={ws} note={note} guard={guard} />}
      {tab === 'Integrations' && <IntegrationsTab ws={ws} note={note} guard={guard} />}
      {tab === 'Billing' && <BillingTab ws={ws} note={note} guard={guard} />}
      {tab === 'Audit log' && <AuditTab ws={ws} />}
    </div>
  );
}
type TabProps = { note: (m: string) => void; guard: (fn: () => Promise<any>) => () => Promise<void> };

function ProfileTab({ me, reload, note, guard }: TabProps & { me: any; reload: () => Promise<void> }) {
  const [name, setName] = useState(me.name ?? ''); const [cur, setCur] = useState(''); const [next, setNext] = useState('');
  return <div className="space-y-4">
    <section className="panel space-y-3 p-4"><h2 className="font-medium">Profile</h2><p className="text-sm text-[var(--muted)]">{me.email} · {me.emailVerified ? '✅ verified' : <>not verified <button className="underline" onClick={guard(async () => { await api('POST', '/auth/resend-verification'); note('Verification email sent'); })}>resend</button></>}</p>
      <input className="input" aria-label="Name" value={name} onChange={e => setName(e.target.value)} /><button className="btn" onClick={guard(async () => { await api('PATCH', '/me', { name }); await reload(); note('Saved'); })}>Save</button></section>
    <section className="panel space-y-3 p-4"><h2 className="font-medium">Change password</h2>
      <input className="input" type="password" placeholder="Current password" value={cur} onChange={e => setCur(e.target.value)} /><input className="input" type="password" placeholder="New password (8+ chars)" value={next} onChange={e => setNext(e.target.value)} />
      <button className="btn" onClick={guard(async () => { await api('POST', '/me/password', { current: cur, next }); setCur(''); setNext(''); note('Password changed; other sessions signed out'); })}>Change password</button></section></div>;
}
function WorkspaceTab({ ws, me, reload, note, guard }: TabProps & { ws: any; me: any; reload: () => Promise<void> }) {
  const [members, setMembers] = useState<any[]>([]); const [name, setName] = useState(ws.name); const [email, setEmail] = useState(''); const [role, setRole] = useState('MEMBER'); const [newWs, setNewWs] = useState('');
  const load = useCallback(() => api('GET', `/workspaces/${ws.id}/members`).then(setMembers).catch(() => {}), [ws.id]); useEffect(() => { load(); setName(ws.name); }, [load, ws.name]);
  const admin = ['OWNER', 'ADMIN'].includes(ws.role);
  return <div className="space-y-4">
    <section className="panel space-y-3 p-4"><h2 className="font-medium">Workspace</h2><p className="text-xs text-[var(--muted)]">Your role: {ws.role}</p>
      <div className="flex gap-2"><input className="input" aria-label="Workspace name" value={name} disabled={!admin} onChange={e => setName(e.target.value)} />{admin && <button className="btn" onClick={guard(async () => { await api('PATCH', `/workspaces/${ws.id}`, { name }); await reload(); note('Renamed'); })}>Rename</button>}</div></section>
    <section className="panel space-y-3 p-4"><h2 className="font-medium">Members</h2>
      <ul className="space-y-1 text-sm">{members.map(m => <li key={m.userId} className="flex items-center gap-2"><span>{m.name ?? m.email}</span><span className="text-[var(--muted)]">{m.email} · {m.role}</span>
        {(admin || m.userId === me.id) && <button className="btn-ghost ml-auto" onClick={guard(async () => { await api('DELETE', `/workspaces/${ws.id}/members/${m.userId}`); await load(); await reload(); })}>{m.userId === me.id ? 'Leave' : 'Remove'}</button>}</li>)}</ul>
      {admin && <div className="flex gap-2"><input className="input" placeholder="Invite by email (must have an account)" value={email} onChange={e => setEmail(e.target.value)} /><select className="input !w-auto" value={role} onChange={e => setRole(e.target.value)}>{['ADMIN', 'MEMBER', 'VIEWER'].map(r => <option key={r}>{r}</option>)}</select>
        <button className="btn" onClick={guard(async () => { await api('POST', `/workspaces/${ws.id}/members`, { email, role }); setEmail(''); await load(); })}>Add</button></div>}</section>
    <section className="panel space-y-3 p-4"><h2 className="font-medium">New workspace</h2><div className="flex gap-2"><input className="input" placeholder="Name" value={newWs} onChange={e => setNewWs(e.target.value)} /><button className="btn" onClick={guard(async () => { await api('POST', '/workspaces', { name: newWs }); setNewWs(''); await reload(); note('Created'); })}>Create</button></div></section></div>;
}
function ProvidersTab({ ws, note, guard }: TabProps & { ws: any }) {
  const [keys, setKeys] = useState<any[]>([]); const [form, setForm] = useState<Record<string, { key: string; url: string }>>({});
  const load = useCallback(() => api('GET', `/workspaces/${ws.id}/provider-keys`).then(setKeys).catch(() => {}), [ws.id]); useEffect(() => { load(); }, [load]);
  const canEdit = ['OWNER', 'ADMIN'].includes(ws.role);
  return <section className="panel space-y-4 p-4"><h2 className="font-medium">Bring your own API keys</h2><p className="text-xs text-[var(--muted)]">Keys are encrypted at rest and never shown again. Set a custom base URL for OpenAI-compatible gateways (OpenRouter, LiteLLM, Azure…). <b>opencode</b> = free OpenCode Zen models: create a free key at opencode.ai/auth and paste it here (free models are rate-limited by OpenCode).</p>
    {['openai', 'anthropic', 'gemini', 'opencode'].map(p => { const k = keys.find(x => x.provider === p); const f = form[p] ?? { key: '', url: '' };
      return <div key={p} className="space-y-2 border-t border-[var(--line)] pt-3"><div className="flex items-center gap-2"><b className="w-24">{p}</b><span className="text-sm text-[var(--muted)]">{k ? `configured (${k.hint})${k.baseUrl ? ` · ${k.baseUrl}` : ''}` : 'not configured'}</span></div>
        {canEdit && <div className="flex gap-2"><input className="input" type="password" placeholder="API key" value={f.key} onChange={e => setForm({ ...form, [p]: { ...f, key: e.target.value } })} /><input className="input" placeholder="Custom base URL (optional)" value={f.url} onChange={e => setForm({ ...form, [p]: { ...f, url: e.target.value } })} />
          <button className="btn" disabled={f.key.length < 8} onClick={guard(async () => { await api('PUT', `/workspaces/${ws.id}/provider-keys/${p}`, { apiKey: f.key, baseUrl: f.url || null }); setForm({ ...form, [p]: { key: '', url: '' } }); await load(); note(`${p} key saved`); })}>Save</button></div>}</div>; })}</section>;
}
function BillingTab({ ws, note, guard }: TabProps & { ws: any }) {
  const [u, setU] = useState<any>(null); useEffect(() => { api('GET', `/workspaces/${ws.id}/usage`).then(setU).catch(() => {}); }, [ws.id]);
  const go = (plan: string) => guard(async () => { const r = await api('POST', `/workspaces/${ws.id}/billing/checkout`, { plan }); location.href = r.url; });
  if (!u) return <p className="text-[var(--muted)]">Loading…</p>;
  return <div className="space-y-4"><section className="panel space-y-2 p-4"><h2 className="font-medium">Plan: {u.plan.name}</h2>
    <p className="text-sm text-[var(--muted)]">{u.credits} credits left · {u.projects}/{u.plan.maxProjects} projects · up to {u.plan.maxMembers} member(s)</p>
    {ws.role === 'OWNER' && <div className="flex gap-2"><button className="btn" onClick={go('pro')}>Upgrade to Pro</button><button className="btn-ghost" onClick={go('team')}>Team</button>
      <button className="btn-ghost" onClick={guard(async () => { const r = await api('POST', `/workspaces/${ws.id}/billing/portal`); location.href = r.url; })}>Manage billing</button></div>}</section>
    <section className="panel p-4"><h2 className="mb-2 font-medium">Usage (30 days)</h2>{Object.keys(u.last30Days).length === 0 ? <p className="text-sm text-[var(--muted)]">No runs yet.</p> :
      <table className="w-full text-sm"><thead className="text-left text-[var(--muted)]"><tr><th>Model</th><th>Runs</th><th>Input tok</th><th>Output tok</th></tr></thead><tbody>{Object.entries<any>(u.last30Days).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v.runs}</td><td>{v.inputTokens}</td><td>{v.outputTokens}</td></tr>)}</tbody></table>}</section></div>;
}
function AuditTab({ ws }: { ws: any }) {
  const [rows, setRows] = useState<any[] | null>(null); useEffect(() => { api('GET', `/workspaces/${ws.id}/audit`).then(setRows).catch(() => setRows([])); }, [ws.id]);
  return <section className="panel p-4"><h2 className="mb-2 font-medium">Audit log</h2>{!['OWNER', 'ADMIN'].includes(ws.role) ? <p className="text-sm text-[var(--muted)]">Admins only.</p> : rows == null ? <p>Loading…</p> :
    <ul className="space-y-1 text-xs">{rows.map(r => <li key={r.id}><span className="text-[var(--muted)]">{new Date(r.createdAt).toLocaleString()}</span> <b>{r.action}</b> {r.detail ? JSON.stringify(r.detail) : ''}</li>)}</ul>}</section>;
}

const INTEGRATIONS: { kind: string; label: string; help: string; fields: { key: string; label: string; secret?: boolean; area?: boolean }[] }[] = [
  { kind: 'github', label: 'GitHub', help: 'Personal access token with "repo" scope. Used for push/pull, creating repos, PRs and imports.', fields: [{ key: 'token', label: 'Personal access token', secret: true }] },
  { kind: 'vercel', label: 'Vercel', help: 'Token from vercel.com/account/tokens.', fields: [{ key: 'token', label: 'API token', secret: true }, { key: 'teamId', label: 'Team ID (optional)' }] },
  { kind: 'netlify', label: 'Netlify', help: 'Personal access token from Netlify user settings.', fields: [{ key: 'token', label: 'Access token', secret: true }] },
  { kind: 'aws', label: 'AWS S3', help: 'IAM key with s3:PutObject/ListBucket (+ cloudfront:CreateInvalidation if used).', fields: [{ key: 'accessKeyId', label: 'Access key ID' }, { key: 'secretAccessKey', label: 'Secret access key', secret: true }, { key: 'region', label: 'Region (e.g. us-east-1)' }] },
  { kind: 'telegram', label: 'Telegram bot', help: 'Bot token from @BotFather. Lets the AI Worker message you and take YES/NO approvals (then use Worker → Channels).', fields: [{ key: 'botToken', label: 'Bot token', secret: true }] },
  { kind: 'twilio', label: 'Twilio SMS', help: 'Account SID, auth token and your Twilio number (E.164). Used for SMS notifications and replies.', fields: [{ key: 'accountSid', label: 'Account SID' }, { key: 'authToken', label: 'Auth token', secret: true }, { key: 'fromNumber', label: 'From number (+1555…)' }] },
  { kind: 'gcp', label: 'Google Cloud Storage', help: 'Service-account JSON key with Storage Object Admin on the bucket.', fields: [{ key: 'serviceAccountJson', label: 'Service account JSON', secret: true, area: true }] },
];
function IntegrationsTab({ ws, note, guard }: TabProps & { ws: any }) {
  const [rows, setRows] = useState<any[]>([]); const [form, setForm] = useState<Record<string, Record<string, string>>>({});
  const load = useCallback(() => api('GET', `/workspaces/${ws.id}/integrations`).then(setRows).catch(() => {}), [ws.id]); useEffect(() => { load(); }, [load]);
  const canEdit = ['OWNER', 'ADMIN'].includes(ws.role);
  return <section className="panel space-y-4 p-4"><h2 className="font-medium">Integrations</h2><p className="text-xs text-[var(--muted)]">Credentials are verified when possible, encrypted at rest, and never shown again.</p>
    {INTEGRATIONS.map(i => { const row = rows.find(r => r.kind === i.kind); const f = form[i.kind] ?? {}; const ready = i.fields.filter(x => !/optional/.test(x.label)).every(x => (f[x.key] ?? '').length > 0);
      return <div key={i.kind} className="space-y-2 border-t border-[var(--line)] pt-3" data-testid={`integration-${i.kind}`}><div className="flex items-center gap-2"><b className="w-44">{i.label}</b><span className="text-sm text-[var(--muted)]">{row ? `connected (${row.hint})` : 'not connected'}</span>
        {row && canEdit && <button className="btn-ghost ml-auto" onClick={guard(async () => { await api('DELETE', `/workspaces/${ws.id}/integrations/${i.kind}`); await load(); note(`${i.label} disconnected`); })}>Disconnect</button>}</div>
        <p className="text-xs text-[var(--muted)]">{i.help}</p>
        {canEdit && <div className="flex flex-wrap gap-2">{i.fields.map(x => { const props = { 'aria-label': `${i.label} ${x.label}`, className: 'input', placeholder: x.label, value: f[x.key] ?? '', onChange: (e: any) => setForm({ ...form, [i.kind]: { ...f, [x.key]: e.target.value } }) };
          return x.area ? <textarea key={x.key} {...props} className="input min-h-20 w-full" /> : <input key={x.key} {...props} type={x.secret ? 'password' : 'text'} />; })}
          <button className="btn" disabled={!ready} onClick={guard(async () => { const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v)); await api('PUT', `/workspaces/${ws.id}/integrations/${i.kind}`, body); setForm({ ...form, [i.kind]: {} }); await load(); note(`${i.label} connected`); })}>{row ? 'Replace' : 'Connect'}</button></div>}</div>; })}</section>;
}
