# Agent rules shared by Desktop and Cloud

Desktop and Cloud chats run the same OpenCode engine and get OpenWork tools from Den. The rules around that engine were written twice. The two copies drifted and broke Cloud chats.

```text
Den                          accounts, permissions, and OpenWork tools
  ├─ apps/server             computer work and Desktop adapters
  └─ Cloud chat engine       workerd plumbing and Cloud adapters
Both use packages/agent-rules for model, instruction, tool, and approval rules.
```

The Cloud chat engine lives in `ee/apps/headless-runner/cloud-chats`.

## What is shared today

The counts and plugin names come from [`plugin-parity.ts`](../../../packages/agent-rules/src/plugin-parity.ts). They describe Desktop plugins, not all rules in the package.

| Class | Count | Plugin and Cloud use |
| --- | ---: | --- |
| `shared` | 1 | `openwork-visible-reasoning-v2`: Cloud loads the whole plugin; it needs the person's choice on the turn to take effect. |
| `shared-logic` | 13 | `agent-instruction-compose`: Cloud still assembles instructions separately. |
| | | `computer-result-hints`: The app and focus recovery hints are in the shared package, but Cloud does not call them. |
| | | `engine-base-prompt`: Cloud uses the shared replacement for the engine's stock identity line. |
| | | `openwork-agent-questions`: Cloud uses the shared wording for blocking questions. |
| | | `openwork-anthropic-adaptive-thinking`: Cloud uses catalog settings instead of the shared legacy rewrite. |
| | | `openwork-anthropic-tool-schema`: Cloud uses the shared Anthropic schema rules for agent tools. |
| | | `openwork-auto-route-v2`: Cloud does not load this plugin or offer Auto model routing. |
| | | `openwork-cloud-skills-v2`: Cloud uses the shared Library list and read logic. |
| | | `openwork-title-recovery`: Cloud titles come from the first prompt; Cloud does not use the shared title recovery. |
| | | `provider-safe-tool-schema`: Cloud uses the shared checks and normalization for tool schemas. |
| | | `request-tool-scope`: Cloud uses its own tool registry, not the shared per-request grouping rules. |
| | | `session-activity`: Cloud uses its own run and session routes, not the shared activity summary. |
| | | `session-read-detail`: Cloud uses native history routes, not the shared transcript and usage mapper. |
| `equivalent` | 2 | Cloud has its own implementation. |
| `desktop-only` | 25 | These plugins are specific to Desktop. |
| `gap` | 16 | See below. |

### Gaps and what each still needs

- `cloud-coding-turn-release`: Cloud chats need a supported Cloud Coding launch path and a turn-end hook that can release its lease.
- `computer-routing-v2`: Cloud needs a host adapter that supplies the selected Computer, permission checks, and dispatch to the common routing rule.
- `openwork-agent-permissions-v2`: Desktop needs an adapter that supplies its permission hooks and organization rules to the shared approval engine.
- `openwork-capabilities-knowledge`: Cloud needs a published OpenWork documentation index and authorized tools to search and read it.
- `openwork-cloud-agents-v2`: Den needs a member-scoped plugin agent catalog route and the Cloud engine must validate agents before registering them.
- `openwork-codemode-discovery-v2`: The Cloud engine bundle needs Acorn before it can use the discovery rewrite with a script-facing tool search and catalog.
- `openwork-context-v2`: Cloud needs to provide its authorized chat context through the shared host interface and register the common instruction assembly hook.
- `openwork-extensions-preview-steering`: Cloud needs a host source for connector and extension readiness and must feed it into the common steering rule.
- `openwork-extensions-preview`: Cloud needs authorized session and proposal APIs and explicit engine registrations for the affordances that do not require Desktop UI state.
- `openwork-gateway-quota-v2`: The Cloud model proxy must preserve quota markers for an engine hook to recognize and present without retrying.
- `openwork-mcp-results-v2`: Cloud needs to capture nested calls and apply the shared result shaping before storing or returning their details.
- `openwork-mcp-server-events-v2`: Cloud needs permission-checked subscriptions owned by a chat and durable delivery with expiry and cancellation.
- `openwork-pdf-attachments`: Cloud needs a PDF renderer and a shared attachment policy that selects native PDFs, text, or page images based on model support.
- `openwork-spreadsheets`: Cloud needs workbook tooling backed by authorized Computer files, with the same bounded read and verified edit operations.
- `presentation-render-v2`: Cloud needs a slide renderer with suitable fonts and a bounded path for returning slide images to the model.
- `presentation-review-v2`: Cloud needs a post-tool hook that reads authorized output decks, checks them, and attaches findings and rendered previews.

