# openwork

The `openwork` command signs you in to OpenWork Cloud and administers an
organization from a terminal, a script, or an agent.

To run the CLI from source and list your organization's members, follow the
[OpenWork CLI guide](../docs/cloud/cli.mdx).

```bash
openwork auth login                      # sign in from the browser with a one-time code
openwork auth whoami
openwork org list
openwork members list
openwork members set-role sam@example.com --role admin
openwork invitations create kim@example.com
```

Every command is `openwork <resource> <verb>`. Run `openwork --help` for the
full list, or `openwork help config` for one group.

## Signing in

`openwork auth login` prints a link and a one-time code, and waits while you
approve it in the browser. No password reaches the command. The sign-in is
saved as a profile in `~/.openwork/profiles.json`, readable only by you.

Scripts and coding agents can start sign-in and poll for approval separately:

```text
openwork auth login --start
openwork auth login --poll <device-code> [--wait <seconds>]
```

`--start` prints the link and the one-time code without waiting for approval.
Its JSON output has `verificationUri`, `verificationUriComplete` when available,
`userCode`, `deviceCode`, `expiresIn` in seconds, `expiresAt` as an ISO timestamp,
`interval` in seconds, `profile`, `baseUrl` and `next`, the poll command.
If the profile is already signed in, `--start` reports that and starts nothing
unless you pass `--force`.

Open the link in a browser to approve sign-in. Pass `deviceCode`, not `userCode`,
to `--poll`. Treat the device code like a short-lived password: anyone who can
see it can finish the sign-in after you approve it, until it is used or
expires after 15 minutes. Keep it out of shared logs and transcripts. If polling returns `authorization_pending`, the wait ended without
confirmation. Approve sign-in in the browser and run the same poll command again.

`openwork auth whoami` reports whether changes need a new sign-in. In JSON,
`signIn.at` is the sign-in time as an ISO timestamp or `null`, and
`signIn.windowMinutes` is the organization's window in minutes or `null` when
unknown. A window of `0` means a recent sign-in is not required.
`signIn.state` is one of:

- `ready`: Your sign-in is within the window.
- `needs_sign_in`: Your sign-in is too old for changes that require a recent sign-in.
- `not_required`: The organization does not require a recent sign-in, or you are using an API key.
- `unknown`: The CLI could not tell whether a recent sign-in is needed.

To renew a saved sign-in, run `openwork auth login --force`. With no one at the
terminal, run `openwork auth login --start --force`, approve in the browser,
then run `openwork auth login --poll <device-code>`.

Profiles let you keep several sign-ins, for example one per organization or
one for a self-hosted OpenWork:

```bash
openwork auth login --profile work --base-url https://openwork.example.com
openwork auth list
openwork auth switch work
```

Credentials are chosen in this order:

1. `OPENWORK_API_KEY`, an organization API key. Use this in scripts and CI.
2. `OPENWORK_API_TOKEN`, a session token.
3. `--profile`, then `OPENWORK_PROFILE`, then the profile you last switched to.
4. A sign-in made with `openwork-bootstrap login`.

While one of the two variables is set, `auth login` and `auth logout` refuse to
run, because the variable would still win.

## Choosing the organization

A profile remembers the organization you picked while signing in. Change it
with `openwork org use <id-or-slug>`, or override it for one command with
`--org <id-or-slug>` or `OPENWORK_ORG_ID`. A command stops before changing
anything when you are not a member of the organization you named. An API key
works only in the organization it was created in.

## Output

Results go to stdout; prompts, progress and errors go to stderr.

- At a terminal you get readable text and tables.
- When output is piped, or with `--json`, you get JSON. Errors are JSON too:
  `{"error": "<code>", "message": "..."}`.
- The exit code is 0 on success and 1 on any failure.

## Changes

- `--dry-run` normally prints the request a command would send instead of
  sending it. `models default --dry-run` asks the server for a preview without
  saving anything.
- Removing a member and cancelling an invitation ask first. `--force` skips the
  question. With no one at the terminal they stop unless you pass `--force`.
- Changing roles, removing members and managing invitations need a recent
  sign-in. At a terminal the command asks you to confirm in the browser and
  then finishes the change. In a script it stops and tells you to run
  `openwork auth login --force`. API keys are exempt.

## Teams, API keys and audit history

```bash
openwork teams list
openwork teams create Design --members kim@example.com,sam@example.com
openwork teams update Design --add ada@example.com --remove sam@example.com
openwork api-keys create reports
openwork api-keys create deploy --scopes config:export,config:submit
openwork audit list --from 2026-11-01 --action member.role_updated
openwork audit export --format csv --out audit.csv
```

- **Teams** are named by id or by name, and people by id or email. `teams update`
  applies `--add` and `--remove` to the team's current members.
- **API keys** are printed once, when created. Naming `--scopes` makes a config
  token for `openwork config`; `--areas` limits it to some configuration areas.
- **Audit history** needs audit logs to be on for the organization. `audit list`
  shows one page of operations, newest first, and the option to ask for the next.
  `audit export` downloads every event of one snapshot, as NDJSON or CSV, to
  stdout or to `--out`.

A command refuses an option it does not take, and shows its usage, instead of
ignoring it.

## Setting up a team

