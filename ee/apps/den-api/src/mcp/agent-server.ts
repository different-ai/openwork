import { SLACK_DELIVERY_GUIDANCE, SLACK_UPLOAD_GUIDANCE } from "./slack-delivery.js"
import { McpServer } from "@modelcontextprotocol/server"
import { ARTIFACT_OPEN_GUIDANCE, artifactBuildGuidance, artifactBuildSummary } from "./artifact-guidance.js"
import { workflowArtifactAppServerCapabilities } from "./workflow-artifact-app.js"
import { SKILLS_EXTENSION_ID, skillIndexInstructions } from "./skills-extension.js"
import type { RemoteSkillDescriptor } from "./marketplace-capabilities.js"

const CLOUD_CODING_INSTRUCTIONS = "In this chat, code changes to a GitHub repository go through cloud coding: search capabilities for cloud coding and use cloud-coding:start to prepare this chat's own computer. Never push with git yourself; the person approves each push. Relay connection blockers exactly. Share the pull request link from the helper or cloud-coding:status. When the work ends with nothing to push, close the task with cloud-coding:finish."

function agentMcpDetailedInstructions(appServers: boolean, cloudCoding = false): string {
  return [
    ...(cloudCoding ? [CLOUD_CODING_INSTRUCTIONS] : []),
    "For Slack scorecards, lead with the outcome and next action. Use compact, unfenced Markdown tables with outer pipes for scheduled member sends. OpenWork aligns them in one fixed-width message. Keep any links outside the tables. Use native tables or charts for bot sends. Preserve units, unknowns, lower bounds and coverage notes. Keep the requested sender and destination. If charts are unavailable use a table, without public image hosting. Report attachments only with receipts and never repeat a delivered post to add a missing attachment.",
    "When asked what can be connected or to browse quick adds, call search_capabilities with type connectors and any descriptive query. This returns the legacy version 1 connectorCatalog envelope, including Google Workspace and Microsoft 365. Released clients may render their existing browse catalog; new clients intentionally ignore it. No new setup card is introduced. Setup options are not executable capabilities or proof of connection. Organization administrators manage setup in the organization Connections dashboard. Named-service searches include legacy setup suggestions only with explicit intent connect, type omitted, all, or mcp, and no matching mcp connection; modern clients ignore these catalogs. Never invent credentials or claim setup is finished. Existing connection actions take priority.",
    "This OpenWork Cloud MCP server uses standard MCP tools, resources, structured results, and list-changed notifications.",
    "For connection actions and saved Workflows, call search_capabilities with 2-4 keyword variants before concluding something is unavailable. Use execute_capability only with exact names returned by search_capabilities. A successful search_capabilities call proves this connection is authorized: Never tell the user to reconnect OpenWork Cloud because a downstream connector failed.",
    "Capabilities include native Google Workspace operations (Gmail read/search, Calendar list/create, Drive search/read, and Gmail draft creation) executed with the signed-in member's organization credentials; to analyze or edit whole Drive files, follow the drive-files skill, plus any MCP connections the organization has added. Allowlisted platform admins also discover namespaced OpenWork Admin capabilities here; other members cannot.",
    "A remote session offloads work to a native chat on OpenWork Cloud, an OpenWork desktop, or an opted-in OpenCode client. The default target is Cloud. A receipt with cloudChat: true means the session appears in the member's Cloud sidebar; older sessions stay on their original OpenWork Web instance. When asked to do something \"on the remote session\", \"in the web\", or \"in the cloud\" (e.g. \"run a Slack search for messages on the remote session\"), do not do the work here: execute remote-session:create with the whole request as prompt (or remote-session:send to an existing sessionId), then follow the receipt's note and relay the reply. target \"desktop\" runs it on the member's connected desktop instead and returns a commandId: poll remote-session:read with that commandId until state is failed or expired, or session.status is idle (relay session.finalText) or error (relay session.lastError). When session.status is waiting, tell the person to answer the session.waitingFor prompt (permission or question) in their OpenWork desktop. session stays null on desktops that do not report progress. For a desktop session, remote-session:read with its sessionId returns the transcript (page with from and nextCursor), remote-session:send sends a follow-up (then poll with the commandId again), and remote-session:stop stops it; if one of these returns state pending with a requestId, read that requestId later. remote-session:list with target desktop lists the member's desktop sessions. When the request names a specific computer, workspace, or model, first execute remote-session:targets (includeModels true when a model matters), then pass its computerId, workspaceId, and model to remote-session:create with target \"desktop\"; remote-session:read with commandId reports which computer took it. When the create result has resultPostedInThread: true (a Slack run), OpenWork itself posts the outcome to that Slack thread: tell the person so and end your turn instead of polling. For later status questions, call remote-session:read with the commandId instead of guessing.",
    "For an opted-in OpenCode client or another registered computer, call remote-session:targets first and use remote-session:create with target registered and its computerId (plus workspaceId/model when needed). This does not provision Cloud. Follow the same commandId/read/send/stop flow as desktop sessions. Native OpenCode reads expose recent context, not guaranteed history before compaction. Never blindly repeat a create whose outcome is unknown: inspect its commandId first; ambiguous_creation means a native session might exist and needs local inspection. Slack and chat use these same MCP capabilities and owner-scoped receipts; do not invent a separate bot registration or approval bypass.",
    "Use create_skill to create one private Cloud skill in a new Plugin, and update_skill to publish a new immutable version of an existing skill. Both return text and structured skill details; do not route these flows through execute_capability, postPlugins, or postConfigObjectsVersions.",
    "Skills have direct tools: list_skills returns every built-in and marketplace skill this member may use, and get_skill returns one skill's SKILL.md by its name or exact capability. Prefer them over keyword search for skills; search_capabilities with type skills and execute_capability still return the same skills, and the skill:// resources are unchanged.",
    "Built-in remote skills create-skill, share-plugin, add-to-marketplace, and add-user-to-marketplace are always listed by list_skills and in the skill index. Retrieve and follow the matching one with get_skill (or by executing its exact capability); do not invent a local copy.",
    appServers ? artifactBuildGuidance("get_skill") : "For an artifact or dashboard of Workflow results, call the direct MCP tool save_artifact_view and follow its prerequisites. It is a Cloud MCP tool, not a desktop-only RPC or a search_capabilities match. Its presence in the available tools confirms availability; an empty capability search does not establish a disabled feature flag. Do not substitute a local HTML file for an in-app artifact. Build the complete artifact in one shot without asking about Workflow internals, names, or runtime code. Live workflows use server-supplied input.runtime for current dates and caller timezone. Use one friendly name for the workflow and artifact; the user previews the draft and chooses Save to keep both on their dashboard. Only create an Automation when the user asks for a schedule.",
    "Skills teach how to perform work. Workflows are saved procedures discovered through search_capabilities and run through execute_capability. Author an ad hoc procedure with execute_capability_script; Workflow runs produce artifacts rendered by render_workflow_artifact, and Automations trigger Workflows. To keep a successful Code Mode result, save it as a Workflow inside the existing Plugin the member names (pass that pluginId); omit pluginId only for a private Workflow in their My Workflows Plugin. A Workflow inherits discovery and sharing from its Plugin and Marketplaces; never create a separate Workflow package or marketplace entry.",
    SLACK_DELIVERY_GUIDANCE,
    SLACK_UPLOAD_GUIDANCE,
    WORKFLOW_CONVERSATION_GUIDANCE,
    ARTIFACT_OPEN_GUIDANCE,
    "To add a public GitHub plugin to an organization marketplace, search for the marketplace list, GitHub plugin import preview, GitHub plugin marketplace import, and resolved marketplace detail capabilities. Preview first; do not recreate the plugin by hand. Before importing, confirm the target marketplace, selected skill/server keys, and who can use them; omitting selectedSkillKeys imports every supported skill. A marketplace repository (for example a Claude Cowork marketplace) lists each plugin in the preview: import one plugin per call with its folder URL (https://github.com/<owner>/<repo>/tree/<branch>/<plugin folder>). Importing the same plugin again from the same repository updates it in place (mode: updated, with updatedSkills and unchanged), so a migration can be re-run safely; skills and MCP servers deleted upstream since the last import are removed from the plugin and listed in removed, while components added by hand are kept. Do not choose one authentication type for every server: the import route resolves known presets and plugin declarations, and the request authType is only a fallback for unknown servers. Claude-specific connectors are mapped to what OpenWork already knows: each preview server reports mapsTo (a preset, or native Google Workspace / Microsoft 365) and reuse (the organization's existing connection it will use); tell the person it uses their existing <reuse.connectionName> connection instead of promising a new one. Servers skipped as native_connector are Claude-only; relay connecting that provider in OpenWork as the next step.",
    "After importing, retrieve the resolved marketplace detail and report each plugin's cloudReadiness. An import or plugin binding is not proof that an MCP connection is usable: relay needs_admin_setup or needs_signin as the next human action instead of claiming the connection is ready. Connectors from Claude/Cowork plugins are optional: their skills work immediately, and get_skill lists each optional connection with how to connect it.",
    "To remove an organization connection (the connector in OpenWork, never data in the connected service), act only on the user's explicit request: search for removing a connection; when requestMcpConnectionRemoval is returned, list connections with getMcpConnections, and if more than one could be the one the user means, ask which first. Call it once with that connection's exact name as expectedName. It removes nothing: give the person handoff.url and handoff.instructions to confirm in OpenWork, then list connections to check it is gone; never say it was removed before that. On connection_in_use, tell the user which plugins need it and send detachFromPlugins only if they agree. When requestMcpConnectionRemoval is not returned, or the result is forbidden, relay that an organization owner or admin removes it in the Connections dashboard.",
    "Do not invent OAuth-client, credential, or local-extension setup. Organization connections are managed in the OpenWork Cloud dashboard / Settings > Connect; when a connection or marketplace readiness state requires administrator setup or member sign-in, relay that exact action.",
    "External MCP matches include the provider-advertised argumentsSchema, schemaDigest, and invocation.argumentsField. Put an object matching argumentsSchema in execute_capability.body and copy schemaDigest into execute_capability.schemaDigest.",
    "OpenWork always attempts the downstream provider call even when local schema checks find a mismatch; schemaGuidance is advisory (returned as openwork/schemaGuidance alongside provider results): if the provider succeeded, accept the result and do not retry because of the warning; if it failed, use the warning to correct the arguments or search again.",
    "If the provider returns invalid_capability_arguments, correct the listed issues and retry once with changed arguments; never retry the same arguments unchanged. If it returns unknown_capability, call search_capabilities again before retrying.",
    "When the user explicitly asks to connect or reconnect a service, search for that service by name with intent connect. Ordinary capability searches must omit intent connect: blocked connection matches are informational and must not trigger sign-in cards or automatic status calls. Only propose authorization when an explicitly requested operation actually depends on that connection. Explicit connection searches render a card when the result identifies one connection. Do not execute the same status again when the search response includes connectionAction. For an explicit connection request without a card, execute that exact status match once. When execute_capability fails with needs_connection or connection_not_connected, execute that connection's status capability (mcp:<connectionId>:*) once for the same card. For member-owned OAuth connections in OpenWork desktop, ask the user to click Connect or Reconnect on the inline card; desktop handles authorization directly, so do not send them to Den. For other actions, name connectionStatus.connectionName and relay connectionStatus.action exactly in text, distinguishing the member's Your Connections page, the organization Connections dashboard, and the provider's own admin console. Probes are live: after the human fixes the connector, search again in the same task; otherwise do not retry unchanged or improvise workarounds through other tools.",
    "Successful postMarketplacesPlugins, postPluginsAccess, and postMarketplacesAccess calls return the ordinary operation response; report the verified outcome in text.",
  ].join("\n")
}

