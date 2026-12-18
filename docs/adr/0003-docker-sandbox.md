# ADR 0003 — Docker sandbox driver
One long-lived container per run (`DockerSandbox`): uid 1000, `--cap-drop ALL`, `no-new-privileges`, read-only rootfs (+ `/tmp` tmpfs), 1 GiB memory/no swap, 1 CPU, 256 PIDs, `--init`, network `none` by default (`SANDBOX_NETWORK=egress` enables bridge networking for installs). Workspace is a bind mount; file API operations run host-side through `confine()` (symlink-escape safe).
Timeouts/aborts/PID exhaustion restart the container (stops background processes; /workspace persists).
**Not yet done:** gVisor/Firecracker (set `DOCKER_RUNTIME=runsc` once installed), egress allowlist (egress is all-or-nothing), per-tenant seccomp profiles, image pinning by digest, persistent per-project containers (dev servers/preview), disk quota on the bind mount.
Production guard: API refuses to start with NODE_ENV=production unless `SANDBOX_DRIVER=docker`.
Verified in a nested-docker dev container (cgroup v1, vfs storage, `--iptables=false`): see `packages/sandbox/src/docker.test.ts`. Bridge-network egress mode was NOT exercised.
