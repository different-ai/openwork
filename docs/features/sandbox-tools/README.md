# Local sandbox tools

Feature `sandboxTools`, cloud and self-hosted, **generally available; rollout switch retired**. Owner: `benjaminshafii`.

## What changes

OpenCode v2 can use a local sandbox on the member's computer. Two settings control it; see [modes.md](modes.md)
for the full contract (labels, storage, policy, API, lifecycle).

- **Use OpenWork Sandbox** (opt-in): adds `sandbox_shell`, `sandbox_read`, `sandbox_write`, `sandbox_edit`,
  `sandbox_glob`, `sandbox_grep` next to the normal tools. Nothing is removed; the agent picks the sandbox for
  risky or isolated work.
- **Force OpenWork Sandbox**: native `shell/read/write/edit/glob/grep` are removed and replaced under the same
  names. All other tools and MCP transports are withheld, including desktop computer use and the built-in browser.
  Force implies Use.

Both settings are off by default. A sandbox failure never runs anything on the
computer instead. This is agent-tool confinement, not an OS jail for the trusted engine process. Authorized live
read-write folders intentionally let the sandbox change their files.

Packaged verification, screenshots and timings: [modes-verification.md](modes-verification.md).

## Control it

Settings -> Permissions shows both switches for a single user. In Den, member/team agent permissions let an
admin require Use and/or Force with the same words; the desktop then shows that switch locked with "Managed by
your organization". The stricter of the local and organization choice wins. The settings are engine-global, not
imported from workspace files.

- Use applies on the next message. A sandbox command already offered in the current turn still finishes.
- Force keeps the idle-boundary process restart: saving during a task returns `pending: true` ("Saved. Applies
  when current tasks finish."), current tasks keep their mode, and the change applies automatically when sessions
  and background jobs are idle. A message sent meanwhile gets a neutral note, not an error.
- Turning either on starts preparing the sandbox in the background (image, start, folders) with visible progress,
  then Ready with the folders it can see. It also prepares at app start when a setting is on, and before a message
  runs. Opening Settings never starts it. Failures show a plain message and Retry.
- One sandbox per project is kept by the server across chats and across the restart a Force change needs.

Existing requirements survive a policy or sandbox availability failure: the member sees why the sandbox is
unavailable and Force never restores the computer's tools. Older desktops: see the capability table in [modes.md](modes.md).

### Settings and status API

`GET`/`PUT /workspace/:id/sandbox-settings`, `GET /workspace/:id/sandbox-status` and
`POST /workspace/:id/sandbox-status/prepare` are specified in [modes.md](modes.md). The GETs answer from local
state: they never wait for the network and never start the sandbox. The first release's
`{ allowHostExecution }` body and response fields are still accepted and returned.

## Folders and runtime

Workspace plus concrete allowed Authorized Folders bind live at their original absolute paths. The source is the
engine-wide `permission.external_directory` row, **not** `config.authorizedRoots`. Current folder grants do not
encode a separate write mode; readonly server mounts are ro, and policies that cannot safely become binds are
refused. Canonical aliases and protected runtime paths are checked before mounting.

Changing grants stops/recreates the guest before reuse and prepares the replacement right away, so the next
command does not pay for it. Host bind contents survive; guest-only scratch is reset, with a restart notice on the
next result. A command queued behind a grant change never runs in a sandbox that still has the revoked folder.
In-flight operations are bounded, not promised instantaneous descendant cancellation.

Use Apple Silicon macOS or Linux KVM and a short `MSB_HOME` on macOS. Test organization policy in a
disposable organization. Missing runtime/image/hypervisor support is
an error. Native release signing/packaging still needs validation before broad enablement.

## Update guest images

Run `pnpm sandbox:image` from the repository root to see the image pins and build commands.

- **Desktop and local Cloud:** `pnpm sandbox:image local 2.56.1` selects a released `alpine/git` version. It downloads and verifies the Linux arm64 and amd64 archives before replacing `apps/server/src/packaged-sandbox-image.json`. Review the digest changes and ship the lock with Desktop. The packaged guest includes Git and HTTPS certificates even when it starts offline. To roll back, revert the lock and rebuild Desktop.
- **Member Cloud workspace:** edit `ee/apps/den-worker-runtime/Dockerfile.daytona-snapshot`, which already installs and checks Git. `pnpm sandbox:image cloud` builds `openwork-daytona-snapshot:preview` with Docker Buildx without contacting Daytona. On merge the [Web Runtime workflow](../../../.github/workflows/dev-daytona-snapshot.yml) builds affected revisions. Promotion uses the existing scheduled or manual release process.
- **Headless Computers:** edit `ee/packages/headless-computer/src/image.ts`. `pnpm sandbox:image headless daytona`, `headless freestyle` or `headless freestyle-desktop` invokes the corresponding provider builder with configured credentials. These commands can create billable resources. The desktop builder also marks older snapshots for expiry after 14 unused days. Use the existing runner deployment to select the new snapshot.

Registered third-party VMs use their owner's images. Updating a pin does not install packages into a running guest.

## Turning it off and watching it

With both settings off and no organization requirement, normal tools work as before. If a required sandbox
is unavailable, the requirement stands; Force never falls back to the host. Watch policy/runtime errors, mount recreation,
unknown execution outcomes and leftover VM disks.

The pinned Claude Agent integration disables native CLI tools and sends advertised tools through OpenCode's
registry; do not block it merely by provider name. Live API-provider tests and source verification are distinct
from a live Claude CLI/SDK-provider test, which remains unverified.

## Evidence

[Design](design.md), [verification](verification.md), [Fable](model-check-fable.md), [Sol](model-check-sol.md).
Those original source-run results do not establish packaged availability. See the
[packaged repair acceptance boundary](packaged-verification.md) for the distributable regression and final build evidence.
Proofs: `evals/proofs/sandbox-only.proof.test.ts` (native Electron/real microVM on Mac) and
`sandbox-controls.proof.test.ts` (portable Den/Settings UI). Real readonly provider checks supplement the UI proof.
Daytona had no usable KVM access for its default user, so microVM proof is explicitly local.

Remote sandbox backends and guest secret injection are future work only; no gateway flag or remote routing changes.

## Sample connector tool list before sign-in

`GET /v1/mcp-connections/:connectionId/tools` normally returns
`409 connection_not_ready` until the caller connects their own account. To
list sample tools and set rules before connecting, the caller can request
`?fallback=catalog`. Both `openwork connectors tools` and
`openwork connectors read-only` request it.

A fallback response has `source: "catalog"` and the same policy as a live
response. Each tool has a name, an optional title and description,
`inputSchema: { type: "object" }`, and `annotations.readOnlyHint`.

- Tool execution and credential lookup are unchanged. No member's credential is used for another member.
- The fallback returns static metadata only. It makes no upstream request
  or token exchange and does not reuse another member's listing.
- It applies only after membership, organization scope, and connection access
  checks pass. It requires a sandbox record and an external MCP connection with
  key `sandbox-<app>` and URL `<sandbox.connectorBaseUrl>/<app>/mcp`. It applies
  when the caller has not connected, not when an issuer hold blocks access.
- Without the query parameter, the route still returns the usual 409 and sign-in prompt for an unconnected caller.

The catalog copies the sample workplace simulator's tool definitions.
`ee/apps/den-api/test/sandbox-tool-catalog.test.ts` checks that they match.
The native Microsoft 365 sample connector is not covered because this route
never lists tools for native connectors.
