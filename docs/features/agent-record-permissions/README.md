# Agent record permissions

Part of `personalAgents` (cloud only, off by default); no flag of its own. Owner: `benjaminshafii`.

## What it does

A write row can let an agent's own run skip asking before changing one of its records. A row marked to ask first has the same effect as no row. Read rows are stored and listed but limit nothing. Reads were never checked per record.

An agent's records are its name (`agent`), brief, routines, memory, and history. One routines row can cover edits to any of its routines, including ones created later. No row covers changes to tool settings, budget, sharing, or permissions.

The OpenWork connector must be on for a row to matter. A row cannot turn it on or bypass the refusal when it is off. Existing connector approvals and rules still work as before.

The gate checks calls in this order:

1. The run must still be active and the agent must not be paused. Hard refusals still apply.
2. Any Block or blocked connector stops the call. A connector that is off also stops the call unless an existing tool rule or connector approval covers it.
3. An explicit Allow tool rule lets the call through as before. An earlier "Always allow" approval sets an Allow rule. An explicit Ask takes precedence over a conflicting Allow.
4. An explicit Ask tool rule uses the existing approval flow and skips the row check.
5. A covered write skips asking only if every record it touches has an active write row and none of those rows say to ask first. If those rows match a routine edit, the gate refuses the call unless the routine belongs to the agent and is not archived.
6. Otherwise, the default still applies: a write asks and a read is allowed.

After the gate, the operation checks the acting person's role. A call that passed the gate can still be refused or turned into a request. A collaborator's run still cannot rename the agent. A manager's routine edit still becomes a change request for the owner.

### What a run's call maps to

| Call | Record |
|---|---|
| Rename (`updatePersonalAgent` with only `name`) | `agent` |
| Update the brief (`updatePersonalAgent` with only `brief`) | `agent_brief` |
| Change the name and brief together (`updatePersonalAgent`) | Both `agent` and `agent_brief` need a write row that skips asking |
| Change, pause, or resume a routine (`updatePersonalAgentRoutine`) | `agent_routines`; the routine must belong to this agent and not be archived |
| Add a memory note (`rememberForPersonalAgent`) | `agent_memory` |
| Create a routine | Asks by default. No row applies, but an explicit Allow tool rule can still skip asking. |
| Change where the agent runs (`defaultExecutionTarget`) | Asks by default. No row applies, but an explicit Allow tool rule can still skip asking. Only the owner's run can apply the change. |
| Read | Unchanged |

### Starter rows

Every new agent gets these nine rows for itself:

| Record | Access | Asks first |
|---|---|---|
| `agent` | Read | No |
| `agent` | Write | No |
| `agent_brief` | Read | No |
| `agent_brief` | Write | Yes |
| `agent_routines` | Read | No |
| `agent_routines` | Write | Yes |
| `agent_memory` | Read | No |
| `agent_memory` | Write | No |
| `agent_history` | Read | No |

Agents created before this feature have no rows and behave as before. Their owner can run `openwork permission reset <agent>` to install the starter rows or grant individual rows.

## Who can use it

Anyone with access to the agent can list its active rows, including the agent itself under its existing tool rules. Only the owner can grant, revoke, or reset rows. These changes use the same recent sign-in check as sensitive settings. Requests using an API key are not asked to sign in again. Neither are users in an organization that turned re-authentication off. A manager gets a refusal, not a change request. An agent run can only ask the owner to make these changes.

### From the terminal

These commands manage agent record permissions, not tool rules (`agents connectors tools`) or Agent permissions (`opencode-config`). Each grant example replaces the write row for the same record.

```sh
openwork permission grant "agent:Morning Brief/routines" "agent:Morning Brief" --write
openwork permission grant "agent:Morning Brief/routines" "agent:Morning Brief" --write --ask-first
openwork permission grant "agent:Morning Brief/routines" "agent:Morning Brief" --write --once
openwork permission grant "agent:Morning Brief/routines" "agent:Morning Brief" --write --until 2027-01-31
openwork permission revoke "agent:Morning Brief/routines" "agent:Morning Brief" --write
openwork permission list --on "agent:Morning Brief/routines"
openwork permission list --for "agent:Morning Brief"
openwork permission reset "Morning Brief"
openwork permission grant "agent:Morning Brief/routines" "agent:Morning Brief" --write --dry-run
openwork permission list --on "agent:Morning Brief" --json
```

