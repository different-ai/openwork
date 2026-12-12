# Tool permissions

Tool permissions are generally available on OpenWork Cloud. Org admins can
set Allow, Ask, or Block for an external connection's tools and apply the
rule to everyone, a team, or one member. The rules cover Connect-backed
chats, cloud Automations, Workbot, and agents. Set shared tool rules and
written rules under **Connectors**, whether or not Agents is enabled.
Agent-specific settings stay with the agent.

![Tool permissions for a connection in the OpenWork dashboard](./tool-permissions.png)

## Try it

1. As an organization admin on OpenWork Cloud, go to **Connectors**, open an external
   connection, and under **Tool permissions** set an **Ask** rule for a
   tool. Make sure the person testing it is in the selected audience.
2. Run an Automation that calls that tool on test data. The connector
   should not get the call. In the OpenWork app approve the request with
   **Allow once**. The app requests a new run, not a continuation. Check
   that this run can call the tool, then try **Block** and confirm it wins
   even if an approval is waiting to be used.

## Evaluation and approvals

- Connection disables and Workbot's existing connection holds are hard
  denials. Then the evaluator checks matching organization, team, member and
  (for agent runs) agent rules. Rules match the exact, case-sensitive tool
  name or a connection-wide `*` block.
- Any Block wins, then Ask, then Allow. Without a match, ordinary calls are
  allowed if the member already has access. Agent calls also apply the agent's
  connector settings and permission rules.
- Ask refuses the call before reaching the connector. It records one pending
  approval per requester, context, connection, and exact tool. Agent,
  Automation, and chat are separate contexts; Workbot approvals use the chat
  context. The requester can deny or approve once. Agent owners can also
  decide for others, and can set Always allow when organization policy permits.
- An unused Allow once expires after seven days. In chat the next matching
  call spends it. In a run the first matching call claims it, then later
  calls to that tool in the same run reuse it. A run that skips the tool
  doesn't spend the approval. An approval never bypasses a block.
- **Rules every run follows** gives written instructions to agent and ordinary
  cloud Automation runs. These are prompt text, not an access control.

## Storage

- `tool_permission_rule`: organization, subject kind and ID, connection,
  exact tool name (or `*`), decision, and who last changed it. The writer
  replaces exact names transactionally; there is no case-insensitive unique
  index on tool names.
- `tool_permission_org_policy`: organization and written instructions.
- `tool_approval`: requester, context, run and tool, status (`pending`,
  `denied`, `allowed_once`, `always_allowed`, `used`), decision and claim
  details. Agent approvals live here too; `personal_agent_request` is only
  for change requests.

## Availability

There is no rollout switch. To remove a tool rule, choose **Default** for its
scope on the connector. To remove instructions, clear the written rules.

Self-hosted deployments do not have shared tool rules or chat and Automation
approvals. Where Agents is available, its existing agent-only controls remain
on the Agents page.

## Not covered

Built-in connections (including Google Workspace and Microsoft 365), messages
sent as the Workbot Slack bot, and the dashboard tool tester are not covered.
People approve in OpenWork, not in Slack. Always allow outside agents is not
available; have an admin set Allow instead. Approval never resumes the run
that asked.

## Watch and verify

Watch for unexpected refusals, growth in pending approvals, or more
Automation run failures after policy changes. Check that blocked or
unapproved calls never reach connectors and that pending requests don't
duplicate on repeated attempts.
Check that a failed start after approval leaves the approval usable for the
next run.

API coverage: `ee/apps/den-api/test/api/tool-permissions.api.test.ts` for
rules, approval and dispatch behavior; `self-hosted-flags-off.api.test.ts`
for deployment gating; `personal-agent-permissions.api.test.ts` and
`personal-agent-org-rules.api.test.ts` for agent compatibility. Run each
file separately.

## Rows, the run panel and approvals

Three presentation rules came out of the first watch-through of the feature,
with the before and after of each:

- A tool row is one control with four segments, Default, Allow, Ask and
  Block, that never moves or changes width. Default says what applies
  without a rule of your own. Messages that are not about one row (the whole
  connection is blocked, a save failed) use one reserved line under the
  switch, so rows keep their height.

  ![Tool rule rows before and after](./ux-rows.png)

- The approval for an Automation sits inside the run that asked, on the
  Automations page, and that run is marked "Needs your yes" in Run history.
  After Allow once the line stays in place and offers the new run.

  ![The approval card before and after](./ux-approval.png)

- A run shows its result and "What it did" (one line per connector tool with
  its connection and outcome) first. The step-by-step list, with readable
  labels and token counts, is behind "Show steps". Nothing raw is shown.
  The ordinary Automations page shows this panel even for runs that never
  needed approval.

  ![The run panel before and after](./ux-run-panel.png)

  ![The same at narrow widths](./ux-narrow.png)

New headless runs record three small facts per connector step for that list:
the tool's name, the connection's name and how it ended (done, failed,
blocked, asked). Never arguments or results. Older runs show generic lines.
