import { parseArgs } from "node:util"
import * as apiKeys from "./commands/api-keys.ts"
import * as approvals from "./commands/approvals.ts"
import * as artifacts from "./commands/artifacts.ts"
import * as agents from "./commands/agents.ts"
import * as audit from "./commands/audit.ts"
import * as automations from "./commands/automations.ts"
import * as auth from "./commands/auth.ts"
import * as computers from "./commands/computers.ts"
import * as config from "./commands/config.ts"
import * as opencodeConfig from "./commands/opencode-config.ts"
import * as listeners from "./commands/listeners.ts"
import * as notify from "./commands/notify.ts"
import * as secrets from "./commands/secrets.ts"
import * as connectors from "./commands/connectors.ts"
import * as invitations from "./commands/invitations.ts"
import { join } from "./commands/join.ts"
import { pair, rename } from "./commands/enroll.ts"
import { enrollComputer, manageComputer } from "./commands/headless.ts"
import { target } from "./commands/target.ts"
import * as limits from "./commands/limits.ts"
import * as members from "./commands/members.ts"
import * as modelPreferences from "./commands/model-preferences.ts"
import * as models from "./commands/models.ts"
import type { ModuleFlags } from "./commands/modules.ts"
import * as org from "./commands/org.ts"
import * as permission from "./commands/permission.ts"
import * as sandboxLink from "./commands/sandbox-link.ts"
import * as teams from "./commands/teams.ts"
import { terminal } from "./commands/terminal.ts"
import * as workbot from "./commands/workbot.ts"
import type { Context, Flags } from "./context.ts"
import { AUDIENCE_USAGE } from "./directory.ts"
import { CliError, processIo, type Io } from "./io.ts"

export const VERSION = "0.1.0"

type CommandFlags = Flags & sandboxLink.SandboxLinkFlags & ModuleFlags & { strict: boolean; inherit: boolean; allowBlocked: boolean; none: boolean; shared: boolean }
type Command = { usage: string; summary: string; run(context: Context & { flags: CommandFlags }): Promise<void | number> }

const NOTIFY_OPTIONS = "[--title <text>] [--link <https-url>] [--urgent] [--via auto|desktop,slack,email] [--key <name>]"
const SANDBOX_LINK_OPTIONS = "[--port-mode native|gateway] [--server-version <40-hex-characters>] [--prompt-key | --file <path>]"
const TEAM_AUDIENCE = "(--everyone | --teams <ids-or-names>)"
const UI_SURFACE = "[--surface <surface-id> --epoch <epoch>]"

