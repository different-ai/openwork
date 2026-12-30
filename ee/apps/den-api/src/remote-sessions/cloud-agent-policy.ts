export type CloudAgentToolPolicy = {
  exposure: "shared" | "covered" | "excluded"
  effect?: "read" | "write"
  coveredBy?: string[]
  reason: string
}

const remoteSessionReason = "Cloud chats can select a Computer for tool calls but do not control separate sessions."
const skillReason = "Cloud chats use their own Library tools to list and read skills."
const skillTools = ["cloud_skill_list", "cloud_skill_get"]
const connectionActionReason = "This tool is only called by the connection action card."
const legacyViewReason = "This tool manages legacy Workflow views, not artifacts built in Cloud chats."

export const CLOUD_AGENT_TOOL_POLICY: Record<string, CloudAgentToolPolicy> = {
  search_capabilities: { exposure: "shared", effect: "read", reason: "Search finds artifact launch tools; connected accounts use the Cloud connector tools." },
  prepare_app: { exposure: "shared", effect: "read", reason: "Prepare a starter for building an artifact." },
  read_app: { exposure: "shared", effect: "read", reason: "Read an artifact's source before editing." },
  execute_capability: { exposure: "shared", effect: "read", reason: "Artifact launches only in this release; connected accounts use the Cloud connector tools." },
  create_app: { exposure: "shared", effect: "write", reason: "Create a private artifact from a chat." },
  update_app: { exposure: "shared", effect: "write", reason: "Save a new revision of an artifact from a chat." },
  list_skills: { exposure: "covered", coveredBy: skillTools, reason: skillReason },
  get_skill: { exposure: "covered", coveredBy: skillTools, reason: skillReason },
  create_skill: { exposure: "shared", effect: "write", reason: "Save a private Library skill in a new plugin after approval." },
  update_skill: { exposure: "shared", effect: "write", reason: "Publish a new version of a skill you can edit after approval." },
  execute_capability_script: { exposure: "excluded", reason: "Cloud chats do not run capability scripts that compose multiple actions." },
  harness_feedback: { exposure: "excluded", reason: "Reporting harness problems is outside the artifact tool bridge." },
  agent_remember: { exposure: "excluded", reason: "Saving personal agent state requires an active personal agent run." },
  agent_note_progress: { exposure: "excluded", reason: "Saving personal agent state requires an active personal agent run." },
  agent_update_self: { exposure: "excluded", reason: "Saving personal agent state requires an active personal agent run." },
  request_agent_connector_access: { exposure: "excluded", reason: "Requesting access on behalf of a personal agent requires that agent's run." },
  request_check: { exposure: "excluded", reason: "Extra background checks belong to the personal agent schedule." },
  list_mcp_events: { exposure: "excluded", reason: "This tool finds events for the hosted-thread watch system, which the Cloud chat bridge does not expose." },
  list_mcp_event_subscriptions: { exposure: "excluded", reason: "This tool lists watches bound to a hosted MCP thread, not a Cloud chat." },
  subscribe_mcp_event: { exposure: "excluded", reason: "This tool schedules follow-up turns in a hosted MCP thread, not a Cloud chat." },
  unsubscribe_mcp_event: { exposure: "excluded", reason: "This tool stops watches bound to a hosted MCP thread, not a Cloud chat." },
  connection_action: { exposure: "excluded", reason: connectionActionReason },
  connection_action_intent: { exposure: "excluded", reason: connectionActionReason },
  read_app_data: { exposure: "excluded", reason: "Reading stored artifact rows directly from the chat is not enabled in this release." },
  write_app_data: { exposure: "excluded", reason: "Changing stored artifact rows directly from the chat is not enabled in this release." },
  remote_session_targets: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_stop: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_create: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_send: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_read: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_status: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_answer: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_attach: { exposure: "excluded", reason: remoteSessionReason },
  remote_session_list: { exposure: "excluded", reason: remoteSessionReason },
  render_workflow_artifact: { exposure: "excluded", reason: "This tool renders retained Workflow results rather than launching a built artifact." },
  read_artifact_view: { exposure: "excluded", reason: legacyViewReason },
  save_artifact_view: { exposure: "excluded", reason: legacyViewReason },
  activate_artifact_view_revision: { exposure: "excluded", reason: legacyViewReason },
  retire_artifact_view: { exposure: "excluded", reason: legacyViewReason },
  "render_artifact_*": { exposure: "excluded", reason: "This tool is generated for a saved Workflow view and renders its retained data." },
  "preview_artifact_*": { exposure: "excluded", reason: "This tool is generated for a saved Workflow view to preview its draft revision." },
  "run_artifact_*": { exposure: "excluded", reason: "This tool is generated for a live Workflow view and runs its Workflow." },
}

export function classifyCloudAgentTool(name: string): CloudAgentToolPolicy {
  const direct = Object.hasOwn(CLOUD_AGENT_TOOL_POLICY, name) ? CLOUD_AGENT_TOOL_POLICY[name] : undefined
  if (direct) return direct
  const generated = /^(render|preview|run)_artifact_arv_[0-7][0-9a-hjkmnp-tv-z]{25}$/.exec(name)
  const family = generated && CLOUD_AGENT_TOOL_POLICY[`${generated[1]}_artifact_*`]
  return family || { exposure: "excluded", reason: "unclassified" }
}
