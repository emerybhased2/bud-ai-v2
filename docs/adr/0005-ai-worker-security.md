# ADR 0005: AI Worker security model

**Status:** accepted

## Context
The worker browses the web and can act on a user's machine on their behalf, driven by an LLM that reads untrusted pages.

## Decisions
- **No ambient capability.** In worker mode only declared tools exist (no project file/shell tools).
- **Network:** the browser is forced through a local forward proxy that resolves and checks every connection at connect time (defeats DNS rebinding) and re-checks redirects; private, loopback and link-local ranges are refused. `safeFetchText` uses the same lookup.
- **Approvals:** `ask` approves every browser interaction; `auto` approves only risky ones (sensitive typing, risky labels, submits on password/card forms). Machine exec/write and GitHub writes always need approval, in both modes. Page text and webhook payloads are labelled untrusted.
- **Machines:** outbound-only WebSocket; pairing code is single-use (10 min); the token is stored hashed and revocable; the socket is authenticated before upgrade. The daemon must confine to a root, strip env, cap output and time, and refuse dangerous commands.
- **Channels:** Telegram secret-header check and Twilio HMAC-SHA1 signature verification; chats are linked only by a one-time code.

## Known limits
- The browser runs on the API host (hardened by the proxy), not in a container. Moving it into a sandbox container is future work.
- `MachineHub` is in-memory: single instance, inline engine only. A Redis pub/sub relay is needed to scale out.
- The daemon CLI package is not yet written.
- Channels are tested with mocks, not live services.