const COMMANDS: Record<string, Record<string, Command>> = {
  auth: {
    login: { usage: "auth login [--profile <name>] [--base-url <url>] [--force] [--start | --poll <device-code> [--wait <seconds>]]", summary: "Sign in from the browser with a one-time code; --start and --poll split it into two steps for scripts and agents", run: auth.login },
    logout: { usage: "auth logout [--profile <name>]", summary: "Sign out and delete the saved sign-in", run: auth.logout },
    whoami: { usage: "auth whoami", summary: "Show who is signed in, and to which organization", run: auth.whoami },
    list: { usage: "auth list", summary: "List saved profiles", run: auth.list },
    switch: { usage: "auth switch <profile>", summary: "Use another saved profile", run: auth.switchProfile },
  },
  org: {
    list: { usage: "org list", summary: "List the organizations you belong to", run: org.list },
    get: { usage: "org get", summary: "Show the current organization", run: org.get },
    use: { usage: "org use <id-or-slug>", summary: "Choose the organization this profile acts on", run: org.use },
  },
  members: {
    list: { usage: "members list", summary: "List the organization's members", run: members.list },
    add: { usage: "members add <email>... [--file <csv>] [--role <role>] [--team <id-or-name>] [--create-team]", summary: "Invite many people at once, from a list or a CSV file", run: members.add },
    "set-role": { usage: "members set-role <id-or-email> --role <role>", summary: "Change a member's role", run: members.setRole },
    remove: { usage: "members remove <id-or-email> [--force]", summary: "Remove a member from the organization", run: members.remove },
  },
  invitations: {
    list: { usage: "invitations list", summary: "List invitations", run: invitations.list },
    create: { usage: "invitations create <email> [--role <role>] [--team <team-id>]", summary: "Invite someone by email", run: invitations.create },
    cancel: { usage: "invitations cancel <id-or-email> [--force]", summary: "Cancel a pending invitation", run: invitations.cancel },
    link: { usage: "invitations link <id-or-email>", summary: "Print a pending invitation's join link", run: invitations.link },
  },
  teams: {
    list: { usage: "teams list", summary: "List teams and who is in them", run: teams.list },
    create: { usage: "teams create <name> [--members <emails>]", summary: "Create a team", run: teams.create },
    update: { usage: "teams update <id-or-name> [--name <new-name>] [--add <emails>] [--remove <emails>]", summary: "Rename a team or change its members", run: teams.update },
    delete: { usage: "teams delete <id-or-name> [--force]", summary: "Delete a team", run: teams.remove },
  },
  connectors: {
    list: { usage: "connectors list", summary: "List the connectors you manage and who can use them", run: connectors.list },
    presets: { usage: "connectors presets", summary: "List the services OpenWork can add by name", run: connectors.presets },
    add: { usage: `connectors add <name> [--url <url>] [--auth oauth|apikey|none] [--name <label>] [--credentials personal|shared] ${AUDIENCE_USAGE}`, summary: "Add a connector for everyone, teams or people", run: connectors.add },
    access: { usage: `connectors access <id-or-name> ${AUDIENCE_USAGE}`, summary: "Replace who can use a connector", run: connectors.access },
    tools: { usage: "connectors tools <id-or-name> [--everyone] [--teams <ids-or-names>] [--members <emails>] [--allow <tools>] [--block <tools>] [--ask <tools>] [--reset]", summary: "List a connector's tools, or set tool rules for everyone, teams or people", run: connectors.tools },
    "written-rules": { usage: "connectors written-rules [--set <text> | --file <path> | --clear]", summary: "Show or replace the organization's written tool rules: plain-language guidance for every chat and agent", run: connectors.writtenRules },
    "read-only": { usage: "connectors read-only <id-or-name> [--teams <ids-or-names>] [--members <emails>]", summary: "Turn off every tool that can change something, for everyone or chosen teams/people", run: connectors.readOnly },
    "read-write": { usage: "connectors read-write <id-or-name> [--teams <ids-or-names>] [--members <emails>]", summary: "Allow every tool again, or clear per-team/per-person restrictions", run: connectors.readWrite },
  },
  models: {
    list: { usage: "models list", summary: "List who is allowed which models", run: models.list },
    check: { usage: "models check [<model>] [--provider <id-or-name>]", summary: "Check your gateway inventory for deprecated models and missing sign-ins", run: models.check },
    "profiles list": { usage: "models profiles list [--provider <id-or-name>]", summary: "List named model profiles and their base models", run: models.listProfiles },
    "profiles create": { usage: "models profiles create --file <json> [--dry-run]", summary: "Create a named model configuration without granting access", run: models.createProfile },
    "profiles update": { usage: "models profiles update --file <json> [--dry-run]", summary: "Replace the options of an existing named profile", run: models.updateProfile },
    "profiles delete": { usage: "models profiles delete <id-or-name> [--provider <id-or-name>] [--force]", summary: "Delete a profile after revoking its grants", run: models.deleteProfile },
    allow: { usage: `models allow (<model> | --model-profile <id-or-name>) [--provider <id-or-name>] [--credential-set <id-or-name>] ${AUDIENCE_USAGE} [--strict]`, summary: "Grant a model or profile; --strict rejects deprecated models before granting access", run: models.allow },
    revoke: { usage: "models revoke <grant-id> [--force]", summary: "Take back one grant from `models list`", run: models.revoke },
    default: { usage: `models default [<models...>] --for <experience> ${TEAM_AUDIENCE} [--inherit] [--dry-run] [--strict] [--allow-blocked]`, summary: "Preview or set an ordered model list for workbot, slack, desktop, agent-chat or routine; use --inherit instead of models to reset it", run: modelPreferences.setDefault },
    explain: { usage: "models explain <email-or-id> [--for <experience>]", summary: "Show which models a member gets and why", run: modelPreferences.explain },
    validate: { usage: "models validate [--for <experience>]", summary: "Check the organization's model defaults for blocked or unverified members", run: modelPreferences.validate },
  },
  workbot: {
    list: { usage: "workbot list", summary: "Show the Workbot switch, which also governs Your agent, and its team overrides", run: workbot.list },
    enable: { usage: `workbot enable ${TEAM_AUDIENCE} [--dry-run]`, summary: "Turn Workbot on by default or for named teams", run: workbot.enable },
    disable: { usage: `workbot disable ${TEAM_AUDIENCE} [--dry-run]`, summary: "Turn Workbot off by default or for named teams", run: workbot.disable },
  },
  limits: {
    list: { usage: "limits list", summary: "List spending limits and who they apply to", run: limits.list },
    set: { usage: `limits set <amount> --per day|week|month [--name <label>] ${AUDIENCE_USAGE}`, summary: "Cap what each person may spend on models", run: limits.set },
    remove: { usage: "limits remove <id-or-name> [--force]", summary: "Remove a spending limit", run: limits.remove },
    usage: { usage: "limits usage [<id-or-email>]", summary: "Show what you or a member spent against each limit", run: limits.usage },
  },
  agents: {
    list: { usage: "agents list [--all]", summary: "List your agents, or the whole organization's with --all", run: agents.list },
    create: { usage: "agents create <name> --brief <text> | --brief-file <file> [--connectors <a,b>] [--budget <usd-per-month>]", summary: "Create an agent you own", run: agents.create },
    get: { usage: "agents get <id-or-name>", summary: "Show an agent, its routines and what it spent", run: agents.get },
    computer: { usage: "agents computer <id-or-name> on|off", summary: "Give an agent a computer of its own, or take it away", run: agents.computer },
    connectors: { usage: "agents connectors add|remove|list|tools <id-or-name> [<connector-id-or-name>] [--allow <tools>] [--block <tools>] [--ask <tools>] [--all]", summary: "Add, remove, list or choose specific tools on a connector for an agent", run: agents.connectors },
    schedule: { usage: "agents schedule <id-or-name> <routine-name> --instructions <text> (--event-only | --at <HH:MM> [--on <days>] [--timezone <zone>])", summary: "Give an agent a routine that runs on a schedule", run: agents.schedule },
    routines: { usage: "agents routines <id-or-name>", summary: "List an agent's routines", run: agents.routines },
    run: { usage: "agents run <id-or-name> [--routine <id-or-name>]", summary: "Run an agent's routine now", run: agents.run },
    secrets: { usage: "agents secrets add|remove|list <id-or-name> [<secret-name>]", summary: "Give an agent a secret to use on its own, take it away, or list what it has. The agent never sees the value", run: secrets.forAgent },
    budget: { usage: "agents budget <id-or-name> <usd-per-month|none>", summary: "Cap what an agent may spend each month", run: agents.setBudget },
    limit: { usage: "agents limit [<agents-per-member>|none]", summary: "Show or set how many agents each member may have", run: agents.limit },
    pause: { usage: "agents pause <id-or-name>", summary: "Stop an agent's routines from starting new runs", run: agents.pause },
    resume: { usage: "agents resume <id-or-name>", summary: "Let a paused agent run again", run: agents.resume },
    archive: { usage: "agents archive <id-or-name> [--force]", summary: "Archive an agent and its routines", run: agents.archive },
    channel: { usage: "agents channel <id-or-name> <#channel-or-id> [--as <name>]", summary: "Put an agent in a Slack channel by #name or id, optionally posting under a custom name", run: agents.channel },
    "slack list": { usage: "agents slack list <id-or-name>", summary: "List the Slack channels an agent is in", run: agents.slackList },
    "slack posting": { usage: "agents slack posting <id-or-name> allow|ask|block --team <workspace-id> --channel <channel-id>", summary: "Set one agent's permission to post as OpenWork in a specific Slack channel", run: agents.slackPosting },
    "slack add": { usage: "agents slack add <id-or-name> --channel <#channel-or-id> [--as <name>]", summary: "Put an agent in a Slack channel (invite the bot there first: /invite @openwork)", run: agents.slackAdd },
    "slack remove": { usage: "agents slack remove <id-or-name> --channel <#channel-or-id> [--force]", summary: "Take an agent out of a Slack channel", run: agents.slackRemove },
  },
  permission: {
    grant: { usage: "permission grant <record> <who> --write [--ask-first] [--once|--until <date>]", summary: "Agent record permissions: Skip approval for a specific change to the agent's own record, or require approval with --ask-first even when the tool is allowed", run: permission.grant },
    revoke: { usage: "permission revoke <record> <who> [--write]", summary: "Agent record permissions: Take away a permission on an agent's own record", run: permission.revoke },
    list: { usage: "permission list --on <record> | --for <who>", summary: "Agent record permissions: List them by record or by agent, not tool rules (agents connectors tools) or Agent permissions (opencode-config)", run: permission.list },
    reset: { usage: "permission reset <agent>", summary: "Agent record permissions: Replace an agent's record permissions with its starter permissions", run: permission.reset },
  },
  automations: {
    list: { usage: "automations list [--all]", summary: "List your Cloud Automations, or with --all include archived ones", run: automations.list },
    get: { usage: "automations get <id-or-name>", summary: "Show a Cloud Automation, its schedule and its latest run", run: automations.get },
    create: { usage: "automations create <name> (--instructions <text> | --instructions-file <file>) (--at <HH:MM> [--on <days>] | --every <hours> | --once <date-time>) [--timezone <zone>] [--model <model-id> --provider <provider-id>]", summary: "Create a Cloud Automation that runs on a schedule as you", run: automations.create },
    run: { usage: "automations run <id-or-name>", summary: "Run a Cloud Automation now", run: automations.run },
    pause: { usage: "automations pause <id-or-name>", summary: "Stop a Cloud Automation's schedule; it can still be run by hand", run: automations.pause },
    resume: { usage: "automations resume <id-or-name>", summary: "Start a paused Cloud Automation's schedule again", run: automations.resume },
    delete: { usage: "automations delete <id-or-name> [--force]", summary: "Archive a Cloud Automation; its run history is kept", run: automations.remove },
  },
  approvals: {
    list: { usage: "approvals list [--pending] [--agent <id-or-name>]", summary: "List your Cloud coding push approvals, or filter to pending or one agent", run: approvals.list },
    get: { usage: "approvals get <approval-id>", summary: "Show a push approval's files, test report, and pull request link", run: approvals.get },
    allow: { usage: "approvals allow <approval-id>", summary: "Allow once on a pending Cloud coding push approval", run: approvals.allow },
    deny: { usage: "approvals deny <approval-id>", summary: "Deny a pending Cloud coding push approval", run: approvals.deny },
  },
  computers: {
    list: { usage: "computers list", summary: "List the organization's computers", run: computers.list },
    pair: { usage: "computers pair [--name <label>] [--from <desktop-name-or-id>]", summary: "Connect a terminal and optionally enable commands from a chat", run: pair },
    rename: { usage: "computers rename <computer-name-or-id> --name <new-name>", summary: "Change a desktop’s name in OpenWork only", run: rename },
    enroll: { usage: "computers enroll [--name <label>] [--allow <computer|cloud|all>]... [--temporary] [--sandbox] [--base-url <url>] [--pairing-code]", summary: "Enroll this computer in the background. Choose sources in the browser or repeat --allow. Use --pairing-code for legacy terminal pairing", run: enrollComputer },
    status: { usage: "computers status", summary: "Check this computer’s enrollment", run: context => manageComputer(context, "status") },
    allow: { usage: "computers allow <computer> --from <computer|cloud|all>", summary: "Allow a source to use your enrolled computer", run: context => manageComputer(context, "allow") },
    unenroll: { usage: "computers unenroll [computer]", summary: "End enrollment on this computer or a named computer you own", run: context => manageComputer(context, "unenroll") },
    target: { usage: "computers target <folder> --name <label> --from <computer-name-or-id> [--write]", summary: "Make this folder available to chats on your other computer in a sandbox", run: target },
    join: { usage: "computers join --name <label> [--from <computer-name-or-id>]", summary: "Share a terminal while this command runs; --from also lets chats on one of your desktops run native shell commands", run: join },
    terminal: { usage: "computers terminal <id>", summary: "Open a terminal on your own computer that is sharing", run: terminal },
    create: { usage: `computers create ${AUDIENCE_USAGE} [--size <small|medium|large>] | computers create --name <name> [--size <small|medium|large>] [--team <id-or-name>]`, summary: "Set up a cloud computer for everyone, teams or people who have none, or with --name create a shared computer that belongs to the organization", run: computers.create },
    sizes: { usage: "computers sizes", summary: "List the cloud computer sizes and which ones this deployment has set up", run: computers.sizes },
    grant: { usage: "computers grant <id-or-name> <email> | computers grant <id-or-name> --agent <id-or-name> | computers grant <id-or-name> --team <id-or-name>", summary: "Grant a shared computer to one member, one agent or one team", run: computers.grant },
    revoke: { usage: "computers revoke <computer> --from <computer|cloud|all> | computers revoke <id-or-name> <email> [--force] | computers revoke <id-or-name> --agent <id-or-name> [--force] | computers revoke <id-or-name> --team <id-or-name> [--force]", summary: "Revoke a source or a shared computer grant", run: context => context.flags.from !== undefined ? manageComputer(context, "revoke") : computers.revoke(context) },
    grants: { usage: "computers grants [<id-or-name>]", summary: "List the shared computers, or who one is granted to", run: computers.grants },
    stop: { usage: "computers stop <id-or-name-or-owner> [--force]", summary: "Stop a running cloud computer; it starts again when it is needed", run: computers.stop },
    disconnect: { usage: "computers disconnect <id> [--force]", summary: "Disconnect a member's desktop and sign it out", run: computers.disconnect },
    remove: { usage: "computers remove <id> [--force]", summary: "Take a disconnected computer off the list", run: computers.remove },
  },
  "sandbox-link": {
    show: { usage: "sandbox-link show", summary: "Show where the organization runs sandboxes without showing the key", run: sandboxLink.show },
    set: { usage: `sandbox-link set --url <https-url> --project <project> --template <name> ${SANDBOX_LINK_OPTIONS}`, summary: "Save the organization's sandbox link. Type the key with --prompt-key, read it with --file, or pipe it in", run: sandboxLink.set },
    test: { usage: `sandbox-link test [--url <https-url>] [--project <project>] [--template <name>] ${SANDBOX_LINK_OPTIONS}`, summary: "Test the organization's own sandbox link or try new settings without saving them", run: sandboxLink.test },
    remove: { usage: "sandbox-link remove [--force]", summary: "Remove the organization's own sandbox link and its saved key", run: sandboxLink.remove },
  },
  "api-keys": {
    list: { usage: "api-keys list", summary: "List the organization's API keys", run: apiKeys.list },
    create: { usage: "api-keys create <name> [--type standard|config] [--scopes <a,b>] [--areas <a,b>]", summary: "Create an API key or a config token, shown once", run: apiKeys.create },
    delete: { usage: "api-keys delete <id-or-name> [--force]", summary: "Delete an API key", run: apiKeys.remove },
  },
  audit: {
    list: { usage: "audit list [--from <date>] [--to <date>] [--action <name>] [--actor <user-id>] [--outcome <outcome>] [--limit <n>] [--cursor <cursor>]", summary: "List recorded operations, newest first", run: audit.list },
    export: { usage: "audit export [--format ndjson|csv] [--out <file>] [--from <date>] [--to <date>] [--action <name>] [--actor <user-id>] [--outcome <outcome>]", summary: "Download every recorded event", run: audit.exportEvents },
  },
  "opencode-config": {
    publish: { usage: "opencode-config publish <name> <file>", summary: "Store an OpenCode config file for the organization, or replace the one under this name", run: opencodeConfig.publish },
    list: { usage: "opencode-config list", summary: "List the managed OpenCode configs and who has each", run: opencodeConfig.list },
    show: { usage: "opencode-config show <name>", summary: "Print a managed OpenCode config", run: opencodeConfig.show },
    assign: { usage: `opencode-config assign <name> ${AUDIENCE_USAGE} [--lock | --unlock]`, summary: "Give a config to everyone, teams or people; it replaces their engine rules from Agent permissions", run: opencodeConfig.assign },
    unassign: { usage: `opencode-config unassign ${AUDIENCE_USAGE} [--force]`, summary: "Take the managed config away; those people go back to Agent permissions", run: opencodeConfig.unassign },
    status: { usage: "opencode-config status [<name>] [--team <id-or-name>]", summary: "Show whose desktop app has applied a managed config", run: opencodeConfig.status },
    remove: { usage: "opencode-config remove <name> [--force]", summary: "Delete a config that is assigned to nobody", run: opencodeConfig.remove },
  },
  artifacts: {
    list: { usage: "artifacts list", summary: "List the artifacts you can open and who each is shared with", run: artifacts.list },
    show: { usage: "artifacts show <id-or-name>", summary: "Show an artifact, who it is shared with and the Workflows in its Plugin", run: artifacts.show },
    deploy: { usage: "artifacts deploy <file> --name <name> [--storage <kind>] [--force]", summary: "Publish a React source file as an artifact, or replace the artifact with that name", run: artifacts.deploy },
    call: { usage: "artifacts call <id-or-name> [--workflow <id-or-name>] [--input <json-file>]", summary: "Run a Workflow from the artifact's Plugin, as you", run: artifacts.call },
    grant: { usage: `artifacts grant <id-or-name> ${AUDIENCE_USAGE}`, summary: "Let everyone, teams or people open an artifact, by sharing its Plugin", run: artifacts.grant },
    revoke: { usage: `artifacts revoke <id-or-name> ${AUDIENCE_USAGE} [--force]`, summary: "Take back what `artifacts grant` gave", run: artifacts.revoke },
  },
  policies: {
    publish: { usage: "policies publish <file> --team <id-or-name> [--name <config>] [--lock | --unlock]", summary: "Publish an OpenCode config file and assign it to one team in a single step", run: opencodeConfig.publishFor },
    status: { usage: "policies status [<name>] [--team <id-or-name>]", summary: "Show whose desktop app has applied a managed config, and who edited a locked one", run: opencodeConfig.status },
    list: { usage: "policies list", summary: "List the managed OpenCode configs and who has each", run: opencodeConfig.list },
    show: { usage: "policies show <name>", summary: "Print a managed OpenCode config", run: opencodeConfig.show },
    unassign: { usage: `policies unassign ${AUDIENCE_USAGE} [--force]`, summary: "Take the managed config away; those people go back to Agent permissions", run: opencodeConfig.unassign },
    remove: { usage: "policies remove <name> [--force]", summary: "Delete a config that is assigned to nobody", run: opencodeConfig.remove }
  },
  notify: {
    me: { usage: `notify me <message> ${NOTIFY_OPTIONS}`, summary: "Send yourself a notification: your OpenWork list, and with --urgent or --via a desktop banner, Slack DM or email", run: notify.me },
    everyone: { usage: `notify everyone <message> ${NOTIFY_OPTIONS} [--force]`, summary: "Send a notification to everyone in the organization, including you", run: notify.everyone },
    member: { usage: `notify member <email-or-id>[,<email-or-id>...] <message> ${NOTIFY_OPTIONS}`, summary: "Send a notification to members by email address or ID", run: notify.member },
    list: { usage: "notify list", summary: "List your recent notifications and where each was delivered", run: notify.list },
  },
  listeners: {
    create: { usage: "listeners create <name> --on webhook:<stripe|github|custom>/<event>|mcp:<connected-app>/<event> --run agent:<id-or-name>|automation:<id> [--args <json>] [--filter <condition>]", summary: "Run one of your agents or Cloud Automations once for each event a service or connected app sends", run: listeners.create },
    sources: { usage: "listeners sources [<connected-app>]", summary: "List your connected apps, or the events one of them offers", run: listeners.sources },
    list: { usage: "listeners list", summary: "List your listeners, what each waits for and what it runs", run: listeners.list },
    test: { usage: "listeners test <id-or-name> [--file <json>]", summary: "Send a listener one test event, so what it runs starts once", run: listeners.test },
    events: { usage: "listeners events <id-or-name>", summary: "Show the last events a listener received and whether each started a run", run: listeners.events },
    secret: { usage: "listeners secret <id-or-name> [--file <file>] [--force]", summary: "Store the signing secret Stripe shows, or replace a generated one", run: listeners.secret },
    remove: { usage: "listeners remove <id-or-name> [--force]", summary: "Remove a listener; its address stops accepting events", run: listeners.remove },
  },
  secrets: {
    list: { usage: "secrets list", summary: "List the organization's secrets: what each is for, who can use it and when it was last used", run: secrets.list },
    show: { usage: "secrets show <id-or-name>", summary: "Show one secret: what it is for, who can use it, its approval rules and recent activity", run: secrets.show },
    set: { usage: `secrets set <name> (--api <host> [--header <name>] [--prefix <text>] | --login <host> --username <name> | --program <binary> --env <NAME>) [--file <path>] [--rule <always|ask|never>] [--everyone | --teams <ids-or-names> | --members <emails> | --agent <id-or-name>]`, summary: "Store an API key, a website login or a program's key, or replace the value of one you have. You type or pipe the value; it is never shown again", run: secrets.set },
    remove: { usage: "secrets remove <id-or-name> [--force]", summary: "Delete a secret and everyone's access to it", run: secrets.remove },
    allow: { usage: `secrets allow <id-or-name> ${AUDIENCE_USAGE} | secrets allow <id-or-name> --agent <id-or-name>`, summary: "Let everyone, teams, people or an agent use a secret without seeing it", run: secrets.allow },
    revoke: { usage: `secrets revoke <id-or-name> ${AUDIENCE_USAGE} [--force] | secrets revoke <id-or-name> --agent <id-or-name> [--force]`, summary: "Stop everyone, teams, people or an agent from using a secret", run: secrets.revoke },
    rules: { usage: "secrets rules <id-or-name> (--rule <always|ask|never> | --reset) (--everyone | --team <id-or-name> | --members <email> | --agent <id-or-name>)", summary: "Decide for the organization whether a secret is used always, after asking, or never", run: secrets.rules },
    activity: { usage: "secrets activity [<id-or-name>] [--members <email>] [--mine] [--limit <n>]", summary: "See who used which secret, for what, and how it ended", run: secrets.activity },
    mine: { usage: "secrets mine", summary: "List the secrets shared with you and when you are asked before one is used", run: secrets.mine },
    "my-rule": { usage: "secrets my-rule <name> (--rule <always|ask|never> | --reset)", summary: "Choose for yourself whether a secret is used always, after asking, or never", run: secrets.myRule },
    request: { usage: 'secrets request <name> <METHOD> <https-url> [--data <text> | --file <path>] [--header "Name: value"]', summary: "Send a request with an API key that stays in OpenWork Cloud; the response is shown with the key replaced", run: secrets.request },
    run: { usage: "secrets run <name> -- <command> [arguments]", summary: "Run a command with a command-line secret in its environment; its output is shown with the value replaced", run: secrets.run },
  },
  dev: {
    "": { usage: `dev <dir> [--once] [--preview ${UI_SURFACE} | --sync --org <test-org-id-or-slug> | --account current [--approve <digest>] [--model <provider/model>] [--whisper <python>] [--grant-tools <module.export,...>]]`, summary: "Preview a reviewed app with your account, watch a module or sync to a test organization", run: async (context) => (await import("./commands/modules.ts")).dev(context) },
  },
  publish: {
    "": { usage: "publish <dir> [--dry-run] [--force]", summary: "Review and publish a module to the organization", run: async (context) => (await import("./commands/modules.ts")).publish(context) },
  },
  inspect: {
    surfaces: { usage: "inspect surfaces", summary: "List the connected local windows and their workspace IDs", run: async (context) => (await import("./commands/modules.ts")).inspectSurfaces(context) },
    ui: { usage: `inspect ui [--path <public-path>] ${UI_SURFACE}`, summary: "Print the current public UI tree or one branch, revision, source owners and conflicts", run: async (context) => (await import("./commands/modules.ts")).inspectUI(context) },
  },
  preview: {
    ui: { usage: `preview ui --revision <revision> --edit <json> ${UI_SURFACE} [--dry-run]`, summary: "Propose one UI change for a person to review in the local app", run: async (context) => (await import("./commands/modules.ts")).previewUI(context) },
  },
  extensions: {
    impact: { usage: "extensions impact <source> --org <id>", summary: "Review changes to permissions, the retained audience, guest links and saved record formats before updating", run: async (context) => (await import("./commands/extensions.ts")).impact(context) },
    guide: { usage: "extensions guide [<id> [<section>]] --org <id>", summary: "List assigned guides or read one outline or section from the current release", run: async (context) => (await import("./commands/extensions.ts")).guide(context) },
    rehearse: { usage: "extensions rehearse <local-source> [--mode local|den] [--file <fixture.json>] [--dry-run]", summary: "Simulate workspace access or verify it with a disposable local Den in a checkout", run: async (context) => (await import("./commands/extension-rehearsal.ts")).rehearse(context) },
    init: { usage: "extensions init <directory> [--dry-run]", summary: "Start a typed shared notes project with a local fixture and tests", run: async (context) => (await import("./commands/extension-init.ts")).init(context) },
    sdk: { usage: "extensions sdk --out <openwork.d.ts>", summary: "Generate types for model behaviors, workspaces and live channels", run: async (context) => (await import("./commands/extensions.ts")).sdk(context) },
    build: { usage: "extensions build <dir> --out <release.json>", summary: "Build an alpha extension from local source without running it", run: async (context) => (await import("./commands/extensions.ts")).build(context) },
    client: { usage: "extensions client <source> [--shared] --out <backend.d.ts>", summary: "Generate types for openwork:backend and published services", run: async (context) => (await import("./commands/extensions.ts")).client(context) },
    review: { usage: "extensions review <source> [--out <release.json>] [--org <id> --provider <id-or-openai>]", summary: "Review a local, HTTPS or commit-pinned Git release, including any outbound computer service scope, before approval", run: async (context) => (await import("./commands/extensions.ts")).review(context) },
    list: { usage: "extensions list --org <id>", summary: "List organization extension installations and digests as an administrator", run: async (context) => (await import("./commands/extensions.ts")).list(context) },
    install: { usage: "extensions install <source> --org <id> --approve <digest> [--members <ids-emails-or-names> | --everyone | --none] [--dry-run]", summary: "Choose an audience on first install. Upgrades and rollbacks keep the current audience.", run: async (context) => (await import("./commands/extensions.ts")).install(context) },
    audience: { usage: "extensions audience <id> --org <id> [--add <people> | --remove <people> | --members <people> | --everyone | --none] [--dry-run]", summary: "Show or edit assignment using comma-separated member IDs, emails or exact names", run: async (context) => (await import("./commands/extensions.ts")).audience(context) },
    why: { usage: "extensions why <id> --org <id>", summary: "Check your own access to an extension and how to use it", run: async (context) => (await import("./commands/extensions.ts")).why(context) },
    remove: { usage: "extensions remove <id> --org <id> --approve <digest> [--dry-run]", summary: "Remove an approved release from one organization", run: async (context) => (await import("./commands/extensions.ts")).remove(context) },
  },
  modules: {
    list: { usage: "modules list", summary: "List installed modules", run: async (context) => (await import("./commands/modules.ts")).list(context) },
    show: { usage: "modules show <id>", summary: "Show an installed module's member-visible manifest", run: async (context) => (await import("./commands/modules.ts")).show(context) },
    fork: { usage: "modules fork composer.button.voice <new-dir> [--dry-run]", summary: "Export the editable voice button and its upstream revision locally", run: async (context) => (await import("./commands/modules.ts")).fork(context) },
    diff: { usage: "modules diff <dir>", summary: "Compare a local button with this version of OpenWork", run: async (context) => (await import("./commands/modules.ts")).diff(context) },
    source: { usage: "modules source <id>", summary: "Read a complete editable module manifest as a publisher", run: async (context) => (await import("./commands/modules.ts")).source(context) },
    remove: { usage: "modules remove <id> [--dry-run] [--force]", summary: "Remove an installed module", run: async (context) => (await import("./commands/modules.ts")).remove(context) },
    run: { usage: "modules run <id> <action> [text] [--dry-run]", summary: "Run an installed module action with your own permissions", run: async (context) => (await import("./commands/modules.ts")).run(context) },
  },
  config: {
    areas: { usage: "config areas", summary: "List the configuration areas you can export or import", run: config.areas },
    pull: { usage: "config pull [--areas <a,b>] [--out <file>]", summary: "Download the organization's configuration as a file", run: config.pull },
    diff: { usage: "config diff <file> [--mode merge|mirror]", summary: "Show what importing a file would change", run: config.diff },
    push: { usage: "config push <file> [--mode merge|mirror] [--title <text>]", summary: "Upload a file as a change request for review", run: config.push },
    deploy: { usage: "config deploy <file> [--mode merge|mirror] [--title <text>] | --request <id>", summary: "Apply a file or an uploaded change request, and wait", run: config.deploy },
    requests: { usage: "config requests", summary: "List open change requests", run: config.requests },
    status: { usage: "config status <request-id>", summary: "Show a change request and its last apply", run: config.status },
    cancel: { usage: "config cancel <request-id> [--force]", summary: "Withdraw an open change request", run: config.cancel },
  },
}

