# Model defaults that work for every team

**Product plan · December 17, 2026** · [Implementation and verification](model-defaults-sol-fast-maxing.md)

Give people model access and spending limits. Let admins choose an ordered list of models for each experience. Show which model each person will get **before** saving the change.

## The decision in one example

An admin wants Engineering on Astra 6.3 in Workbot, new desktop chats on Opus 5.5, and Slack replies on 3.3. Team Blue also uses Workbot but has no Astra grant. Sales uses Slack and desktop, with Workbot off.

| Person | Granted models | Workbot | New desktop chat | Slack reply | Monthly Gateway limit |
|---|---|---|---|---|---:|
| Sam · Engineering | Astra 6.3, Opus 5.5, 3.3 | Astra 6.3 | Opus 5.5 | 3.3 | $200 |
| Alex · Blue | Opus 5.5, 3.3 | **Opus 5.5** | Opus 5.5 | 3.3 | $50 |
| Jo · Sales | Opus 5.5, 3.3 | Off | Opus 5.5 | 3.3 | $50 |

One Workbot preference list covers Sam and Alex. Blue needs no model override. If Sam loses the Astra grant, the next new Workbot turn uses Opus. If Alex exhausts the applicable hard limit, the request stops. Choosing a cheaper model cannot bypass the limit.

These are illustrative catalog names and IDs. The example assumes working credentials, connected Slack accounts and one default Gateway spending scope.

## Why this needs a product change

Before this change, the Workbot switch and Slack connector already controlled access independently. **The model choice was coupled.** Slack read the member's shared cloud selection first, and the Slack settings endpoint discarded a submitted model choice. The same cloud choice also reached personal-agent chats and cloud-default runs. An admin could save a model that some members could not use. Desktop had a separate starting-model setting where enabled.

The biggest unlock is to separate **where a person is working** from **what they're allowed to use**. A CLI shortcut to today's shared setting would still make Sam's Slack replies use Astra.

## What an admin would do

### 1. Keep the existing commands for people, permissions and money

```bash
openwork teams create Engineering --members sam@example.com
openwork teams create Blue --members alex@example.com
openwork teams create Sales --members jo@example.com

openwork connectors access Slack --teams Engineering,Blue,Sales

openwork models allow astra-6.3 --teams Engineering
openwork models allow opus-5.5 --everyone
openwork models allow 3.3 --everyone

openwork limits set 50 --per month --everyone
openwork limits set 200 --per month --teams Engineering
openwork limits usage alex@example.com
```

This example starts with a new organization and configured providers. `connectors access` **replaces** the connector audience. The admin still enables **OpenWork in Slack** on the connector, and members connect their own Slack accounts. `models allow` adds grants; it does not remove earlier grants. Use `models list` and `models revoke` to inspect and remove them.

### 2. Enable Workbot and choose models

```bash
openwork workbot list
openwork workbot disable --everyone
openwork workbot enable --teams Engineering,Blue

openwork models default opus-5.5 --for desktop --everyone
openwork models default 3.3 --for slack --everyone
openwork models default astra-6.3 opus-5.5 3.3 --for workbot --everyone --dry-run
```

The first three commands expose existing organization and team settings, currently accessible through `config pull`, `config diff` and `config deploy`. `--everyone` sets the organization baseline; existing team overrides survive. The Workbot switch also governs **Your agent**. It does not enable Slack, desktop or scheduled Automations. To give only Engineering Workbot in a fresh organization, enable just `Engineering` above.

The last three commands choose models independently. `--everyone` on a default means **everyone already eligible for that experience**. It does not turn it on.

**Illustrative preview for the three people above:**

```text
Workbot · Astra 6.3 → Opus 5.5 → 3.3
1 first choice    Sam   · Astra 6.3
1 fallback        Alex  · Opus 5.5 — no Astra grant
1 excluded        Jo    · Workbot off
0 blocked         0 unverified
Slack and desktop selections unchanged.
```

Run the same command without `--dry-run` to save. Show the preview on every write. If the change would leave eligible people without a usable model, identify them and require explicit acknowledgement. Show missing account setup separately from a broken model policy.

### 3. Explain a person's result

```bash
openwork models explain alex@example.com
openwork models validate
openwork models default opus-5.5 3.3 --for agent-chat --everyone
openwork models default 3.3 --for routine --everyone --strict
openwork models default --inherit --for workbot --teams Blue --dry-run
```

```text
Alex · Blue
Workbot   On via Blue · model list from organization
          Astra 6.3 skipped: no grant
          Opus 5.5 selected: Everyone grant, credentials ready
Desktop   Opus 5.5 · new chats
Slack     3.3 · connector allowed, assistant enabled, account connected
Gateway   Alex · $12.40 of $50 used this month · $37.60 left
```