```bash
openwork members add kim@example.com sam@example.com --team Design
openwork members add reviewer@example.com --team Reviewers --create-team
openwork members add --file people.csv
openwork connectors add slack --everyone
openwork connectors add erp --url https://erp.example.com/mcp --auth apikey --teams Finance
openwork connectors tools jira --everyone
openwork connectors tools jira --everyone --allow jira_search
openwork connectors written-rules
openwork connectors written-rules --set "Ask before changing a shared record."
openwork connectors written-rules --file ./tool-rules.txt
openwork connectors written-rules --clear
openwork models allow opus --everyone
openwork limits set 50 --per week --everyone
openwork limits usage sam@example.com
openwork computers list
openwork computers create --everyone
openwork computers create --members sam@example.com --size large
openwork computers sizes
openwork computers stop sam@example.com
openwork computers create --name build-box
openwork computers grant build-box sam@example.com
openwork computers grant build-box --agent "Accounting Bot"
openwork computers grant build-box --team Data
openwork computers create --name data-box --team Data
openwork computers grants build-box
openwork computers revoke build-box sam@example.com
openwork opencode-config publish secops ./opencode.json
openwork opencode-config assign secops --teams "SecOps Pilot"
openwork secrets set billing-api --api api.example.com
openwork agents secrets add "Accounting Bot" billing-api
openwork secrets activity billing-api
openwork secrets mine
openwork secrets request billing-api GET https://api.example.com/v1/invoices
openwork secrets run prod-db -- psql -h db.example.com -c "select 1"
openwork secrets my-rule billing-api --rule always
openwork opencode-config status secops
openwork artifacts list
openwork artifacts deploy ./tracker.tsx --name "Request tracker"
openwork artifacts grant "Request tracker" --teams Support
openwork artifacts call "Request tracker" --input ./input.json
openwork policies publish ./opencode.json --team "SecOps Pilot" --lock
openwork policies status --team "SecOps Pilot"
openwork listeners create stripe-dispute --on webhook:stripe/charge.dispute.created --run agent:"Dispute Desk"
openwork listeners secret stripe-dispute --file ./stripe-signing-secret.txt
openwork listeners test stripe-dispute
openwork listeners sources Linear
openwork listeners create new-bug --on mcp:Linear/issue.created --args '{"team":"WEB"}' --run agent:"Triage"
```

Commands that give something to people say who it is for: `--everyone`,
`--teams <ids-or-names>` or `--members <emails>`. With none of them the command
stops, so a change never reaches more people than you asked for.

- **`opencode-config`** publishes an OpenCode config file for the organization and assigns it to everyone, teams or people. For the people it reaches it replaces the command, file edit, outside folder, web search and local skill rules of Agent permissions; the other Agent permissions still apply. `opencode-config status` shows, for each person, whether their desktop app has applied it. `assign --lock` makes each desktop app check its copy every 30 seconds, put the managed version back when it was edited, and report it; it notices an edit, it does not prevent one, and it is turned on separately. `policies publish <file> --team <team>` publishes and assigns to one team in one step. A file can add plugins and MCP servers, which run code on those people's computers. Preview: off until it is turned on for the organization.
- **`artifacts`** lists the artifacts you can open, shares one by sharing its Plugin (`grant`, `revoke`), and runs a Workflow from its Plugin as you (`call`). `artifacts deploy` publishes a React source file as an artifact, or replaces the one with that name; it is a preview and off until it is turned on for the organization. An artifact is a view in a sandboxed frame: no listening server, no timers, no fetch, and no SQLite (`--storage` answers `not_supported`). A deployed artifact has no tools and no saved data; build it in chat for those.
- **`listeners`** run one of your own agents or Cloud Automations once for each event a service posts to the listener's address, or one of your connected apps reports. `create` takes `--on webhook:<stripe|github|custom>/<event>`, `--run agent:<id-or-name>` or `--run automation:<id>`, and an optional `--filter`. For a connected app use `--on mcp:<connected-app>/<event>`: `listeners sources` lists your connected apps, `listeners sources <connected-app>` lists the events it offers with their arguments, and `--args <json>` sets those arguments. OpenWork watches the app itself, so there is no address or secret. `list` says when a connected app needs attention. A Stripe listener accepts nothing until `listeners secret <name> --file <file>` stores the signing secret Stripe shows; the secret is never taken from the command line. `test` sends one event and `events` shows what arrived and whether it started a run. Needs the `eventListeners` feature.
- **`members add`** invites many people at once: addresses on the command line,
  or `--file` with a CSV that has an `email` column (or one address per line).
  Members and people already invited are skipped, so running it again only
  reaches the people it missed. Nobody is invited when one address is not an
  email. Add `--create-team` with `--team` to create the named team if it does
  not already exist.
- **Connectors.** A name from `connectors presets` needs nothing else; any other
  server needs `--url` and `--auth`. A sign-in connector is added so each person
  signs in with their own account, unless you pass `--credentials shared`. A key
  is never passed on a command line: enter it in OpenWork. `connectors access`
  replaces who can use a connector.
- **`connectors tools`** with `--everyone` shows rules for the whole
  organization. Add `--allow`, `--block`, `--ask` or `--reset` to change them.
  On a sandbox's sample connectors, the tool list comes from the sample
  catalog until you connect your own account. JSON output includes `source`
  to distinguish `catalog` from `live`.
- **`connectors written-rules`** shows the organization's written rules.
  Use `--set` to replace them with text, `--file` to replace them with the
  contents of a file, or `--clear` to empty them. Tool rules and written rules
  are available to organization admins on OpenWork Cloud.
- **`connectors read-only`** turns off every tool the server does not mark as
  read-only, and `connectors read-write` allows them all again. When the server
  marks nothing, the command changes nothing. A tool the service adds later is
  allowed until you run it again.
- **`models check [model]`** reads your own gateway inventory in one request.
  Filter by name, upstream ID or gateway alias, for example
  `openwork models check sonnet --provider Anthropic`. It reports deprecated
  models hidden by the desktop, pending sign-ins and incomplete inventories.
  A listed model is not proof that an upstream request will succeed. This
  command does not call the inference service.
- **`models allow`** takes a model's id or enough of its name to be the only
  match. It adds access and never takes any away; `models list` shows each grant
  and `models revoke` takes one back. The provider and its key are set up in
  OpenWork first. If no model matches, the error shows available model IDs by
  provider and puts the full list in `details.available` in JSON. Deprecated
  models produce a warning (`warnings` in JSON), including on `--dry-run`.
  Pass `--strict` to reject them before creating any groups or grants.
