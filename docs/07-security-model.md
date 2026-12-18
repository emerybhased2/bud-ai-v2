# 07 — Security model
## Assets and threats
Provider keys and integration tokens; user code and data; the host (Docker socket, filesystem, network); other tenants. Adversaries: malicious/compromised model output, prompt-injected web pages and repository files, malicious tenants, network attackers.

## Controls (and where they are tested)
| Control | Implementation | Test |
|---|---|---|
| Tenant isolation | every id-bearing route resolves membership/role first; outsiders get 403/404 | `tenancy.test.ts` (anon/outsider/viewer sweep over ~50 routes) |
| RBAC | OWNER > ADMIN > MEMBER > VIEWER; VIEWER read-only; ADMIN for secrets/members/machines | tenancy + workspace tests |
| Secrets at rest | AES-256-GCM with `MASTER_KEY`; reads return hints only; redaction of secrets in tool output and logs | account/api tests, tenancy "secrets never returned" |
| Sessions | random tokens, only SHA-256 stored, rotate on password change; rate limits on auth | account tests |
| Code execution | Docker: non-root, `--cap-drop ALL`, no-new-privileges, read-only rootfs, memory/CPU/PID limits, network none/internal; optional gVisor (`DOCKER_RUNTIME=runsc`); ProcessSandbox refused in production | sandbox + docker workspace tests |
| Approvals | dangerous commands need human approval; worker browser/machine actions gated; timeouts deny | agent/worker tests |
| Prompt injection | tool output from files/commands/pages is labelled untrusted, injection patterns add a notice, system prompt forbids following embedded instructions; real protection is structural (approvals, no ambient secrets, closed network) | `guard.test.ts`, worker tests |
| SSRF | worker browser/fetch go through a connect-time-checked proxy (DNS rebinding, redirects, private ranges) | `safe-net.test.ts`, `browser.test.ts` |
| Preview isolation | capability token host, cookies/Authorization stripped, WS tunnel same rules | preview-ws test |
| Machine daemon | single-use pairing, hashed revocable token, outbound only, root confinement incl. symlinks, env stripped, dangerous commands refused, local confirmation | `ops.test.ts`, `daemon.test.ts` |
| Webhooks | Stripe signature + idempotency; Telegram secret header; Twilio HMAC; automation tokens hashed | account/worker tests |
| Audit | security-relevant actions logged per workspace | audit tests |
| Transport/headers | nosniff, frame deny, CSP for API, HSTS in production | ops |

## Residual risks (honest)
- Docker socket access is host-root-equivalent; use a separate sandbox host + gVisor for untrusted multi-tenancy.
- Worker browser runs host-side behind the proxy (no container) — a Chromium 0-day is a host risk.
- Injection detection is heuristic; a determined page can still influence the model — approvals are the backstop.
- Not independently pen-tested.
