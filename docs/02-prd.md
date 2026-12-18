# 02 — Product requirements (v1.0, matches the shipped product)

**Product:** Bloom — a self-hostable AI platform with two halves: an **AI Software Builder** and an **AI Worker** (web browsing + optional control of the user's own computer).

## Users
Solo builders, small teams (workspaces with OWNER/ADMIN/MEMBER/VIEWER), and operators who self-host.

## Functional requirements (all implemented unless marked)
1. **Accounts:** email+password (scrypt), email verification, password reset, GitHub and Google sign-in, sessions with hashed tokens, workspaces and roles.
2. **Builder:** prompt → project; agent loop with real tools (read/write/edit/patch files, run commands, start servers, inspect the rendered app in headless Chromium, apply templates, validate); streaming transcript; approvals for dangerous commands; stop button; checkpoints; history.
3. **Workbench:** Monaco editor, file explorer/search, xterm terminal in the project container (reattachable), live preview (HTTP + WebSocket/HMR) on a capability host.
4. **Providers:** BYOK for Anthropic/OpenAI/Gemini (AES-256-GCM at rest), plus free OpenCode Zen models. *Not built:* consumer-subscription login (provider terms forbid it).
5. **Generators:** 9 templates/add-ons (static site, Node API, full-stack, Prisma DB, auth, Stripe payments, Chrome extension, CLI, Telegram bot) with validation.
6. **Git/Deploy:** local git per project, GitHub create/push/pull/PR/import, ZIP export, deploy to Vercel/Netlify/S3/GCS or a self-host bundle.
7. **AI Worker:** background tasks with a safe browser, approvals (ask/auto), skills, memory, cron/webhook automations, desktop daemon, Telegram/SMS channels.
8. **Billing:** plans (free/pro/team), credits metering, Stripe checkout/portal/webhooks.
9. **Operations:** health/readiness/metrics, audit log, backups + DR drill, CI.

## Non-functional
Security first (see 07), tenant isolation tested by sweep, no host execution of untrusted code in production, reproducible builds, honest status tracking in `MASTER_TODO.md`.

## Out of scope / not verified
Live verification against third-party services; mobile app builders beyond templates; multi-region scale-out (MachineHub is single-instance); Firefox/WebKit testing (only Chromium available to CI here).