## Add or move a rule

1. Put the rule in `packages/agent-rules` and import it by module path. Keep file, process, and network work in the host adapters.
2. Give a shared plugin just the context it needs, without importing the engine SDK. Keep the Desktop plugin file as a re-export because Desktop loads it by path. Wrap the Cloud plugin with `Plugin.define` and register it with the host.
3. Prove a move keeps Desktop output identical with an existing test or a snapshot. When Cloud adopts the rule, delete the Cloud copy in the same change.
4. Update `plugin-parity.ts` with what Cloud uses, what it does instead, or why the plugin stays Desktop-only. The published `opencode-openwork` plugin cannot depend on this private package; test any rule it needs to keep as a copy against the same cases.

The [package README](../../../packages/agent-rules/README.md) has the plugin shape. Three checks fail the build:

- `portable.test.ts` rejects computer-specific imports and imports that climb out of the package.
- `plugin-parity.test.ts` rejects missing or stale classifications and checks that the claimed shared imports or Cloud replacement files exist.
- Den API's `cloud-agent-parity.test.ts` checks that every agent tool has a current Cloud policy and that the [Cloud chats tool table](../cloud-chats/README.md#tools-shared-with-desktop) matches it.

## Host interface

[`AgentHost`](../../../packages/agent-rules/src/host.ts) describes what a shared rule can ask of the runtime. It holds only what a shared rule uses today, so it has two methods. The [Desktop adapter](../../../apps/server/src/agent-host.ts) and [Cloud adapter](../../../ee/apps/headless-runner/cloud-chats/agent-host.mjs) implement both.

| Method | Desktop adapter | Cloud adapter |
| --- | --- | --- |
| `listSkills` | Reads and filters the Library catalog through the local server. | Lists the Library skills the member may read, through Den. |
| `readSkill` | Reads verified Library text and supporting files. | Reads skill text and supporting files the member may read, through Den. |

Connected accounts and Computers are not on the interface. Those calls stay on each side's own approval path until a shared rule needs them. [The plan](./plan.md) lists what moves next.

## Approvals

Cloud's tool registry consults the shared approval decision table for whether to run, ask, or refuse a call. Desktop still uses its engine permission rules for prompting, and this change did not alter when Desktop asks. `apps/server/test/approvals-conformance.test.ts` compares Desktop with the table and fails when its named list of differences changes. See [Agent approvals](./approvals.md#same-actions-today) for the side-by-side decisions and known differences.

## Known differences in this release

- Company desktop policies do not apply to Cloud chats.
- Cloud asks only blocking questions; it has no nonblocking question or form tool.
- Organization plugin agents and their named subagents are not available in Cloud.
- Cloud scripts cannot discover tools. They can call eligible tools by exact name.
- Cloud sets Claude thinking from the model catalog, which differs from Desktop for some Claude 4.x models.
- The visible-reasoning plugin loads in Cloud but has no effect unless the Cloud turn request carries the person's choice.
- Cloud does not offer Auto model routing. The separate Auto approval mode is available.
- Creating or updating an artifact in Cloud always asks first in Build; Plan refuses changes.

## Deploy order

Den deploys first. Roll the Cloud chat fleet by hand afterward. Every Den response must remain acceptable to the running engine: add fields only where it ignores unknown fields, and keep a route until no running version uses it.