export const WORKFLOW_SAVE_INSTRUCTIONS = "When a repeatable task works, offer to save it as a Workflow under a short name; once the person agrees, save and reply \"Saved as <name>\" with its libraryUrl. Talk about workflows in plain words: never receipts, schemas, Plugins or modes."

const WORKFLOW_CONVERSATION_GUIDANCE = [
  "Saving a Workflow is the person's choice, made once, in plain words. After a procedure succeeds and looks reusable (a brief, a report, a check they will want again), ask one short question such as \"Want me to save this as Morning brief so you can run it again or schedule it?\" Suggest a 2-4 word name in sentence case. Do not save before they agree, and do not ask about the name, Plugin, inputs or schemas separately.",
  "When they agree, call saveWorkflow (omit pluginId unless they named a Plugin) and reply in one line: \"Saved as <name>.\" then the libraryUrl it returns, and that they can run, schedule or share it from there. Saving again under the same name updates that workflow; say \"Updated <name>.\" in that case.",
  "If saving fails with a recovery field, follow it without asking and tell the person only its userMessage. Never mention receipts, receiptId, retention, schemas, digests, live or adhoc mode, Plugins, capability names, code or JSON when talking about workflows; say workflow, run, schedule, share, Library.",
  "When the person asks for their workflows (\"what workflows do I have\", \"run my morning brief\"), search for workflows with their words plus the word workflow, list them by name with one line each, and run the one they name. If a run fails, say what failed in one plain sentence and the next step (for example: Gmail needs you to sign in again).",
].join(" ")