- **`limits set`** caps what each person may spend on models in a day, week or
  month. It is each person's own allowance, not a shared pot. `limits usage`
  shows what you, or a member you name, have spent. Limits need the
  organization's model gateway.
- **`sandbox-link`** shows where the organization runs its sandboxes. Use it to save, test, or remove the organization's own link. Run `openwork help sandbox-link` for options.
- **`computers list`** shows members' desktops and the cloud computers OpenWork
  runs for them. `computers disconnect` signs a desktop out; `computers remove`
  takes a disconnected one off the list.
- **`computers create`** sets up a cloud computer for the people you name who
  have none, so it is ready before they first use it. Each person keeps exactly
  one, so running it again only reaches the people it missed. People without
  OpenWork Web are skipped; the command never turns it on. So are people who
  were invited and have not joined yet: run it again once they have. It needs
  admin computer setup turned on for the organization and the **Set up cloud
  computers** permission. Every computer is the deployment's default size
  unless you pass `--size small`, `--size medium` or `--size large`, which
  needs computer sizes turned on for the organization. A computer that already
  exists keeps the size it has; the command says so and does not change it.
- **`computers sizes`** lists the three sizes and which ones this deployment
  has set up. A size that is not set up is refused by `computers create` and
  nothing is created. It needs computer sizes turned on and the **View team
  computers** permission.
- **`computers stop`** stops a running cloud computer, named by its id, its
  name or its owner's email. Its files are saved first and it starts again by
  itself the next time it is needed. A computer in the middle of work is not
  stopped. The command asks first unless you pass `--force`. It needs admin
  computer stop turned on for the organization and the **Disconnect team
  computers** permission.
- **`computers create --name`** records a shared computer that belongs to the
  organization instead of to a person. The name is lowercase letters, digits
  and hyphens and is unique in the organization; asking for a name that exists
  changes nothing. It does not take `--everyone`, `--teams` or `--members`.
  No machine is started, and nobody can open a shared computer yet: the
  command stores the computer so that it can be granted. Add `--team <id-or-name>`
  to grant it to a team in the same command.
- **`computers grant`** grants one shared computer to one member, named by
  email, to one agent with `--agent`, or to one team with `--team`. A team
  grant covers whoever is in the team now, for as long as they are in it. **`computers revoke`** ends that
  grant and asks first unless you pass `--force`. **`computers grants`** lists
  the shared computers, or with a name who that computer is granted to. A
  member's own computer can never be granted. Revoking a team's grant leaves a
  member's own grant in place.
  These need shared computer grants turned on for the organization; creating,
  granting and revoking need the **Set up cloud computers** permission, and
  listing needs **View team computers**.

## Use this computer from an existing chat

On the computer where the project lives, extract the **chat target** archive, sign in to your Den and name the desktop that can use it. An interactive SSH session works on a machine without a display.

```sh
node bin/openwork.mjs auth login --base-url https://den.example.org
node bin/openwork.mjs computers target ./website --name "Build box" --from "MacBook"
```

Check the source name, ID and folder before confirming. Use a computer ID instead of a name when two desktops have the same name. The project mounts at `/workspace` in a Linux microVM, read-only by default. Add `--write` to let that desktop edit the project. The sandbox has no network access. This grants no native terminal access.

On MacBook, click the computer in the chat header → **Run this chat on** → **Build box**. Ask the chat to run a check and review its approval. Choose **This computer** to go back. The chat history stays in place; files do not sync between machines. Press Ctrl+C on Build box to stop.

The preview needs `computers`, `computerTerminals`, `runCode` and a sandbox allowed by organization policy. Native terminals may stay disabled. Hosts need Apple silicon, Linux with KVM (x64 or arm64), or Windows x64 with Windows Hypervisor Platform and `windowsLocalSandbox` enabled. The first run needs the pinned Linux image in the local cache or access to its registry.

Build the target archive on its intended OS and CPU with the repo's Node, pnpm and Bun versions, after `pnpm install --frozen-lockfile`:

```sh
pnpm --dir apps/server build
node packages/cli/scripts/pack-target.mjs
```

## Enroll a computer over SSH

On the receiving computer, run `openwork computers enroll --name studio` in an
interactive terminal. Open the link on a trusted computer, compare the code,
choose the sources and confirm the account in the terminal. No source is
selected by default. Desktop chats have the local user's shell permissions
unless you choose `--sandbox`. Cloud chats always use a sandbox.

```sh
openwork computers enroll --name studio --allow Laptop --allow cloud
openwork computers status
```

