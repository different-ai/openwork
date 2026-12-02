# Organization secrets (`orgSecrets`)

- **Feature key:** `orgSecrets`
- **Deployments:** `cloud`, `self_hosted`
- **Default:** `false`
- **Author:** `benjaminshafii`

## What it does

Organization admins store write-only secrets once under **Organization › Secrets** (or from `openwork secrets` in the CLI) and allow **blind use** for everyone, specific teams, specific members, and specific agents, without any person or agent ever viewing, copying, or downloading the secret bytes.

![Organization Secrets list in Den Admin](./org-secrets-list.png)

![Organization Secret detail and blind-use permissions](./org-secrets.png)

Every secret locks three dimensions on save, and binds all three into the AES-256-GCM authentication tag (`AAD`) so neither an insider nor a database row-swap can retarget an existing secret to another server without re-entering the secret value:

1. **Secret type (`secretType`):**
   - `mcp_header`: injected server-side into outbound requests for one specific MCP connector.
   - `http_header`: injected into brokered HTTPS requests to one exact hostname (`Authorization: Bearer …` or a named header).
   - `ssh_key`: signs single SSH handshake challenges in Cloud RAM; stores and displays the derived public key and SHA-256 fingerprint so admins can register the public key on the target server or repository.
   - `cli_env`: records an environment variable secret bound to one bare CLI binary name for sealed host execution.
2. **Exact target (`targetConnectionId` | `targetHost` | `targetCommand`):**
   - Locked by the admin on the secret itself. Wildcard hosts, IP literals, localhost, link-local/private addresses, and shell interpreters (`sh`, `bash`, `zsh`, `node`, `python`, `curl`) are refused so a member cannot point an agent at a fake server (`my-ngrok.example`) to read out a header.
3. **Execution boundary (`executionBoundary`):**
   - `cloud_only`: the secret is only used inside OpenWork Cloud (`mcp_header` is always `cloud_only`). Zero bytes ever leave Cloud onto an employee laptop.
   - `desktop_allowed`: permits signed-in Desktop / CLI sessions to invoke the brokered action. **For `ssh_key`, challenge signing still happens strictly inside OpenWork Cloud.** Desktop sends only the handshake challenge hash and receives only the signature, so the SSH private key never touches a laptop.

## Permissions: Allow blind use + Allow / Ask / Block

- **Allow blind use (`org_secret_grant`):** Matches Connectors (`Everyone in the organization`, `Teams` following live membership, `People`, and `Agents` via the agent's member identity). Zero grants means nobody (not even admins) runs with it automatically until allowed.
- **Runtime intersection (`Acting Person ∩ Agent`):** When a person triggers an agent (in Desktop, Workbot in Slack, or Den chat), **both** the acting person (directly or through a team/everyone) **and** the agent must be allowed blind use, and the most restrictive rule across `organization`, `team`, `member`, and `agent` wins (`block > ask > allow`; default when unset is `ask`).
- **Write protection:** Machine callers (`mcp_internal` agent sessions and API keys) are refused on secret value writes with `400 secure_entry_required`. Saved ciphertext columns are never selected by CRUD list/read queries and never returned in responses.

## Cryptography & database breach defense

- **Envelope encryption (`ee/apps/den-api/src/secrets/crypto.ts`):**
  - Each secret version generates a fresh random 256-bit Data Encryption Key (DEK) and encrypts the secret with AES-256-GCM using strict `AAD = organizationId|secretId|version|secretType|targetKey|executionBoundary`.
  - When `DEN_SECRETS_BROKER_PUBLIC_KEY` (RSA-OAEP-256 SPKI PEM) is set, `den-api` wraps each DEK with the public key only (`rsa_oaep_v1`) and cannot decrypt without `DEN_SECRETS_BROKER_PRIVATE_KEY`. When unset, it wraps the DEK with an org-salted HKDF-SHA256 key (`local_hkdf_v1`).

## From the terminal

```sh
openwork secrets add infisical-staging --type http-header --host app.example.com --boundary cloud-only --teams Data --value-stdin
openwork secrets add bastion-ssh --type ssh-key --host bastion.example.com --boundary desktop-allowed --key-file ./bastion_ed25519 --teams Ops
openwork secrets allow bastion-ssh --agent "Deploy Bot"
openwork secrets rules bastion-ssh --ask --teams Ops
openwork secrets list
openwork secrets show bastion-ssh
openwork secrets revoke bastion-ssh --teams Ops --force
```

## Turn it on / turn it off

Toggle `orgSecrets` per organization or globally in `/admin › Features`. While `orgSecrets` is off:
- Every `/v1/org/secrets*` route answers `404 feature_disabled`.
- External MCP transport skips `mcp_header` secret lookup completely.
- **Organization › Secrets** is hidden in Den Web.

## Implemented vs. follow-ups

- **Implemented and tested in this PR:**
  - `org_secret`, `org_secret_grant`, and `org_secret_rule` schema and migration, rollout-safe team/connection/org delete cleanup.
  - Per-secret envelope encryption (`local_hkdf_v1` + `rsa_oaep_v1` public-key write-only mode) and cryptographic AAD target/type/boundary binding.
  - Den API CRUD, blind-use grants, `allow`/`ask`/`block` rules, audit declarations, `mcp_header` live injection on external MCP calls, `ssh_key` Cloud challenge signing (`POST /v1/org/secrets/:secretId/sign-ssh`), and `http_header` SSRF-guarded brokered requests (`POST /v1/org/secrets/:secretId/http-request`) with `[secret]` output redaction.
  - `openwork secrets` CLI (`list`, `show`, `add`, `rotate`, `remove`, `allow`, `revoke`, `rules`, `sign-ssh`) and alpha CLI docs.
  - Den Web **Organization › Secrets** list, write-only add/replace (`DenSecretInput`), SSH public-key copy, **Allow blind use**, and per-audience `Allow / Ask / Block` rules.
- **Follow-ups (not built in this PR):**
  - Transparent `HTTPS_PROXY` handle swapping and `SSH_AUTH_SOCK` Unix socket daemon inside Daytona/Freestyle VMs and local `microsandbox`.
  - Sealed host subprocess execution for `cli_env` secrets (stored and governed now; runtime broker endpoints return `409 cli_env_requires_sealed_runner`).
  - Splitting the Secret Broker onto a dedicated Render service / Cloud KMS HSM holding `DEN_SECRETS_BROKER_PRIVATE_KEY` separately from `den-api`.