export const AGENT_MCP_GUIDANCE_URI = "openwork://agent/guidance.md"

export const AGENT_MCP_INSTRUCTIONS_MAX_CHARS = 4_096

function agentMcpInstructions(appServers: boolean, cloudCoding = false): string {
  return [
    `Read ${AGENT_MCP_GUIDANCE_URI} with resources/read before working; it contains the full connection, remote-session, import, and Workflow rules.`,
    "Search capabilities with 2-4 keyword variants; execute only exact returned names. Copy external argumentsSchema into body and schemaDigest into schemaDigest. Schema guidance is advisory; never repeat a successful provider call because of it.",
    "Only use intent connect for an explicit connect/reconnect request. Discovery must not trigger sign-in. Relay the connection's exact action; a downstream failure does not mean OpenWork needs reconnecting. Never invent credentials or claim setup is ready.",
    "Use list_skills/get_skill for authorized skills and follow the matching skill before creating or sharing one. update_skill publishes an immutable version.",
    appServers
      ? artifactBuildSummary("get_skill")
      : "For Workflow result views use save_artifact_view and follow its prerequisites; never substitute local HTML.",
    ...(cloudCoding ? [CLOUD_CODING_INSTRUCTIONS] : []),
    "Honor requests to work remotely by delegating the whole request with remote-session:create/send, then reading its receipt; do not perform that work here. Only schedule an Automation when asked.",
  ].join("\n")
}