On macOS and Linux, use a regular account with sudo access to install a
boot service. On Windows, use an administrator terminal to install the startup task. Use `--temporary` for a single
foreground session without installing a service. Use `--allow all` alone
for all your current and future desktops in this organization and Cloud chats.
See [Computers](../docs/cloud/cli/computers.mdx#enroll) to change or revoke access.

## Pair a computer without signing in on it

On a trusted computer, sign in and run `openwork computers pair`. Name the other
computer and choose which desktop can send chat commands, or choose **Interactive
terminal only**. To specify both names up front:

```sh
openwork computers pair --name "Windows PC" --from "MacBook"
```

`--name` without `--from` shares only the interactive terminal. `--from` accepts
an exact desktop name or ID. If names repeat, the CLI prefers a single online
match. If several still match, choose the ID from the list.

On the PC, use the [standard CLI installer](../docs/cloud/cli.mdx#install) and run
`openwork computers enroll --pairing-code` (for self-hosted Den, add `--base-url https://den.example.org`).
Enter the one-use code at the hidden prompt within five minutes. Check the owner and any
chat source before confirming. Only use a code you requested, and keep it out of chat. On current servers,
`pair` waits for the new computer ID and checks the requested chat grant. Ctrl+C
on the source stops the check. To give an owned desktop a distinctive name,
run `openwork computers rename "Windows PC" --name "Workshop"` and confirm.
This changes its name in OpenWork only.

Only the pairing owner can attach using `openwork computers terminal <id>` and the
separate terminal access code printed on the PC. The PC receives an in-memory host
credential, not your OpenWork sign-in. It cannot use that credential to access your
account or other computers. **The shell still has the local Windows user's permissions.**
Use a separate standard Windows account without personal files or saved sign-ins.

Sharing renews automatically while the command is connected. Press Ctrl+C on the PC
or disconnect it from Devices to stop. Pair again after exiting or restarting the PC.
The same organization features and policies as `join` apply.

## Sharing a terminal on your computer

Computer terminals require the `computers` and `computerTerminals` features
and organization policies that allow native terminals (`nativeTerminals`) and
running code from other computers (`runCode`). Use a member sign-in
to the same organization on both devices and a real, interactive terminal.
Organization API keys and `--json` output aren't supported.

On the target, use the [standard CLI installer](../docs/cloud/cli.mdx#install),
then sign in and start sharing:

```bash
openwork auth login --profile self-hosted --base-url https://openwork.example.com
openwork computers join --profile self-hosted --name "Build box"
```

Confirm on that computer. The foreground command displays the computer ID and
private access code. A connected shell runs with the permissions of the OS
account that started sharing. On the viewing device, sign in to the same Den
and organization as the same member, then use the target's ID:

```bash
openwork computers terminal COMPUTER_ID --profile self-hosted
```

Enter the code at the private prompt. `Ctrl+]` detaches and leaves the shell
running; run the same viewer command to reattach while the target is still
sharing. `Ctrl+C` on the target ends the shell and revokes the code.

### Run native commands from an existing chat

To use a Mac Studio's installed programs from a MacBook, sign in to Desktop
on the MacBook and run this on the Studio in the desired starting directory:

```sh
openwork computers join --profile self-hosted --name "Studio Mac" --from "MacBook"
```

Confirm terminal sharing, then check the source desktop's name and ID before
allowing chat commands. Use its exact ID with `--from` if two computers have
the same name. In the MacBook chat, ask "Check the build on Studio Mac once"
to leave MacBook selected. To move the chat, choose **Studio Mac · Native shell**
under **Run this chat on** or confirm a switch in chat. `Ctrl+C` on the Studio ends sharing.

Each command runs outside the sandbox as the host user, with access to their
files, programs and network. Commands start in fresh shells by default. To change
which commands prompt you, open **Command approvals in this chat** in the computer menu.
Use `computers target` instead to share just a folder inside a Linux sandbox.

See the [Computer terminals guide](../../docs/features/computer-terminals/README.md)
for Den setup, access rules and recovery.

### Build the native runner archive

The standard installer includes native terminal support for Linux, macOS and
Windows on x64 and arm64. To make a smaller archive for a single platform,
build it on a matching machine.

On a machine with the target operating system and CPU architecture, use
Node.js 24.24.0 or newer in the 24.x series, pnpm, and `tar`. From the repository
root:

```bash
pnpm install
node packages/cli/scripts/pack-runner.mjs openwork-runner.tar.gz
```

Extract the archive into its own directory and use `node bin/openwork.mjs`
from that directory in place of `openwork` in the commands above. To install
the `openwork` command instead, set `OPENWORK_CLI_TARBALL_URL` to the URL of the
matching archive when running the CLI installer.

## Workbot access and model defaults

Set up your organization's Gateway providers and credentials in OpenWork first.
These examples assume `Engineering` and `Support` already exist, `sam@example.com`
is a member, and `primary-model` and `fallback-model` are catalog IDs. Substitute
IDs from your own catalog.

```bash
openwork models allow primary-model --teams Engineering
openwork models allow fallback-model --everyone
openwork limits set 50 --per month --everyone
openwork limits set 200 --per month --teams Engineering

openwork workbot list
openwork workbot disable --everyone
openwork workbot enable --teams Engineering,Support
openwork connectors access Slack --teams Engineering,Support
```

`workbot enable` and `workbot disable` require either `--everyone` or `--teams`
with comma-separated team IDs or names. Add `--dry-run` to see the change
without applying it. `--everyone` sets the organization baseline and leaves
team overrides in place. Members whose team overrides disagree follow that
baseline. These commands use the existing Workbot settings, which also govern
Your agent, not Slack, desktop or Automations.
`connectors access` replaces the connector's audience. For Slack replies, an
admin must also turn on **OpenWork in Slack** for the connector, and each member
must link their own Slack account.

### Preview, save and inspect defaults

`models default`, `models explain` and `models validate` require the
`experienceModelPreferences` feature, off by default on Cloud and self-hosted.
Turn it on for a test organization before migrating. The commands require model
administration access and permission to see the relevant member and spending
details. Previewing and saving a default may require a recent sign-in. Defaults
do not enable an experience or grant access to models, connectors or agents.

```bash
openwork models default primary-model fallback-model --for workbot --everyone --dry-run
openwork models default primary-model fallback-model --for workbot --everyone
openwork models default fallback-model --for desktop --everyone
openwork models default fallback-model --for slack --everyone
openwork models default fallback-model --for agent-chat --teams Engineering --strict
openwork models default fallback-model --for routine --everyone
openwork models explain sam@example.com --for workbot
openwork models validate --json
```

- `models default` takes 1 to 10 unique model IDs in preference order, `--for`
  one experience, and exactly one of `--everyone` or `--teams` with
  comma-separated team IDs or names. Use an exact upstream catalog ID or
  `provider-instance-id/model-id` if the ID is ambiguous. Do not use a member's
  Gateway alias. A single model has no fallback; `--strict` requires exactly
  one model.
- `--dry-run` compares the current and proposed decisions for affected members
  without saving. In JSON, `previous` is the current decision and `decisions`
  contains the proposed result. Inherited settings may be unverified.
  Saving checks the result again. If an eligible member would be blocked or the
  result cannot be verified, fix the cause and preview again. `--allow-blocked`
  acknowledges that result and permits saving, but does not let a run bypass
  access or spending checks. The report distinguishes off and setup states
  from model policy failures.
- `models explain <email-or-id>` shows the policy source, selection, skipped
  models and reasons for one member. `models validate` checks the whole
  organization after changes to grants, teams, credentials or limits. Use
  `--for` to check one experience, omit it to check all five, and use `--json`
  for scripts.

### Precedence, fallback and migration

Existing access checks come first. An explicit chat selection or pinned run
model wins. Otherwise a team list replaces the organization list for that
experience. Conflicting team lists use the organization list. If teams conflict
and there is no organization list, selection stops until an admin resolves the
conflict. When no rule applies, the experience uses its existing settings. Desktop defaults
only start new chats; users can still choose another model they can use.

The runtime tries only the selected list, in order, using the actual member's
model grants, supported capabilities and credentials. Slack uses the linked
speaker, even for a shared agent mention. Routines keep their existing run-as
member even if they deliver to Slack. The runtime can skip a confirmed mismatch
but stops if it cannot verify access or runs out of listed models. It never
appends another list or retries a partially executed turn on another provider.
A hard spending limit on the chosen model stops dispatch, with no fallback to a
cheaper model, another provider or another payer. Gateway allowances are per
member: within the same scope and timeframe the largest allowance wins ($200,
not $250, above). A provider-specific scope can replace the default scope.
If the Gateway cannot confirm spending, including for externally managed
budgets, the preference is unverified and cannot start a turn.
Resumes keep the original member and model and must pass current checks.

There is nothing to copy or clear in the legacy settings. Migrate one experience
at a time by previewing, saving and validating its list. To remove a list, use
`--inherit` instead of model IDs. Removing a team list restores normal
organization or legacy selection for that team. Removing the organization list
leaves team lists in place. Turning the feature off restores legacy defaults
for new, unpinned selections without deleting saved lists.

```bash
openwork models default --inherit --for agent-chat --teams Engineering --dry-run
openwork models default --inherit --for agent-chat --teams Engineering
```

Removing a default does not revoke access. To revoke one grant, use its grant
ID, not its model ID. Other grants still apply. Check the effect afterward:

```bash
openwork models list
printf 'Grant ID to revoke: '
IFS= read -r grant_id
openwork models revoke "$grant_id"
openwork models validate --for workbot
```

## Agents

```bash
openwork agents create "Accounting Bot" --brief "Close the books each month." --connectors erp --budget 80
openwork agents computer "Accounting Bot" on
openwork agents connectors add "Accounting Bot" "Acme Tracker"
openwork agents schedule "Accounting Bot" "Month-end close" --instructions "Reconcile and report." --at 16:00 --on fri
openwork agents run "Accounting Bot"
openwork agents list --all
openwork agents pause "Accounting Bot"
openwork agents limit 5
```

Agents need to be on for the organization.

- **`agents create`** makes an agent you own. It gets a connector only when you
  can use that connector yourself and it is connected, and the command says how
  many of the ones you named it was given.
- **`agents computer`** gives an agent a computer of its own to run commands
  and read files on, or takes it away with `off`. It is the agent's own
  computer, never a member's, and it needs computers for agents turned on for
  the organization. The change applies from the agent's next run; on an agent
  shared with you it waits for its owner's approval.
- **`agents connectors add`** lets an agent use one more connector, and
  **`remove`** stops it, without touching the agent's other tool settings.
  Name the connector by its name or its id. The agent's owner must be able to
  use the connector and have it connected, and a connector your organization
  blocks for agents is refused. The change applies from the agent's next run;
  on an agent shared with you it waits for its owner's approval. Both need
  connector changes for agents turned on for the organization.
  **`agents connectors list`** shows each connector and whether the agent can
  use it.
- **`agents schedule`** adds a routine that runs in OpenWork Cloud: every day at
  `--at`, or on the days in `--on` (`fri`, `mon,wed,fri`, `weekdays`). The time
  is in `--timezone`, or this computer's zone. On an agent shared with you, the
  routine waits for its owner's approval. With event-only routines enabled, an
  owner can use `--event-only` instead of the time and days. Use `openwork agents
  routines <id-or-name>` to get its ID, then target it with `--run automation:<id>`
  in `openwork listeners create`.
- **`agents budget`** caps what an agent may spend each month, in dollars. On
  your own agent it is your limit; on someone else's it is the admin's, and the
  lower one applies. An agent at its budget starts no new runs until next month.
- **`agents limit`** shows how many agents each member may have, and
  `agents limit 5` or `agents limit none` sets it. It counts active agents:
  someone at the limit archives one before making another, and the agents
  people already have are kept when the limit is lowered.
- **`agents list --all`**, **`limit`**, **`pause`** and **`resume`** are for admins.

### An agent in a Slack channel

```bash
openwork agents slack add "Accounting Bot" --channel "#accounting-help" --as "Accounting Help"
openwork agents slack list "Accounting Bot"
openwork agents slack remove "Accounting Bot" --channel "#accounting-help"
```

Agents in Slack channels need to be on for the organization, and the
organization needs Slack connected.

- **`agents slack add`** sends mentions of the bot in one channel to this
  agent. Use `--channel` with a `#channel-name` or the id at the bottom of
  the channel's details in Slack. Looking up a name needs Slack's channel
  list permissions (`channels:read` for public channels, `groups:read` for
  private channels). Use the id if those permissions are missing. Invite the
  bot to the channel in Slack first: `/invite @openwork`. A channel has one
  agent; an agent can be in several channels.
- Someone who mentions the bot in that channel is let through only when they
  can already use the agent: its owner, a person it is shared with, or a
  member of a team or organization it is shared with. Everyone else gets one
  private line saying they have no access, and nothing runs.
- Each mention that is let through starts one run. The agent answers in the
  thread with the tools it has been given. The reply uses the agent's name
  unless you set a custom name with `--as` when adding the channel. If the
  agent is paused or has used up its monthly budget, the person who mentioned
  it gets one private line and nothing runs.
- **`agents slack remove`** takes the channel id or the name saved when the
  channel was added by name. It asks before it stops sending the channel's
  mentions to the agent; pass `--force` to skip the question.
- You need to be the agent's owner or a manager, hold the Manage connections
  permission and have signed in recently to add or remove a channel.

## Agent record permissions

Use `openwork permission` to control whether an agent can skip approval when
it changes its own name or brief, edits an existing routine, or adds a note
to its memory. These permissions do not give the agent access to tools or
control what it can read. Agent history is not supported.

Use `agent:"Morning Brief"` for its name or `agent:"Morning Brief"/brief` for
its brief. The other suffixes are `/routines` and `/memory`. Use
`agent:<name-or-id>` to name who gets the row. It must be the same agent. The
CLI refuses an email or `team:<name>` because rows for people and teams have
no effect.

```bash
openwork permission grant agent:"Morning Brief"/routines agent:"Morning Brief" --write
openwork permission grant agent:"Morning Brief"/routines agent:"Morning Brief" --write --ask-first
openwork permission grant agent:"Morning Brief"/routines agent:"Morning Brief" --write --once
openwork permission grant agent:"Morning Brief"/routines agent:"Morning Brief" --write --until 2027-01-31
openwork permission revoke agent:"Morning Brief"/routines agent:"Morning Brief" --write
openwork permission list --on agent:"Morning Brief"/routines
openwork permission list --for agent:"Morning Brief" --json
openwork permission reset "Morning Brief" --dry-run
openwork permission reset "Morning Brief"
```

- **`permission grant --write`** lets the agent skip approval for the specified
  change. Add `--ask-first` to require approval for that change even when a
  broader tool rule says Allow. Use `--once` to skip asking one time. It is
  spent as soon as the agent skips approval, even if the change later fails
  for another reason. Do not combine `--once` with `--ask-first` or `--until`. Use
  `--until` with a future date (end of day UTC) or an ISO date and time with a
  time zone. The end time must be before 2038 in UTC.
- **`permission revoke`** removes the matching approval setting. `--write` is
  optional. Existing tool rules still apply, including a standing Allow. To
  require approval instead, use `permission grant --write --ask-first`.
- **`permission list`** shows active rows. Use `--on` with a record, or leave
  off the suffix for all of that agent's records. Use `--for` to see rows for
  the agent. Use `--json` for JSON instead of a table.
- **`permission reset`** replaces active rows with the starter rows. It asks
  for confirmation unless you pass `--force`. New agents start with four write
  settings: they can rename themselves and add memory notes without asking,
  but must ask before changing their brief or editing an existing routine.
  Older agents start with no rows. Their owner can run `reset` or grant
  individual rows.

Use `--dry-run` to preview a change without making it. A Block or Ask tool
rule, or a connector that is off, still wins. Creating a routine asks by
default, and no row changes that. These rows are not tool rules
(`agents connectors tools`) or Agent permissions (`opencode-config`). The
commands need the `personalAgents` feature. Only the agent's owner can change
the rows, and changes need a recent sign-in.

## Automations

Use `openwork automations` for Cloud Automations that are not attached to an
agent. Use `openwork agents schedule` to add a routine to an agent.

```bash
openwork automations list
openwork automations list --all
openwork automations get "Daily report"
openwork automations create "Daily report" --instructions "Summarize open requests." --at 09:00 --on weekdays
openwork automations create "Status check" --instructions "Check for new requests." --every 4
openwork automations create "One-time report" --instructions "Summarize the week's requests." --once 2027-01-08T16:00:00Z
openwork automations run "Daily report"
openwork automations pause "Daily report"
openwork automations resume "Daily report"
openwork automations delete "Daily report"
```

- **`automations list`** shows Cloud Automations. It leaves out desktop
  automations and agent routines. It also leaves out archived automations
  unless you pass `--all`.
- **`automations get`** shows one Cloud Automation, including its schedule
  and its latest run if it has one.
- **`automations create`** schedules an automation at a set time with `--at`,
  every few hours with `--every`, or once with `--once`. Use `--on` with `--at`
  to pick days of the week, such as `mon,wed,fri` or `weekdays`. It uses the
  organization's default model unless you pass `--model` and `--provider`
  together.
- **`automations run`** starts a run and does not wait for it to finish.
- **`automations pause`** stops the schedule. **`automations resume`** starts
  the schedule again.
- **`automations delete`** asks first unless you pass `--force`. It archives
  the automation and keeps its run history.

Every change takes `--dry-run` to show what it would send without sending it.

## Notifications

```bash
openwork notify me "The export is ready" --urgent
openwork notify member sam@example.com,kim@example.com "The report is ready"
openwork notify everyone "Scheduled maintenance starts at 6 pm" --dry-run
openwork notify list
```

Notifications must be on for the organization. See the [CLI notifications guide](../docs/cloud/cli/notify.mdx) for all options.

- **`notify me`** sends a notification to you. **`notify list`** shows your own notifications and where they were sent.
- **`notify member`** takes up to 100 current members by email address or member ID, separated by commas. If any entry doesn't match a member, nothing is sent.
- **`notify everyone`** includes every current member of the organization, including you. It asks before sending; with no one at the terminal it stops unless you pass `--force`. One send reaches at most 500 people. Use `--dry-run` to preview a send without sending it.
- Sending to members or everyone requires **Notify members**. Owners and super admins have it by default, and it can be given to a role in permission settings. Other people see a `From <sender name>` line.
- You can send to members or everyone 5 times a minute and 50 times a day. Each recipient's own limits and once-a-day duplicate check still apply. The command reports how many received it and how many were skipped.

## Named model profiles

With Gateway model profiles enabled, save this as `profile.json`. Replace
`OpenAI` with the name of your configured provider.

```json
{
  "name": "Astra Fast",
  "provider": "OpenAI",
  "model": "gpt-6.3-astra",
  "options": { "service_tier": "priority", "reasoning": { "effort": "high" } }
}
```

```bash
openwork models profiles create --file profile.json --dry-run
openwork models profiles create --file profile.json
openwork models profiles list --provider "OpenAI"
openwork models allow --model-profile "Astra Fast" --members member@example.com
```

Creation grants nobody access. After the grant, the member can run
`openwork models check "Astra Fast"` to see their alias. Choose
`--credential-set` if several are active.
`--model-profile` takes an exact name or ID; `--profile` still selects your CLI sign-in.
`models allow <model>` only grants the ordinary model. Use the assigned alias
from the picker or `models check --json` to select a profile.

`models profiles update --file profile.json` replaces the options for this
provider and name. Repeating an identical write is a no-op. Use a new name for
a different base model or access program. To remove a profile, revoke its grants
with `models revoke <grant-id>` and run `models profiles delete <id-or-name>`.

`config pull --areas ai-gateway.providers --out gateway.json` exports
`modelProfiles` and separate `access[].modelProfile` references. Review changes
with `config diff gateway.json`. To keep an existing destination key on an
update, set `keep: true` on its credential placeholder. A new destination
needs its own credential. See the [profile guide](../../docs/features/gateway-model-profiles/README.md).

## Configuration as a file

An organization's configuration (teams, roles, connectors, AI providers,
policies and more) can be kept as one JSON file, reviewed in git, and deployed.

```bash
openwork config pull --out org-config.json    # download it
openwork config diff org-config.json          # what importing it would change
openwork config push org-config.json          # upload it for review
openwork config deploy org-config.json        # upload, confirm, apply and wait
```

- `diff` and `deploy` print one JSON line on stdout. Exit 0 means unchanged, 2 means changes planned or applied, and 1 means blocked or failed.
- **Nothing is written by an upload.** Every import is a change request with a
  plan: what would be created, updated, renamed or deleted. `config diff` shows
  the plan without storing anything.
- **`config deploy`** shows the uploaded request's plan, asks you to confirm,
  applies it and waits for the result. It exits with 1 when an item fails, and
  says where it stopped. When the organization already matches the file it does
  nothing. Declining withdraws the request.
- **Decisions.** When items need an answer (a secret to enter, an item to match),
  `deploy` stops and leaves the request open. Answer them in the dashboard under
  Settings › Config, then run `openwork config deploy --request <id>`. Answers
  from an earlier import of the same source are reused by an upload, but not by
  `config diff`, so a diff can show more open questions than a deploy.
- **Modes.** `--mode merge` (the default) creates and updates. `--mode mirror`
  can also delete what the file leaves out; each delete is chosen in the
  dashboard.
- **Secrets** are never in the file. Each is a placeholder.
- **Second approver.** If the organization requires one, `deploy` records your
  approval and stops; the request stays open for the other person.
- `config requests`, `config status <id>` and `config cancel <id>` list, show and
  withdraw change requests. `config areas` lists what you may export or import.

In CI, set `OPENWORK_API_KEY` to a **config token** (an API key of type Config,
from Settings › API keys). It needs `config:export` to pull, `config:submit` to
diff and push, and both `config:submit` and `config:apply` to deploy a file. A
config token only works with `openwork config`; a standard API key only works
with the other commands. Never give the token to a job a pull request can change.

The file format, areas and rules are described in
[Export and import organization configuration](../docs/self-host/export-import-configuration.mdx).

## OpenWork modules

**ALPHA · Experimental.** Extensions are off by default on Cloud and self-hosted deployments. A connected preview requires the hosted profile's effective `openworkModules` grant. See [setup and offline review](../docs/extensions/overview.mdx).

### Install a reviewed release for a pilot

An organization owner or administrator with Manage Agent Permissions can assign a release. Use a direct member session and the immutable organization ID. Inspect the entire release, including any backend descriptor and generated client code. The client runs with full page privileges. Set `DIGEST` to the exact reviewed release digest. Do not use an unreviewed digest printed by a mutable source.

```sh
openwork extensions review ./notes --out notes-release.json
openwork members list --org "$ORG"
openwork extensions install notes-release.json --org "$ORG" --approve "$DIGEST" --members "$PILOT" --dry-run
openwork extensions install notes-release.json --org "$ORG" --approve "$DIGEST" --members "$PILOT"
openwork extensions list --org "$ORG"
openwork extensions audience field-notes --org "$ORG"
```

Replace `field-notes` with the reviewed extension ID. For `PILOT`, use comma-separated membership IDs, email addresses or exact, unambiguous names. Prefix matches only suggest candidates. These commands never invite people. A first installation requires one of `--members`, `--none` or `--everyone`. Everyone includes future members. Assignment does not grant permissions or enable feature flags.

```sh
openwork extensions audience field-notes --org "$ORG" --add "$MEMBER" --dry-run
openwork extensions audience field-notes --org "$ORG" --add "$MEMBER"
openwork extensions audience field-notes --org "$ORG" --remove "$MEMBER"
openwork extensions why field-notes --org "$ORG" --json
```

Use `--members` to replace a selection and `--none` to withdraw access without removing the release. Use `--add` or `--remove` for a named audience. If everyone is assigned, replace the audience before making individual changes. The CLI checks both the audience and release revisions. If another admin changes either during an edit, review the new audience before trying again.

Members can run `extensions why` to check their own access. Open clients load a newly assigned release within a minute; older versions need a restart or refresh. To update or roll back, review the chosen release and repeat `extensions install` with its approved digest, omitting the audience flags. Assignments stay in place. Installing the same digest leaves the release revision intact. To uninstall, run `openwork extensions remove field-notes --org "$ORG" --approve "$INSTALLED_DIGEST"`. You can preview these changes with `--dry-run` and get structured output with `--json`.

### Author a model behavior

Before approving an update, run `openwork extensions impact release.json --org "$ORG"`. It compares the retained audience, capabilities, bindings, declared record formats and affected guest links with the installed release. A previous artifact can restore code. It cannot undo saved edits or reactivate guest links.

Use `openwork extensions client ./provider --shared --out ./client/provider.d.ts` to generate types for functions published by a second extension. The [browser walkthrough](../docs/extensions/live-services.mdx) connects a live view and a read-only Cloud chat computer. It requires a reviewed private operator binding.

Create a small shared notebook with `openwork extensions init my-notes`. Choose a new or empty directory. Add `--dry-run` to list the files first. In the new folder run `npm test`, then `openwork extensions build . --out release.json` and `openwork extensions review release.json`. These steps run offline with Node.js 24.24 or newer in the 24.x series. The installed CLI includes a portable compiler. It accepts the same client and guest imports as the source checkout and does not run the project's setup scripts.

The [workspace guide](../docs/extensions/workspaces.mdx) explains the optional browser example and the difference between preview data and installed records. Review the digest and permissions before installing the release.

Use `openwork extensions rehearse release.json` to simulate workspace access. In a source checkout add `--mode den` for a [disposable server rehearsal](../docs/extensions/workspaces.mdx#rehearse-access-before-installation) against the same digest. Use synthetic records with `--file rehearsal.json`. Neither mode calls a model or signs in to an existing organization.

The alpha CLI can [build typed model behaviors](../docs/extensions/model-behaviors.mdx) outside the OpenWork repository. Generate type declarations in your extension directory with `openwork extensions sdk --out openwork.d.ts`. Build and inspect a portable release before choosing an audience.

```sh
openwork extensions build . --out release.json
openwork extensions review release.json --json
```

For [Persistent reasoning](../docs/extensions/persistent.mdx) with the organization's own OpenAI key, use `openwork extensions review release.json --org "$ORG" --provider openai --out approved.json`. Review the 24-hour cost warning and the exact account connection. Install the approved file using its new digest. An administrator can specify a grant ID in place of `openai` if multiple grants match. No key belongs in the release. This flow requires matching alpha builds and current access.

### Develop locally

From a workspace checkout, run `node packages/cli/bin/openwork.mjs dev ./my-app --account current --once` for an offline review of a typed deployment. Omit `--once` to approve the digest and start the local app. Extension inference and the native chat picker use the current CLI member's granted Gateway models. Real requests can incur charges. Use `--grant-tools notes.search,notes.get` to give native chat read-only access through specifically approved `@tool` exports. The default grants none. Read the [account preview guide](../../docs/features/openwork-modules/DEV.md) for storage, model selection, permissions, optional dictation and reload behavior.

Add `--json` to read `installation.reason`, `installation.modules` and `installation.message` alongside the preview digest. The reason `preview_client_server` identifies modules with a client and local server in the same `openwork.json`. To install one, remove the server entry and adapt the client. Use [shared workspaces](../docs/extensions/workspaces.mdx) for records or declare a service in [backend.json](../docs/extensions/services.mdx) and arrange an operator binding. Review permissions and decide which data to share. No records move automatically.

The reason `review_required` means the preview found no such pair. Run `openwork extensions review <directory>` on each extension source to check its release. A preview digest only approves local use. Both `extensions build` and `extensions review` reject a paired source with `invalid_extension` and the same reason in `details.reason` in JSON output.

For the separate declarative format, start with an `openwork.json` module directory. `dev` watches for changes. `--once` validates a single revision. A client-only preview asks for review in the local OpenWork window. A sync writes to the selected organization. Choose one of `--preview` and `--sync`.

```sh
openwork dev ./my-module --once --json
openwork dev ./my-module --preview
openwork dev ./my-module --sync --org my-test-org
openwork publish ./my-module --dry-run
openwork publish ./my-module --org my-test-org
openwork modules list
openwork modules show my-module
openwork modules source my-module --json
openwork modules run my-module my-action "Text for the action"
openwork modules remove my-module
```

Publishing, reading full source and removing a module require an owner or administrator with Manage Agent Permissions. Hosted actions run with the calling member's own access. See the [module guide](../../docs/features/openwork-modules/README.md) for the preview environment, permissions and hosting options.

### Inspect a window and propose a UI change

Use the local app's loopback `OPENWORK_SERVER_URL` and `OPENWORK_SERVER_TOKEN` with Modules enabled. With one window, run `openwork inspect ui --json`. For multiple windows, run `openwork inspect surfaces --json` and copy one row's `surfaceId` and `epoch` into `SURFACE` and `EPOCH`. Keep the pair together, even when two windows share a workspace.

```sh
openwork inspect ui --surface "$SURFACE" --epoch "$EPOCH" --json
openwork inspect ui --surface "$SURFACE" --epoch "$EPOCH" --path settings.providers.row.usage --json
```

For a reviewed UI release, copy the selected window's `revision` into `REVISION` and choose a target from its `choices`. This example restores only the microphone icon when that target has an override.

```sh
openwork preview ui --surface "$SURFACE" --epoch "$EPOCH" --revision "$REVISION" \
  --edit '{"target":"composer.button.voice.icon","owner":"openwork"}' --json
```

Pass one [edit](../../docs/features/openwork-modules/SOURCE.md) per preview. Use `owner: null` for automatic selection, a feature or item ID with `enabled` to toggle it, or `{"restore":true}` to propose restoring the native UI. `--dry-run` prints the request offline. Only a person can apply or cancel in the app. If the window or revision changed, check for pending review and inspect again. The CLI never retries a preview. `openwork dev ./my-module --preview` also accepts the selector pair for client manifest previews.

## Development

Node runs the TypeScript sources directly, so there is no build step.

```bash
node packages/cli/bin/openwork.mjs --help
pnpm --filter @openwork/cli test
pnpm --filter @openwork/cli typecheck
```
