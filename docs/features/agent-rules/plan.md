# Plan: one set of agent rules for Desktop and Cloud

Desktop and Cloud chats run the same OpenCode engine and get OpenWork tools from the same server. What existed twice was the layer of agent rules around the engine: model setup, instructions, engine plugins and approvals. On Desktop those rules are 57 engine plugins inside the OpenWork server. The Cloud engine loaded none of them and kept its own copies, which drifted.

This page is the plan and its status. [The feature page](./README.md) describes what exists now.

## Target shape

```text
packages/agent-rules/            one copy
  models/                        model and provider rules
  instructions/                  prompt wording and assembly
  plugins/                       shared engine plugins
  approvals/                     what runs, what asks, what is refused
  host.ts                        what a rule may ask of where it runs

apps/server                      Desktop: loads the rules, keeps all computer work
ee/apps/headless-runner          Cloud: loads the rules, keeps workerd plumbing
  /cloud-chats
ee/apps/den-api                  unchanged role: accounts, permissions, tools
```

## Rules for every step

1. **Move, don't change.** A moved rule keeps Desktop's output identical, proven by its existing tests.
2. **Keep the Desktop file.** Packaged Desktop builds load plugins by path, so each moved plugin leaves a re-export with exactly the names it exported before.
3. **Delete the Cloud copy when Cloud adopts the shared rule.** Otherwise there are three copies.
4. **Den stays deployable before the fleet.** Every server response must be accepted by the engine version already running.
5. **Never change when Desktop asks a person for approval as a side effect.** Each such change is its own decision.
6. **One pull request for phases 0 to 4.** Each rule is still its own unit with its own tests.

## Phases and status

| Phase | Goal | Status |
| --- | --- | --- |
| 0. Guardrails | Know the gap and stop it growing | Done |
| 1. Model rules | One copy of model and tool-definition rules | Done, with one documented difference |
| 2. Self-contained plugins | Move plugins that need nothing from the server | Done for those that apply to Cloud |
| 3. Host interface | Rules that need the server go through one small interface | Started: Library skills moved; six plugins planned |
| 4. Approvals | One decision table | Cloud done; Desktop compared, not changed |
| 5. Widen what Cloud can do | More actions in Cloud, each with its approval decision | Not started, by design |

### Phase 0: guardrails

- `plugin-parity.ts` lists all 57 Desktop plugins as shared, shared logic, equivalent, Desktop-only or gap. A test fails when a plugin has no entry or a stale one.
- Tool definitions served to Cloud chats are checked against the same provider-safety rule Desktop uses.
- `bench-live-claude.mjs` runs a tool call and follow-ups against a real Claude model through the Cloud engine and confirms that signed reasoning is replayed and accepted. It needs a real key, so it is run by hand.
- A refused model request now logs a fixed reason code and field path, with no text written by the provider.

### Phase 1: model rules

- Shared: model compatibility, the Claude tool-definition fix, the provider-safe schema rule, Claude adaptive-thinking settings, the identity line.
- Desktop and Den import them. The Cloud engine uses the schema rules and the identity line and no longer has its own copy.
- Difference kept: Cloud sets Claude thinking from the model catalog. The Desktop rule gives different settings for some Claude versions, so adopting it would change live behaviour.
- `packages/opencode-plugin` is published and cannot depend on a private package. It keeps its copy.

### Phase 2: self-contained plugins

- Shared: visible reasoning, Auto routing, title recovery, request tool scope, session activity, question wording, computer result hints, transcript clipping.
- The Cloud engine loads the visible-reasoning plugin unchanged, which proved that a Desktop plugin runs in the Cloud engine as written.
- Left on Desktop with a recorded reason: provider keys and filters, Drive and Gmail attachment handling, session groups, app and browser control, private values, sandbox mode, desktop policy.

### Phase 3: host interface

- `host.ts` holds only what a shared rule uses today: listing and reading Library skills. Desktop and Cloud each implement it.
- The Library skills rule is shared and both sides use it.
- Planned, each needing more groundwork first: computer routing, in-chat permissions, context assembly, extension steering, usage-limit messages, tool result shaping.

### Phase 4: approvals

- `approvals/decide.ts` is one decision table: run, ask or refuse, from the agent mode, the approval mode, the effect of the action and who is calling.
- Cloud's tool registry takes its decisions from it. Ask mode now also covers sub-agent delegation and Library skill reads, an unreadable approval mode is treated as Ask, and a switch from Auto to Ask can no longer be outrun by an action already in flight.
- Desktop's approval engine is unchanged. A conformance test compares it with the table and holds a named list of the differences, so the list cannot grow unnoticed and each entry can be closed on its own.
- [Agent approvals](./approvals.md) has the side-by-side behaviour.

### Phase 5: widen what Cloud can do

Not part of this change. Each new action in Cloud needs its own approval decision and a browser journey.

## What remains

- The 16 plugins marked `gap` in `plugin-parity.ts`, each with a sentence on what it needs first.
- Desktop's differences from the decision table, one decision at a time.
- Carrying the person's "show reasoning" choice on the Cloud turn request, so the shared plugin has something to act on.
- Auto model routing in Cloud, nonblocking questions and forms in Cloud, organization plugin agents in Cloud, tool discovery for Cloud scripts.
- Company desktop policies do not apply to Cloud chats. Whether they should is a product decision.

## How we will know it worked

- The count of Cloud-only rule files goes down, and the parity lists say why each remaining one exists.
- The same prompt gives the same tool calls and the same approval prompts on Desktop and Cloud, proven by one journey suite run against both.
- A new Desktop plugin or tool cannot ship without someone deciding what Cloud does with it.