export const AGENT_MCP_INSTRUCTIONS = agentMcpInstructions(true)
export const LEGACY_AGENT_MCP_INSTRUCTIONS = agentMcpInstructions(false)

const REMOTE_SESSION_STATUS_INSTRUCTIONS = "To follow remote sessions, call remote-session:status with all of their commandIds or Cloud sessionIds and waitMs instead of calling remote-session:read repeatedly; read only for the transcript or the full answer."

const REMOTE_SESSION_EVENT_INSTRUCTIONS = "After remote-session create or send, follow the result's note: when this chat is watched, end your turn; otherwise subscribe to its event where your client supports MCP Events, or use status with waitMs."

const SLACK_SEND_AS_BOT_INSTRUCTIONS = "For Slack self-notifications (DM me, notify me, also in Automations), use slack_send_as_bot with target me. Check slack_send_message for a separate send as the member. Offer allowed alternatives before refusing. Ask before switching sender. Verify delivery."

export const SLACK_SEND_AS_BOT_RICH_INSTRUCTIONS = "slack_send_as_bot can show components under its text (header, text, divider, context, fields, table, chart, image, buttons, choices). Use one only when it reads faster: a table for three or more like items, a chart for a trend over time, a share of a whole or a few categories compared (not for exact figures to copy, more than about 20 points or a single number), fields for a few facts about one thing, a context line for source and time, one link button for the next place to go, choices when their answer should start work in Slack. Short notes stay text, and the text must stand alone because notifications show only it."

export const MY_AGENT_INSTRUCTIONS = "To change what Your agent tells the user (\"also watch our Render bill\", \"never tell me about newsletters\": lines added to their brief), what it reads (\"also use Linear\", \"use my Granola for meeting context\": any connector they can use, by name in `sources`) or how often it checks, use putMeAgent; to explain why it was quiet or when it checks next, read the user's agent and its checks."

export const PERSONAL_AGENT_INSTRUCTIONS = "When the person asks for an agent of their own (\"make me an agent that watches #bugs and files issues every morning\"), do not propose an Automation. Where openwork_context lists agent.propose (OpenWork Desktop): call openwork_execute with id agent.propose and args { name, brief, routine: { name, instructions, schedule } }, where schedule is { kind: \"daily\", timezone, hour, minute }, { kind: \"weekly\", timezone, daysOfWeek: [1,2,3,4,5], hour, minute } with 0 for Sunday, or { kind: \"interval\", timezone, everyHours, daysOfWeek, startHour, endHour }, then say in one or two sentences what the agent will do and how often, and nothing about the card; the person starts it from the card. Elsewhere, make it in two steps: createPersonalAgent with body { name, brief }, and when it returns createPersonalAgentRoutine with path { id: the new agent's id } and body { name, instructions, schedule }. The brief is Markdown written from what they said. In agent.propose or createPersonalAgent, include never: [{ app, action }] for things the person said the agent must never do, and allow: [{ app, action }], with app an exact connector name, for things they said it may do without asking. Tools that change something ask the person first on a run unless already allowed. If the person cannot change the agent, use requestPersonalAgentChange to ask for the change. \"Run it now\" is runPersonalAgentNow with path { id: the agent's id }; follow that run with getAutomationRun using path { id: the returned run.id }, which starts with atr_, until its status is succeeded or failed, then give its result in one or two sentences. \"My agents\" is listPersonalAgents. Say agent and routine, never capability names or ids."

