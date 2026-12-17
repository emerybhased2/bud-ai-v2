# 07 — Security model
Tenancy: User ∈ Workspace(Membership role OWNER/ADMIN/MEMBER/VIEWER) ∋ Project. Every query scoped by workspaceId. Secrets: AES-256-GCM envelope with server master key; never returned to clients; redacted from logs/tool output. Dangerous commands require approval. All agent actions audit-logged. Untrusted project code only runs in sandbox driver.
