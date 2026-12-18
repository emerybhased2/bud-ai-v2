# 06 — Visual design system
Implemented in `apps/web/src/app/globals.css` (Tailwind 4 + CSS variables). No component library: a deliberate decision (ADR 0006) to keep the bundle small and avoid a generated-code dependency.

**Tokens:** `--bg #0e0f13` · `--panel #15171d` · `--line #262a33` · `--fg #e7e9ee` · `--muted #8b91a0` · `--accent #7c5cff`. Dark theme only. System font stack; 14px base; 8px control radius, 12px panels.

**Primitives:** `.btn` (primary), `.btn-ghost` (secondary), `.input`, `.panel`. Status colours: red/amber/emerald with 10% tinted backgrounds for alerts.

**Rules:** every control has an accessible name (enforced by the e2e a11y audit); one `<h1>` per page; one `main` landmark; keyboard focus ring via `.input:focus`; destructive actions are ghost buttons with explicit labels; no information by colour alone.

**Known gaps:** no light theme; contrast of `--muted` on `--panel` (~5:1) not formally audited with a tool; no responsive nav collapse below 640px.
