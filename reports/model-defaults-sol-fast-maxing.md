# Experience model defaults: implementation plan

The [product plan](model-defaults-plan.md) defines the admin workflow and acceptance examples. This is the parallel delivery plan for the six P0 and P1 items, based on `dev` at `ae907f6285`. The release unit is the combined feature. Keep the prior sponsored-agent branch separate.

## Integration status

All 20 units were integrated on `feat/experience-model-defaults`. Unit 10 needed one follow-up: the Workbot client previously sent its cached default as an explicit pick. The client now passes an unpinned request to Den and uses the returned model. The shared runner client preserves the stored model for retries.

| Priority | Admin outcome | Verification |
|---|---|---|
| P0 | Separate Workbot and Slack choices | The same member gets different aliases in Workbot and Slack. The Workbot switch and Slack installation remain independent. |
| P0 | Ordered defaults | A missing grant skips the first candidate. A strict team rule blocks instead of appending the organization list. Conflicting teams without an organization rule block. |
| P0 | Preview and explain | The CLI compares the old and proposed result. The API recomputes impact on save. Blocked and unverified results require `--allow-blocked`. |
| P0 | Person-level authorization and spending | The authenticated API refuses a spent provider before issuing a Workbot token. A collaborator uses their own alias. A zero agent cap prevents chat dispatch. |
| P1 | Desktop, agent chat and routine defaults | Desktop config returns the member's alias. Chat uses the chatting member and headless runs use the existing run-as member. Pins and retries keep the original model. |
| P1 | Organization validation | `models validate` groups active members by outcome and reason. `--for` restricts the report to one experience. |

