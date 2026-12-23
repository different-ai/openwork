# Release Changelog Tracker

Internal preparation file for release summaries. This is not yet published to the changelog page or docs.

## v0.18.80

#### Commit
`dd59ee54`

#### Released at
`2026-12-14T21:00:43Z`

#### Title
Visual Office previews, smoother chat, and more self-hosted features by default

#### One-line summary
Desktop chat renders Word and PowerPoint files visually, keeps questions and activity easier to follow, and gives admins and self-hosters stronger skill sync, AI Gateway controls, and out-of-the-box capabilities.

#### Pull requests
| PR | Audience | Decision | Reason |
|---|---|---|---|
| #8385 | everyone | Included | Newly published skills work right away from Library, Markdown titles parse cleanly, and plugin pages list their agents and workflows |
| #8384 | admins | Included | TrueFoundry admin verification no longer fails on tenants at their user seat limit |
| #8310 | admins | Included | Gateway operators can opt selected Bedrock roles into verified email attribution in sessions and logs |
| #8380 | self-hosters | Included | Single-organization deployments block workspace bootstrap enrollment and bind internal MCP session scope |
| #8378 | admins | Included | AI Gateway handles compressed upstream responses, no-transform headers, and truncated bodies reliably |
| #8376 | desktop users | Omitted | Behind the off-by-default compact chat activity feature |
| #8373 | self-hosters | Included | Self-hosted Enterprise deployments on private corporate or VPN networks can open interactive Connect apps |
| #8372 | desktop users | Included | OpenWork Enterprise can sign in when a workspace serves its API at `/api/den` on the same server |
| #8371 | desktop users | Omitted | Behind the off-by-default Office visual review feature |
| #8370 | desktop users | Omitted | Behind the off-by-default compact chat activity feature |
| #8368 | self-hosters | Included | Enterprise Desktop confirms custom HTTPS API hostnames once before sign-in and requires prior trust for remote CLI login |
| #8362 | self-hosters | Included | Grandfathered Enterprise workspaces on self-hosted OpenWork keep audit history and capture after upgrading |
| #8366 | self-hosters | Included | Helm chart adds opt-in Gateway API HTTPRoute support for AI Gateway and Workbot |
| #8365 | self-hosters | Included | Helm chart adds opt-in Gateway API HTTPRoute support for Den Web and Den API |
| #8364 | self-hosters | Included | Helm chart adds an opt-in Kubernetes Ingress for AI Gateway |
| #8363 | everyone | Included | Editing a paused Automation keeps it paused, and activating an expired one-time Automation is rejected clearly |
| #8361 | desktop users | Included | Desktop sync recovers from brief database locks and keeps active requests connected while closing |
| #8356 | admins | Included | Missing connector or plugin filters and invalid page router state return clear 4xx responses instead of server errors |
| #8311 | desktop users | Included | Failed chats show a red dot in the sidebar until retried or cleared |
| #8354 | desktop users | Included | Video references stay inline until a frame is ready, avoiding empty player flashes |
| #8353 | website visitors | Included | Product pages guide visitors directly to Workbot, Connect, Cloud, and Desktop actions |
| #8351 | everyone | Omitted | Microsoft Teams message search, rich sends, and assistant bot are behind off-by-default features |
| #8349 | website visitors | Included | Website leads with Desktop and an interactive invoice preview plus a guide for people switching from Claude |
| #8345 | desktop users | Omitted | Behind the off-by-default compact chat activity feature |
| #8344 | website visitors | Omitted | Visual homepage background polish only |
| #8343 | website visitors | Included | Comparison pages explain remote mobile sessions, Slack delegation, and model choice |
| #8340 | website visitors | Included | Homepage highlights booking a demo and trying a guided weekly update |
| #8339 | admins | Omitted | Moving Workbot settings into Manage is behind an off-by-default feature |
| #8336 | desktop users | Included | Chat keeps focused interactive forms in view and stops artifact cards from flickering while streaming |
| #8335 | self-hosters | Included | Administrators can allow up to five minutes for OpenWork to start on slower computers |
| #8329 | admins | Omitted | Moving remote access and sandbox setup to Computers is behind an off-by-default feature |
| #8334 | admins | Omitted | Control map policy switches and service checks are behind an off-by-default preview |
| #8331 | desktop users | Included | Interactive apps in chat stay mounted and keep form input when a reply finishes |
| #8330 | admins | Omitted | Trimming the AI provider list from Diagnostics is behind an off-by-default feature |
| #8306 | desktop users | Included | Longer inline scripts using private values no longer fail at 512 characters per argument |
| #8325 | admins | Omitted | Organization settings section index and sidebar reordering are behind an off-by-default feature |
| #8328 | desktop users | Included | Removes the built-in browser's "Secrets for this chat" key button and dialog; private-value prompts remain in chat |
| #8314 | desktop users | Included | Clearer chat presentation with text actions, bordered questions, and wrapped permission details |
| #8327 | admins | Omitted | Control map setup and policy blockers are behind an off-by-default preview |
| #8326 | website visitors | Included | Adds self-hosted chat comparisons, rollout examples, and worked cost estimates |
| #8323 | self-hosters | Included | Helm Standard profile accepts Differently's internal AI Gateway service address |
| #8324 | admins | Included | Organization configuration exports omit rollout switches for features that are already standard |
| #8322 | admins | Included | Graduates twelve features on Cloud and enables eleven by default on self-hosted installations |
| #8321 | desktop users | Omitted | Audio and video recording analysis is behind an off-by-default feature |
| #8313 | self-hosters | Included | Operators can pin container images by digest and verify Helm release handoffs |
| #8319 | admins | Included | Graduates simplified Automation review and the Workbot settings page on Cloud |
| #8320 | everyone | Included | Cloud Coding commits credit OpenWork with its official GitHub App identity |
| #8318 | self-hosters | Included | Helm chart offers Standard (with AI Gateway) and Minimal installation profiles with a pre-install report |
| #8317 | everyone | Included | Cloud Coding opens pull requests directly from chat without a second push approval and credits OpenWork |
| #8316 | admins | Included | Retires eight completed Cloud rollout switches so those features are standard on Cloud |
| #8309 | desktop users | Included | Gives slow workspace starts more time to finish and retries the same workspace on timeout |
| #8210 | desktop users | Included | Pressing Stop returns attached files, mentions, and pasted text from unsent follow-ups to the composer |
| #8289 | admins | Included | GitHub skill discovery clearly reports skipped skills, synced counts, and why read-only skills cannot be edited |
| #8308 | desktop users | Included | Lets people type plan revisions directly inside an agent proposal card without clearing the main chat box |
| #8271 | website visitors | Included | Docs explain skill archive limits, GitHub-synced skill files, and read-only synced skills |
| #8303 | desktop users | Omitted | Report cards and slide layout checks are behind an off-by-default feature |
| #8206 | website visitors | Included | Docs add Workbot and cloud agent eligibility to the AI Gateway provider support reference |
| #8205 | website visitors | Included | Adds a phased self-hosted rollout guide with Phase 1 verification checkpoints |
| #8204 | self-hosters | Included | Aligns public self-hosting docs for OpenWork Web, Workbot, sandboxes, AWS ECS, and Azure AKS |
| #8255 | self-hosters | Included | MySQL `sslmode=verify-full` and `VERIFY_IDENTITY` now verify the server hostname |
| #8295 | admins | Included | Adds per-provider budget authority delegation, private TrueFoundry manifest pricing, and non-retryable budget stop actions |
| #8304 | admins | Included | Restores private skill downloads and replaced-configuration downloads in the dashboard |
| #8297 | desktop users | Included | Compact inline agent questions that clear reliably and ask only when genuinely blocked |
| #8302 | everyone | Omitted | Reverts #8301 within the same release; net no change to OpenWork Models |
| #8301 | everyone | Omitted | Reverted by #8302 within the same release; net no change to OpenWork Models |
| #8300 | internal | Omitted | Automated model catalog refresh with no described user-visible change |
| #8299 | desktop users | Included | Word `.docx` files render visually in the side panel with pages, styles, lists, tables, images, and links |
| #8296 | desktop users | Included | PowerPoint `.pptx` files render visual slides in the side panel with layouts, colors, tables, charts, and images |
| #8294 | self-hosters | Included | Fixes packaged MySQL emoji fallback, table-scoped runtime DB boot, and self-healing fenced TCP startup |
| #8292 | self-hosters | Included | Hardens MySQL `utf8mb4` startup checks, writer-stopped upgrade fencing, and fresh-install collations |
| #8291 | admins | Included | TrueFoundry gateway supports weighted sticky routing, Auto Routing, aliases, Azure foundation models, and runtime spend telemetry |
| #8286 | admins | Included | TrueFoundry gateway discovers `virtual-model` routes and preserves regional Bedrock pricing |
| #8281 | self-hosters | Included | Preserves literal private-use characters on `utf8mb4`, avoids splitting emoji on `utf8mb3`, and restores folded emoji on conversion |
| #8284 | self-hosters | Included | Config exports and imports now migrate eligible member Desktop Automations (arriving paused) |
| #8285 | admins | Included | SCIM user listing and lookups now paginate reliably beyond 100 users |
| #8283 | admins | Included | SCIM provisioning gets a 1,500 requests/minute per-organization rate limit (configurable on self-hosted) with `Retry-After` |
| #8287 | desktop users | Included | Unifies running background subagent counts and moves `Stop all` into the Agents tray header |
| #8276 | desktop users | Omitted | Layered private-value permissions are behind the off-by-default private values feature |
| #8267 | admins | Included | Skills synced from a GitHub repository are now read-only in OpenWork so edits are not overwritten |
| #8266 | admins | Included | GitHub-synced skills keep their last working version when a folder file breaks a size or symlink rule |
| #8265 | admins | Included | Large skill `.zip` archives over 4.5 MB can now be downloaded directly from the dashboard |
| #8269 | desktop users | Included | Stops continuous background CPU and disk writes after a remote session link has ended |
| #8268 | desktop users | Included | Eliminates multi-minute freezes when reopening large conversations scrolled to older messages |
| #8264 | admins | Included | Skills synced or imported from GitHub now bring all supporting files in their folder, including images |
| #8263 | admins | Included | Skill `.zip` archives up to 40 MB can now be uploaded directly from the web dashboard |
| #8150 | everyone | Included | Restores nested tool results, app launch cards, connection statuses, and automation proposals in chat |
| #8262 | website visitors | Included | Lists Concentrate alongside OpenRouter in the AI Gateway provider docs |
| #8250 | desktop users | Included | Replaces the chat header computer picker with a compact list of ready computers and a guided "Add a computer…" dialog |