An end date must be in the future and before 2038. A date without a time expires at the end of that day in UTC. A `--once` row cannot also use `--ask-first` or `--until`.

Reset replaces the active rows with the starter rows. It asks for confirmation unless you use `--force`. Use `--dry-run` to preview a write without changing anything, and `--json` to print the listed rows as JSON.

### API routes

| Method | Path | Who |
|---|---|---|
| GET | `/v1/personal-agents/:id/record-permissions` | Anyone with access to the agent, including the agent itself |
| POST | `/v1/personal-agents/:id/record-permissions` | Owner, subject to the recent sign-in check above |
| DELETE | `/v1/personal-agents/:id/record-permissions/:permissionId` | Owner, subject to the recent sign-in check above |
| POST | `/v1/personal-agents/:id/record-permissions/reset` | Owner, subject to the recent sign-in check above |

### Storage

The `record_permission` table keeps its own history. Replacing an active row marks it removed (`removed_at`) and adds a new row. A revoke or replacement that commits before the gate decides a call takes effect for that call. It does not stop a call the gate already let through.

A `once` row is marked as spent (`used_at`) when the gate uses it to let a call through without asking. It stays spent even if the operation then refuses the change, for example because the run acts for a collaborator. Agent activity records `permission.granted`, `permission.revoked`, `permission.reset`, and `permission.used`.

## Turn it on

Turn on `personalAgents` for the organization. There is no separate switch. Turning it off hides the routes (404) and stops new runs. It does not stop a run already in flight.

## Rollout

Apply the migration that creates `record_permission` before the new API serves requests. The new API writes the starter rows in the same transaction that creates the agent. An agent created by the old API after the migration has no rows.

The read-only queries to run before and after the deploy are in [pre-deploy-check.md](./pre-deploy-check.md). Rollback is a revert of the pull request. The table can stay: nothing else reads it.

## Not built

Planned next, in this order:

1. **Request cards that name the record**, so "ask first" can show which record a run wants to change, and an approval can write a row (`source` `approval`).
2. **A change request for a manager's permission edit.** The API refuses the edit for now.
3. **Organization-wide defaults** (`permission defaults agent`) and **`permission check`**, which prints the answer and the rule that decided it.
4. **Rows for people, teams, or another agent's records.** The same table can hold them, but the API refuses them for now because nothing enforces them yet.
5. **Any screen** in the app or the admin dashboard.
6. **Records inside outside connectors**, and turning `computers grant`, `artifacts grant`, `agents secrets add` and `models allow` into aliases of this command.

Known gaps in this slice:

- **Record checks in `agent_update_self`, `agent_remember`, and `agent_note_progress`.** An owner's run can already rename the agent or rewrite its brief through `agent_update_self` without asking.
- **Using a row to override Always allow.** An "Always allow" approval for the same operation sets a tool rule that still skips asking when the row says to ask first.
- **A hard refusal for `defaultExecutionTarget` in agent runs.** No row covers this change. The existing tool rules and role check still apply.
- **Tying a `once` row to a successful change.** The gate spends the row before the operation runs.
- **A cap or cleanup for removed rows.** History is kept forever.

## How it was verified

The three API suites run against a real database. The run cases use a real run token calling `execute_capability`.

- `ee/apps/den-api/test/personal-agent-record-permissions.test.ts`: which calls map to which record, the nine starter rows, and the hard refusal of row changes by a run.
- `ee/apps/den-api/test/api/personal-agent-record-permissions.api.test.ts`: a new agent has its starter rows. With them, a rename and a memory note need no approval while a brief or routine edit asks. After a routines write row, a routine edit needs no approval. Another agent's routine, an archived routine and a standalone Automation are refused. An organization Block and an explicit Ask still win. Revoke returns the edit to asking. A once row works one time. A run cannot grant, revoke or reset. An agent with no rows asks for everything, as before.
- `ee/apps/den-api/test/api/personal-agent-record-permission-routes.api.test.ts`: validation, owner only, recent sign-in on all three writes, history kept on replace and reset, events, another organization's ids answer 404, feature off answers 404.
- `ee/apps/den-api/test/api/personal-agent-record-permission-roles.api.test.ts`: a collaborator's run is let through the gate and still refused by the operation. A manager's routine edit still becomes a change request.
- `packages/cli/test/permission.test.ts`: the four commands, their flags, `--dry-run` and `--json`.

Not covered by a test: the route's refusal of a request dispatched from MCP (the writes are not offered to MCP at all, so no test can reach it), and two calls racing a revoke.