The flag `experienceModelPreferences` starts off on cloud and self-hosted deployments. See the [rollout guide](../docs/features/experience-model-preferences/README.md) and [CLI reference](../packages/cli/README.md#workbot-access-and-model-defaults).

### Scope of the checks

The new ordered lists target Gateway models. Readiness comes from current grants and credential records. The preview makes no live provider call. Externally managed or unreadable budgets give an unverified result. The Gateway enforces each request; settled usage does not reserve funds for in-flight turns. Existing agent caps use recorded routine spend. Chat costs remain attributed to the member.

Desktop gets a starting model on supported engines. Workspace choices take priority. When a list is blocked, Den omits the organization default and the desktop can still use local settings. The report evaluates member defaults, not a specific agent's permissions or a particular pinned job. Admin web settings, configuration-file import/export, and targeting a specific agent or routine in `explain` are follow-up work outside the six CLI/API items.

### Verification record

- The baseline CLI rejected the new commands. The working CLI passed a local end-to-end run against Den and disposable MySQL: Workbot enablement, preview, save, member fallback, explain, organization validation, independent defaults, desktop alias, and reset.
- 37 database-backed cases passed across eight suites. They included a shared chat, a personal-agent routine and an ordinary Automation sent through the real Den client to an HTTP runner fixture. Slack and model providers used test fixtures. No production billing or upstream credential probe was involved.
- 65 Den cloud-agent and preference tests, 9 Workbot Gateway tests, and 8 shared schema and selection tests passed. The full CLI run had 375 passes, 11 skips, and no failures. Route audit coverage matched all 1,238 live keys.
- The CLI source and preference acceptance test typecheck passed. Including the full installer test tree brings in `ee/apps/landing/lib/pack-cli.ts`. The original and changed CLI both report the same seven module-format errors in that file.
- The final `pnpm check` passed the shipped typecheck, API contract generation and lint, and all other checks except `desktop-electron` and `file-action-parity`. Both passed together on a focused rerun. Den and Workbot also passed their package typechecks. The disposable MySQL server was shut down after verification.

## Work units

Paths under `src` below are relative to `ee/apps/den-api/src` unless another package is named.

1. `packages/features` and `docs/features/experience-model-preferences`: declare an off-by-default rollout and document recovery.
2. `packages/types/src/den/model-preferences.ts` and its package export: shared schemas, precedence and deterministic selection with tests.
3. `src/model-preferences/store.ts`: organization metadata persistence, isolation, team and membership lookup and rollout.
4. `src/model-preferences/catalog.ts` and `src/workbot/gateway-model.ts`: verify organization choices, resolve member-specific aliases and credential readiness read-only.
5. `src/model-preferences/resolve.ts`: one decision for execution, previews and diagnostics.
6. `src/model-preferences/spend.ts`: member and provider-specific Gateway budget checks with hard stops.
7. `src/model-preferences/eligibility.ts`: independent Workbot, Slack, desktop, agent and routine eligibility diagnostics.
8. `src/model-preferences/report.ts`: member explanations, preview and organization validation.
9. `src/routes/org/model-preferences.ts` and `src/routes/org/index.ts`: guarded administration API and contract.
10. `src/workbot/routes.ts` and `src/workbot-proactive/worker.ts`: Workbot default selection and authorization.
11. `src/slack-assistant/headless.ts`, `src/slack-assistant/worker.ts`: independent Slack model selection, including mentions.
12. `src/personal-agents/standing-chat.ts` and `src/automations/headless-agent-executor.ts`: chat and routine selection, including explicit and resumed runs.
13. `src/default-model.ts` and desktop config integration: new-chat preferences with existing aliases and user choices.
14. `packages/cli/src/main.ts`, parser, and `commands/workbot.ts`: command registration and enablement CLI.
15. `packages/cli/src/commands/model-preferences.ts`: defaults, preview, explain, validation and output.
16. `packages/cli` tests: command-level acceptance and failure tests.
17. `ee/apps/den-api/test/api/model-preferences.api.test.ts`: real authenticated API and database proof.
18. `src/headless-runner/resume-grants.ts` and adjacent resume tests: audit and harden member/model binding on resume.
19. `packages/cli/README.md`: current command examples and migration notes.
20. `ee/apps/den-api/test/model-preferences-runtime.test.ts`: independent tests for runtime selection, fallback, budget exhaustion and refusals.

## Integration contract

The following names are the initial integration boundaries. Use `.js` relative imports in Den. Export shared types from `@openwork/types/den/model-preferences`. Do not depend on generated files or another worker's progress. Use the existing feature registry key `experienceModelPreferences` (unit 1 declares it). Model lists contain Gateway models identified by **provider instance ID plus upstream catalog ID**, never another member's alias. Desktop also uses this representation for ordered Gateway preferences, preserving all existing sources when unset. Keep legacy settings untouched. No model access is granted by preference writes.

```ts
// unit 2, shared exports; each named type also has a lowerCamelCase ...Schema export
type Experience = "workbot" | "slack" | "desktop" | "agent-chat" | "routine"
const experiences: readonly Experience[] // all five
type PreferenceChoice = { providerId:string; modelId:string }
type PreferenceRule = { experience:Experience; teamId:string|null; models:PreferenceChoice[] }
type PreferenceChange = { experience:Experience; teamIds:string[]; models:string[]; allowBlocked?:boolean }
// [] teamIds means everyone; [] models means reset/inherit. 1..10 unique choices otherwise.
type PreferenceMember = { organizationId:string; memberId:string; userId:string; email:string; teams:{id:string;name:string}[] }
type PreferenceSelection = { models:PreferenceChoice[]; source:"team"|"organization"|"legacy"; teamConflict:boolean; teamName?:string }
type Candidate = PreferenceChoice & { alias:string|null; reason?:string }
type SpendCheck = { state:"ok"|"blocked"|"unverified"; buckets:{name:string; timeframe:string; usedMicroUsd:number; allowanceMicroUsd:number; hardLimit:boolean}[] }
type ExperienceDecision = { experience:Experience; source:"team"|"organization"|"legacy"; teamConflict:boolean; teamName?:string; status:"selected"|"blocked"|"unverified"|"off"|"setup"|"legacy"; selected:PreferenceChoice|null; skipped:{modelId:string;reason:string}[]; reason?:string; spend?:SpendCheck }
type PreferenceReport = { members:{memberId:string;email:string;decisions:ExperienceDecision[];previous?:ExperienceDecision}[]; saved?:boolean }
function selectPreferences(rules:PreferenceRule[],experience:Experience,teams:PreferenceMember["teams"]):PreferenceSelection
function applyPreferences(rules:PreferenceRule[],change:PreferenceChange,models:PreferenceChoice[]):PreferenceRule[]
function pickCandidate(candidates:Candidate[]):{selected:Candidate|null;skipped:ExperienceDecision["skipped"]}

// unit 3 store.ts, asynchronous
type PreferenceActor = {organizationId:string;userId:string;memberId?:string}
preferencesEnabled(actor:PreferenceActor):Promise<boolean>
readRules(organizationId:string):Promise<PreferenceRule[]>
saveRules(organizationId:string,change:PreferenceChange,models:PreferenceChoice[]):Promise<void> // applyPreferences on locked metadata, validate teams
preferenceMember(actor:PreferenceActor):Promise<PreferenceMember> // require matching active member
preferenceMembers(organizationId:string,memberId?:string):Promise<PreferenceMember[]>

// unit 4 catalog.ts
resolveChoices(organizationId:string,models:string[]):Promise<PreferenceChoice[]> // exact ID or providerId/modelId, throw Error("unknown_model"|"ambiguous_model"|"model_source_unavailable")
preferenceCandidates(member:PreferenceMember,experience:Experience,models:PreferenceChoice[]):Promise<Candidate[]> // ordered, read-only, throw on unverified; desktop accepts desktop-supported Gateway
// unit 6 spend.ts: throw or unverified for unknown; do not mutate
preferenceSpend(member:PreferenceMember,providerId:string):Promise<SpendCheck>
// unit 7 eligibility.ts; null means eligible
preferenceEligibility(member:PreferenceMember,experience:Experience):Promise<{status:"off"|"setup"|"unverified";reason:string}|null>
// unit 5 resolve.ts: evaluate only model selection and spending; eligibility is checked by existing runtime or unit 8 for diagnostics
decidePreference(member:PreferenceMember,experience:Experience,rules:PreferenceRule[]):Promise<ExperienceDecision & {alias?:string}>
resolveExperiencePreference(actor:PreferenceActor,experience:Experience):Promise<{model:string;choice:PreferenceChoice;source:"team"|"organization";teamName?:string}|null>
// null ONLY if flag off or no applicable policy (legacy); model is a member alias; throw PreferenceRefusal with .reason:string if blocked/unverified. Check hard limits after selection, NEVER as a reason to try another model.
// unit 8 report.ts
preferenceReport(organizationId:string,options:{memberId?:string;experience?:Experience;change?:PreferenceChange;models?:PreferenceChoice[]}):Promise<PreferenceReport> // remove alias, check eligibility; include affected members only on preview
```

Unit 9 API base `/v1/org/model-preferences`: `POST /preview` and `PUT` base take `PreferenceChange`, `GET /members/:memberId` and `GET /validate` optionally take `?experience=...`. All return `PreferenceReport`. `PUT` recomputes preview and returns 409 `{error:"blocked_members",report}` for blocked or unverified unless `allowBlocked`; never bypass authorization. GET base returns `{rules:PreferenceRule[]}`. Guard reports with model admin and requisite spending/member visibility permissions. Use organization team IDs. Fail closed on bad requests. Unit 15 calls these endpoints via existing CLI session helpers with `--dry-run` always performing server preview and `--allow-blocked` for acknowledgement. Unit 14 registers named exports `setDefault`, `explain`, `validate` from `commands/model-preferences.ts`; `list`, `enable`, `disable` from `commands/workbot.ts`. Accept `models default <models...> --for <experience> (--everyone|--teams <names>) [--dry-run] [--strict] [--allow-blocked]`, `models default --inherit ...`, `models explain <email-or-id> [--for <experience>]`, `models validate [--for <experience>]`, `workbot list|enable|disable`. JSON output for automation. A selected default does not override pinned requests; legacy defaults remain in use on all unset experiences. Only changed paths should be tested by individual workers; integration checks run centrally.