#### Behavior changes and removals
- The built-in browser's "Secrets for this chat" key button and dialog have been removed; private-value requests remain in chat.
- Skills synced from a connected GitHub repository are now read-only in OpenWork (dashboard, API, and archive uploads refuse edits with a notice to update the source repository).
- On OpenWork Cloud, twenty-two completed rollout controls are now standard behavior and can no longer be toggled off individually (including artifact storage, tool permissions, simplified Automation review, Workbot settings page, Slack uploads and rich messages, Computers, and remote live sync). On self-hosted installations, eleven of those features are now enabled by default for organizations without saved overrides, while existing operator and admin settings are preserved; organization configuration exports no longer include rollout switches for standard features.
- The chat header computer picker now lists only computers that are ready to use, moving computers that need setup into a guided "Add a computer…" dialog. Agent questions appear as compact inline lines that clear automatically and ask only when blocked. `Stop all` for local background subagents now lives in the Agents tray header instead of a duplicate banner above the composer.
- Cloud Coding pull requests requested in interactive chat now open directly on GitHub without a second push approval and credit OpenWork as co-author.
- Editing a paused Automation now preserves its paused state instead of activating it, and activating an elapsed one-time Automation is rejected with a clear error.
- Single-organization self-hosted deployments now reject workspace bootstrap requests so temporary setup agents cannot enroll into the main organization. Grandfathered Enterprise workspaces on self-hosted deployments retain audit history and capture after upgrading.
- Enterprise Desktop now asks for a one-time confirmation of custom HTTPS API hostnames (and supports same-origin `/api/den` proxies) before sign-in; remote CLI `openwork login` requires the server to be trusted in Desktop first.
- MySQL connections using `sslmode=verify-full` or `ssl-mode=VERIFY_IDENTITY` now verify the server hostname against its TLS certificate.

#### Lines of code changed since previous release
193227 lines changed since `v0.18.79` (182525 insertions, 10702 deletions).