`explain` answers "why this person?" `validate` checks the whole organization after grants, teams, credentials or policies change. Group failures by cause and suggest the narrowest fix. Return the same facts in `--json`. Only show member, connector and spend details the caller may inspect.

## Rules that make the result predictable

1. **Check access first.** Use existing Workbot, connector, membership, ownership and sharing checks. An inaccessible experience is off, not a model failure.
2. **Identify whose turn it is.** Desktop and Workbot use the signed-in member. Slack uses the linked speaker, including a direct mention of a shared agent. A personal-agent chat uses the person chatting. A routine uses its existing run-as member; a normal Automation uses its owner. A notification delivered to Slack is still a routine. Never substitute the configuring admin or borrow the agent owner's grants.
3. **Choose one list.** An explicit chat selection or pinned routine model wins and is not silently replaced. Otherwise use the team's list for that experience, then the organization's list for that experience, then the existing inherited behavior if neither is configured. Conflicting team lists use the organization setting and appear in `explain`. An override replaces the list; exhausting it never appends another list.
4. **Only try listed models.** In order, check the person's grant, supported capabilities and credential readiness. Skip a confirmed mismatch and report why. A single entry is strict; `--strict` can make that intent explicit. If no entry qualifies, stop and name the missing requirement. If permissions cannot be verified, report that separately and retry the check. Never choose an arbitrary catalog model, grant access, or replay a partially executed turn on another provider.
5. **Enforce spending at execution.** Recheck the selected model and the member's applicable limits before dispatch. A hard stop ends the request; do not move to another model, provider or payer. Keep existing agent spending caps where applicable. On resume, preserve the original member and model and reauthorize; stop if access was revoked.

**Two important boundaries:** Desktop defaults start new chats; users can still pick another permitted model. Granting Astra to Engineering does not reserve it for Workbot. Enforcing "Astra only in Workbot" would require separate authorization work. Also, Gateway limits are per membership, not automatically a universal bill: within one scope the largest allowance wins per timeframe ($200, not $250); provider-specific scopes can replace the default scope. Show managed-model accounting separately unless verified to share that limit.

## What to ship first

| Order | Deliverable | Proof it works |
|---|---|---|
| 1 | **Workbot and Slack independently**, with ordered lists, preview and `explain` powered by the same server decision. Add the Workbot switch commands. | Sam gets Astra in Workbot and 3.3 in Slack. Alex gets Opus without a Blue exception. Jo stays out of Workbot. No extra grants. |
| 2 | **Desktop, personal-agent chats and routines.** Use the desktop starting-model setting; extend the same selection rules to `--for agent-chat` and `--for routine`. Add inspection for a specific agent or routine. | A collaborator cannot borrow the owner's model. A pinned run stays pinned. A routine delivered to Slack keeps its run-as member and routine model. |
| 3 | **Organization-wide validation and rollout.** Group failures, expose policy sources, include configuration export/import and show the same preview in admin settings. | Simulate a revoked grant, missing credential, conflicting teams, no usable model, exhausted allowance and a resumed run. Verify actual Gateway attribution and refusal on each supported path before enabling it broadly. |

**Implementation guardrail:** build from `dev` with one read-only decision function shared by preview, diagnostics and execution. Keep enforcement at the Gateway. Preserve legacy settings as inherited values until an admin explicitly adds an override. Preview the old and new result side by side; staged rollout and rollback must preserve saved lists and in-flight runs. The independent-agent grant approach in [PR #8551](https://github.com/different-ai/openwork/pull/8551) is not a dependency.

## Verified baseline

Checked against `dev` at `ae907f6285`. The examples use illustrative models and output. See the [CLI reference](../packages/cli/README.md#workbot-access-and-model-defaults) for the implemented syntax and the [rollout guide](../docs/features/experience-model-preferences/README.md) for enabling the feature.

- [Existing CLI](https://github.com/different-ai/openwork/blob/ae907f6285/packages/cli/src/main.ts#L61-L116) · [Workbot team settings](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/routes/org/workbot-team-settings.ts#L103-L112) · [Desktop defaults](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/routes/org/default-model.ts)
- [Slack setup](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/slack-assistant/routes.ts#L189-L230) · [Slack selection](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/slack-assistant/headless.ts#L22-L33) · [Shared cloud selection](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/workbot/model.ts#L65-L87)
- [Agent chat](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/personal-agents/standing-chat.ts#L337-L371) · [Routine execution](https://github.com/different-ai/openwork/blob/ae907f6285/ee/apps/den-api/src/automations/headless-agent-executor.ts#L228-L278) · [Gateway spending rules](https://github.com/different-ai/openwork/blob/ae907f6285/packages/types/src/den/gateway-usage-limits.ts#L379-L436)