const GLOBAL_OPTIONS = [
  "  --json               Print JSON (the default when output is piped)",
  "  --profile <name>     Use this saved profile",
  "  --org <id-or-slug>   Act on this organization",
  "  --dry-run            Print the change instead of making it",
  "  --force              Skip the confirmation for a destructive change",
  "  -h, --help           Show help",
  "  -v, --version        Show the version",
]

const ENVIRONMENT = [
  "  OPENWORK_API_KEY     An organization API key for scripts and CI (a config token for `config`)",
  "  OPENWORK_API_TOKEN   A session token, used instead of a profile",
  "  OPENWORK_PROFILE     The profile to use",
  "  OPENWORK_ORG_ID      The organization to act on",
  "  OPENWORK_API_URL     The API for a self-hosted OpenWork",
]

function withoutOptions(usage: string): string {
  return usage.split(/ (?:\[|\()?--/)[0] ?? usage
}

function commandLines(resources: string[], complete: boolean): string[] {
  const commands = resources.flatMap((resource) => Object.values(COMMANDS[resource] ?? {}))
  if (complete) return commands.flatMap((command) => [`  openwork ${command.usage}`, `      ${command.summary}`])
  const usages = commands.map((command) => withoutOptions(command.usage))
  const width = Math.max(...usages.map((usage) => usage.length))
  return commands.map((command, index) => `  openwork ${(usages[index] ?? "").padEnd(width)}  ${command.summary}`)
}

export function helpText(resource?: string): string {
  const oneGroup = resource !== undefined && COMMANDS[resource] !== undefined
  return [
    "openwork: sign in to OpenWork Cloud, administer an organization and deploy its configuration",
    "",
    "Usage:",
    ...commandLines(oneGroup ? [resource] : Object.keys(COMMANDS), oneGroup),
    ...(oneGroup ? [] : ["", "Run `openwork help <group>` for a group's options, for example `openwork help config`."]),
    "",
    "Options:",
    ...GLOBAL_OPTIONS,
    "",
    "Environment:",
    ...ENVIRONMENT,
  ].join("\n")
}

const TEXT_OPTIONS = [
  "profile", "org", "role", "team", "base-url", "areas", "out", "mode", "title", "request", "members", "name", "add", "remove",
  "type", "scopes", "from", "to", "action", "actor", "outcome", "limit", "cursor", "format",
  "teams", "file", "brief", "brief-file", "connectors", "budget", "per", "instructions", "at", "on", "timezone", "provider", "model-profile",
  "credential-set", "credentials", "url", "auth", "routine", "size", "agent", "channel", "as", "allow", "block", "ask", "storage", "input", "workflow", "run", "filter", "args",
  "header", "prefix", "rule", "api", "login", "program", "env", "username", "data", "link", "via", "key",
  "poll", "wait", "set", "instructions-file", "every", "model", "until", "for", "project", "template", "port-mode", "server-version",
  "surface", "epoch", "path", "revision", "edit", "account", "approve", "whisper", "grant-tools",
] as const
const OPTIONS_EVERY_COMMAND_TAKES = new Set(["json", "profile", "org", "dry-run", "force", "help", "version"])

function refuseOptionsTheCommandDoesNotTake(command: Command, given: string[]): void {
  const taken = new Set((command.usage.match(/--[a-z-]+/g) ?? []).map((option) => option.slice(2)))
  const stray = given.find((option) => !OPTIONS_EVERY_COMMAND_TAKES.has(option) && !taken.has(option))
  if (stray) throw new CliError("usage", `--${stray} is not an option of this command. Usage: openwork ${command.usage}`)
}

function parse(argv: string[]) {
  try {
    const options = {
      json: { type: "boolean" },
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
      temporary: { type: "boolean" },
      sandbox: { type: "boolean" },
      "pairing-code": { type: "boolean" },
      "event-only": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      everyone: { type: "boolean" },
      none: { type: "boolean" },
      shared: { type: "boolean" },
      strict: { type: "boolean" },
      inherit: { type: "boolean" },
      "allow-blocked": { type: "boolean" },
      all: { type: "boolean" },
      reset: { type: "boolean" },
      lock: { type: "boolean" },
      unlock: { type: "boolean" },
      pending: { type: "boolean" },
      mine: { type: "boolean" },
      urgent: { type: "boolean" },
      start: { type: "boolean" },
      "create-team": { type: "boolean" },
      "prompt-key": { type: "boolean" },
      clear: { type: "boolean" },
      write: { type: "boolean" },
      "ask-first": { type: "boolean" },
      once: { type: "string" },
      sync: { type: "boolean" },
      preview: { type: "boolean" },
      ...Object.fromEntries(TEXT_OPTIONS.map((option) => [option, { type: "string" } as const])),
      allow: { type: "string" },
    } as const
    const booleanOnceOptions = { ...options, once: { type: "boolean" } } as const
    const resource = argv.includes("permission") || argv.includes("dev") ? parseArgs({
      args: argv, allowPositionals: true, strict: false, options: booleanOnceOptions,
    }).positionals[0] : undefined
    return parseArgs({ args: argv, allowPositionals: true, options: resource === "permission" || resource === "dev" ? booleanOnceOptions : options, tokens: true })
  } catch (error) {
    throw new CliError("usage", error instanceof Error ? error.message : String(error))
  }
}

function textOption(values: Record<string, unknown>, name: (typeof TEXT_OPTIONS)[number]): string | undefined {
  const value = values[name]
  return typeof value === "string" ? value : undefined
}

function report(io: Io, json: boolean, error: unknown): void {
  const failure = error instanceof CliError ? error : new CliError("unexpected_error", error instanceof Error ? error.message : String(error))
  io.err(json
    ? JSON.stringify({ error: failure.code, message: failure.message, ...(failure.details === undefined ? {} : { details: failure.details }) })
    : `Error: ${failure.message}${failure.code === "usage" ? "\nRun `openwork --help` for the commands." : ""}`)
}

/** Run one command. Returns the exit code: 0 on success, 1 on any failure. */
export async function main(argv: string[], io: Io = processIo()): Promise<number> {
  let json = !io.interactive || argv.includes("--json")
  try {
    const { values, positionals, tokens } = parse(argv)
    json = !io.interactive || values.json === true
    if (values.version) {
      io.out(VERSION)
      return 0
    }
    const [resource, verb, ...rest] = positionals
    if (values.help || !resource || resource === "help") {
      io.out(helpText(resource === "help" ? verb : resource))
      return 0
    }
    const verbs = COMMANDS[resource]
    if (!verbs) throw new CliError("usage", `Unknown command "${resource}".`)
    const standalone = verbs[""]
    if (!verb && !standalone) {
      io.out(helpText(resource))
      return 0
    }
    const nested = !verb || rest[0] === undefined ? undefined : verbs[`${verb} ${rest[0]}`]
    const command = standalone ?? nested ?? (verb === undefined ? undefined : verbs[verb])
    const args = standalone ? positionals.slice(1) : nested ? rest.slice(1) : rest
    if (!command) throw new CliError("usage", `Unknown command "${resource} ${verb}". Try: ${Object.keys(verbs).join(", ")}.`)
    refuseOptionsTheCommandDoesNotTake(command, Object.keys(values))
    if (command.run === join || command.run === pair || command.run === enrollComputer || command.run === rename
      || resource === "dev" || resource === "inspect" || resource === "preview" || resource === "extensions") {
      const optionNames = tokens.flatMap(token => token.kind === "option" && !(command.run === enrollComputer && token.name === "allow") ? [token.name] : [])
      if (new Set(optionNames).size !== optionNames.length) {
        throw new CliError("usage", `Use each option once. Usage: openwork ${command.usage}`)
      }
    }
    const flags: CommandFlags = {
      json,
      force: values.force === true,
      dryRun: values["dry-run"] === true,
      profile: textOption(values, "profile"),
      org: textOption(values, "org"),
      role: textOption(values, "role"),
      team: textOption(values, "team"),
      baseUrl: textOption(values, "base-url"),
      areas: textOption(values, "areas"),
      out: textOption(values, "out"),
      mode: textOption(values, "mode"),
      title: textOption(values, "title"),
      request: textOption(values, "request"),
      members: textOption(values, "members"),
      name: textOption(values, "name"),
      add: textOption(values, "add"),
      remove: textOption(values, "remove"),
      type: textOption(values, "type"),
      scopes: textOption(values, "scopes"),
      from: textOption(values, "from"),
      to: textOption(values, "to"),
      action: textOption(values, "action"),
      actor: textOption(values, "actor"),
      outcome: textOption(values, "outcome"),
      limit: textOption(values, "limit"),
      cursor: textOption(values, "cursor"),
      format: textOption(values, "format"),
      everyone: values.everyone === true,
      none: values.none === true,
      shared: values.shared === true,
      strict: values.strict === true,
      inherit: values.inherit === true,
      allowBlocked: values["allow-blocked"] === true,
      all: values.all === true,
      teams: textOption(values, "teams"),
      file: textOption(values, "file"),
      brief: textOption(values, "brief"),
      briefFile: textOption(values, "brief-file"),
      connectors: textOption(values, "connectors"),
      budget: textOption(values, "budget"),
      per: textOption(values, "per"),
      instructions: textOption(values, "instructions"),
      at: textOption(values, "at"),
      on: textOption(values, "on"),
      for: textOption(values, "for"),
      write: values.write === true,
      askFirst: values["ask-first"] === true,
      permissionOnce: resource === "permission" && values.once === true,
      devOnce: resource === "dev" && values.once === true,
      devSync: values.sync === true,
      devPreview: values.preview === true,
      devAccount: textOption(values, "account"),
      devApproval: textOption(values, "approve"),
      devWhisper: textOption(values, "whisper"),
      devGrantTools: textOption(values, "grant-tools"),
      surface: textOption(values, "surface"),
      epoch: textOption(values, "epoch"),
      uiPath: textOption(values, "path"),
      revision: textOption(values, "revision"),
      edit: textOption(values, "edit"),
      until: textOption(values, "until"),
      eventOnly: values["event-only"] === true,
      timezone: textOption(values, "timezone"),
      provider: textOption(values, "provider"),
      modelProfile: textOption(values, "model-profile"),
      credentialSet: textOption(values, "credential-set"),
      credentials: textOption(values, "credentials"),
      url: textOption(values, "url"),
      auth: textOption(values, "auth"),
      routine: textOption(values, "routine"),
      size: textOption(values, "size"),
      agent: textOption(values, "agent"),
      channel: textOption(values, "channel"),
      as: textOption(values, "as"),
      allow: textOption(values, "allow"),
      computerSources: tokens.flatMap(token => token.kind === "option" && token.name === "allow" && typeof token.value === "string" ? [token.value] : []),
      temporary: values.temporary === true,
      sandbox: values.sandbox === true,
      pairingCode: values["pairing-code"] === true,
      block: textOption(values, "block"),
      ask: textOption(values, "ask"),
      run: textOption(values, "run"),
      filter: textOption(values, "filter"),
      args: textOption(values, "args"),
      reset: values.reset === true,
      storage: textOption(values, "storage"),
      input: textOption(values, "input"),
      workflow: textOption(values, "workflow"),
      lock: values.lock === true,
      unlock: values.unlock === true,
      pending: values.pending === true,
      mine: values.mine === true,
      api: textOption(values, "api"),
      login: textOption(values, "login"),
      program: textOption(values, "program"),
      env: textOption(values, "env"),
      username: textOption(values, "username"),
      data: textOption(values, "data"),
      urgent: values.urgent === true,
      header: textOption(values, "header"),
      prefix: textOption(values, "prefix"),
      rule: textOption(values, "rule"),
      link: textOption(values, "link"),
      via: textOption(values, "via"),
      key: textOption(values, "key"),
      start: values.start === true,
      poll: textOption(values, "poll"),
      wait: textOption(values, "wait"),
      createTeam: values["create-team"] === true,
      set: textOption(values, "set"),
      clear: values.clear === true,
      instructionsFile: textOption(values, "instructions-file"),
      every: textOption(values, "every"),
      once: typeof values.once === "string" ? values.once : undefined,
      model: textOption(values, "model"),
      project: textOption(values, "project"),
      template: textOption(values, "template"),
      portMode: textOption(values, "port-mode"),
      serverVersion: textOption(values, "server-version"),
      promptKey: values["prompt-key"] === true,
    }
    const exitCode = await command.run({ io, flags, json, args }).catch((error: unknown) => {
      if (command.run === config.diff || command.run === config.deploy) {
        io.out(JSON.stringify({ status: "failed", summary: null, skipped: [], blocked: [], errors: [error instanceof Error ? error.message : "Configuration failed."], warnings: [], changeRequestId: null }))
      }
      throw error
    })
    return typeof exitCode === "number" ? exitCode : 0
  } catch (error) {
    report(io, json, error)
    return 1
  }
}