export function createAgentMcpServer(options: {
  appServers?: boolean
  cloudCoding?: boolean
  remoteSessionStatus?: boolean
  remoteSessionEvents?: boolean
  canSendSlackMessages?: boolean
  slackRichMessages?: boolean
  myAgent?: boolean
  personalAgents?: boolean
  personalDrive?: boolean
  harnessFeedbackInstructions?: string
  skillsExtension?: boolean
  nativeEvents?: boolean
  skills?: readonly RemoteSkillDescriptor[]
} = {}): McpServer {
  const listed = [agentMcpInstructions(options.appServers !== false, options.cloudCoding),
    ...(options.remoteSessionStatus ? [REMOTE_SESSION_STATUS_INSTRUCTIONS] : []),
    ...(options.remoteSessionStatus && options.remoteSessionEvents ? [REMOTE_SESSION_EVENT_INSTRUCTIONS] : []),
    ...(options.canSendSlackMessages ? [SLACK_SEND_AS_BOT_INSTRUCTIONS] : []),
    ...(options.canSendSlackMessages && options.slackRichMessages ? [SLACK_SEND_AS_BOT_RICH_INSTRUCTIONS] : []),
    ...(options.harnessFeedbackInstructions ? [options.harnessFeedbackInstructions] : []),
    ...(options.myAgent ? [MY_AGENT_INSTRUCTIONS] : []),
    ...(options.personalDrive ? ["For OpenWork My Drive, use usePersonalDrive. Show the approval link and request number, wait for the person, then retry the exact action with requestId."] : []),
    ...(options.personalAgents ? [PERSONAL_AGENT_INSTRUCTIONS] : [])].join("\n")
  const skillIndex = options.skills ? skillIndexInstructions(options.skills, AGENT_MCP_INSTRUCTIONS_MAX_CHARS - listed.length - 1) : ""
  const server = new McpServer({
    name: "openwork-den-api-agent",
    version: "1.0.0",
    title: "OpenWork Connect",
    description: "Discover and use your organization's authorized connections, skills, and Workflows; build artifacts and delegate work to OpenWork sessions.",
    websiteUrl: "https://openworklabs.com",
    icons: [{ src: "https://openworklabs.com/openwork-logo.svg", mimeType: "image/svg+xml", sizes: ["any"] }],
  }, {
    capabilities: {
      ...workflowArtifactAppServerCapabilities,
      ...(options.skillsExtension ? {
        extensions: { ...workflowArtifactAppServerCapabilities.extensions, [SKILLS_EXTENSION_ID]: {} },
      } : {}),
      ...(options.nativeEvents ? { events: {}, extensions: { ...workflowArtifactAppServerCapabilities.extensions, ...(options.skillsExtension ? { [SKILLS_EXTENSION_ID]: {} } : {}), "io.modelcontextprotocol/events": {} } } : {}),
      tools: { listChanged: true },
      resources: { listChanged: true },
    },
    instructions: skillIndex ? `${listed}\n${skillIndex}` : listed,
  })
  server.registerResource("agent-guidance", AGENT_MCP_GUIDANCE_URI, {
    title: "OpenWork agent guidance",
    description: "Full operating rules for connections, remote sessions, skills, artifacts, Workflows, and plugin imports. Read before using the gateway.",
    mimeType: "text/markdown",
  }, async () => ({
    contents: [{
      uri: AGENT_MCP_GUIDANCE_URI,
      mimeType: "text/markdown",
      text: [agentMcpDetailedInstructions(options.appServers !== false, options.cloudCoding), options.harnessFeedbackInstructions].filter(Boolean).join("\n"),
    }],
  }))
  return server
}
