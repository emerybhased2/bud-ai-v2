# 04 — User journeys
1. **First build:** register → dashboard onboarding checklist → add a provider key (or choose a free OpenCode model) → describe the app → watch the agent write files, run commands, start a server → inspect the preview → checkpoint → edit in Monaco.
2. **Ship it:** Git panel (commit/branch) → connect GitHub in Settings → create repo + push → Deploy panel (Vercel/Netlify/S3/GCS) or download the self-host bundle.
3. **Fix with AI:** Validate → failures listed → "Fix with AI" sends the report to the agent.
4. **Team:** invite members (roles), shared projects, audit log, credits and plan limits.
5. **Worker task:** AI Worker → New task ("research competitor pricing") → watch tool calls and screenshots → approve risky actions → result. Link Telegram to approve from your phone.
6. **Automations:** create a cron/webhook automation; runs appear in task history.
7. **Own machine:** pair the daemon with a one-time code; the worker can read files in the chosen folder; writes/commands require approval and (by default) a local y/N prompt.
8. **Recover:** forgot password email → reset; operators restore from backups with `scripts/restore.sh`.
