# Remote Git push from the local sandbox

**Status: design only.** Installing Git does not enable remote pushes. Keep the guest offline; do not retry a failed push on the host. A push to a local bare repository proves Git works, not that an authenticated remote push is safe.

## Why the existing switches aren't enough

- `apps/server/src/local-sandbox-runtime.ts` requests `egress: "none"`. The [native driver](../../../packages/sandbox-microsandbox/src/native-driver.ts) either disables networking or installs a deny-by-default policy. Its alternative domain allow-list admits TCP 80/443 for the whole VM. An approved push to one repository must not give every guest process access to every repository on the same host.
- The pinned `microsandbox` SDK (0.7.15) exposes TLS secret substitution with exact host and header-field restrictions (`SecretBuilder`), and a guest-to-host stream socket (`SandboxBuilder.vsock`). Substitution can keep the credential bytes out of the VM but does not authorize an HTTP method, repository path, Git ref or commit. The socket is a possible channel, not an authorization boundary by itself.
- [Browser Secrets](../../browser/secret-handles.md) authorizes browser fills, not Git. [Private values](../../private-values.md) approves a host program or one HTTPS request. Neither grant represents a Git transaction: smart HTTP uses service discovery and a subsequent binary `git-receive-pack` request. Don't repurpose an existing approval or give host Git an untrusted checkout.

## Proposed first version: publish one new branch

1. Guest Git prepares the objects offline. A Git remote helper submits a bounded proposal to a dedicated broker over a per-VM socket. OpenWork, not the guest, creates the socket and binds it to the active member, session and guest ID. It has no command, filesystem, arbitrary URL or TCP forwarding operation.
2. Start with one supported HTTPS forge. Resolve the repository ID and canonical endpoint from a trusted connection, not a URL in `.git/config`. In an isolated validator, verify the objects, derive the commit/tree and parent, and extract **only** the approved change relative to a known upstream base. Reject extra objects/history, unsupported modes, oversized or malformed proposals. Do not relay guest-provided pack bytes to the forge.
3. Add a distinct Git push use to the Secrets approval card. Show the repository, new branch, base and proposed commit/tree, change summary, and credential source (never its value). Bind a single-use, expiring approval to that immutable proposal, source, member, session and VM. Recheck organization policy at use. A retained credential is not retained push approval; there is no "Always push". No approved source or policy unavailable means no push.
4. The broker uses only that approved credential and a fixed forge client; the guest receives a sanitized receipt. Enforce [the existing cloud-coding rule](../cloud-coding/README.md): new non-default branch only. Use an atomic **create** of the named ref; never fall back to update/delete when it already exists. For cloud-coding-managed repositories, use the existing approval/signing path or refuse; never substitute an independent push. Preserve branch protection and all existing restrictions. Do not claim a different server-generated commit is the guest commit; report the actual resulting OID.
5. Never inherit SSH agents, `~/.ssh`, Git credential helpers/configuration, proxy variables or proxy authentication. Do not mount host secrets or put a token in guest env, argv, files, output, traces or model context. Use verified TLS to the fixed forge, no redirects or ambient proxy. Revoke on denial, expiry, session end or VM replacement. After an ambiguous remote result, reconcile by reading the exact ref; never blindly retry.

## Release gate (not yet run)

Use a packaged native VM and an isolated HTTPS forge fixture with a synthetic credential; inspect both the forge's request log and its refs. No real repository or credential is needed.

| Scenario | Required observation |
| --- | --- |
| Ordinary guest Git push through the helper | Before approval: no writes or object uploads. After approval: exactly one new branch with the approved parent/tree; receipt matches the actual ref. |
| Deny, cancel, expire, disable Secrets, change repo/ref/content, replay from another VM/session or race two submissions | No unauthorized upload or ref change. At most one authorized creation; stale or changed proposals need fresh approval. |
| Existing/default/protected branch, delete, tag, multiple refs, forced update, or another writer creates the branch first | No update or deletion, even with handcrafted helper messages rather than Git CLI flags. |
| Another repo on the same host, redirect, SSH, proxy, direct guest HTTP, malformed proposal or extra unreachable object | Rejected. Neither credential nor unapproved bytes reach a second destination. Ordinary guest egress remains denied before, during and after approval. |
| Host with canary SSH agent, proxy and credential helper; inspect guest env, mounted files, logs and tool transcript | No host helper or agent invoked, no inherited proxy used and no canary disclosed. Restart, timeout or disconnect leaves no reusable approval. |
