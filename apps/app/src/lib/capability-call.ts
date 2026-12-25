import type { DynamicToolUIPart } from "ai"
import { t } from "@/i18n"

export type CapabilityCallSentence = {
  service: string | null
  present: string
  past: string
  failure?: string
}

const PAST_TENSE: Record<string, string> = {
  get ask() { return t("capability_verb.ask_past"); },
  get search() { return t("capability_verb.search_past"); },
  get find() { return t("capability_verb.find_past"); },
  get get() { return t("capability_verb.get_past"); },
  get fetch() { return t("capability_verb.fetch_past"); },
  get list() { return t("capability_verb.list_past"); },
  get read() { return t("capability_verb.read_past"); },
  get check() { return t("capability_verb.check_past"); },
  get prepare() { return t("capability_verb.prepare_past"); },
  get create() { return t("capability_verb.create_past"); },
  get add() { return t("capability_verb.add_past"); },
  get send() { return t("capability_verb.send_past"); },
  get update() { return t("capability_verb.update_past"); },
  get delete() { return t("capability_verb.delete_past"); },
  get remove() { return t("capability_verb.remove_past"); },
  get archive() { return t("capability_verb.archive_past"); },
  get activate() { return t("capability_verb.activate_past"); },
  get deactivate() { return t("capability_verb.deactivate_past"); },
  get pause() { return t("capability_verb.pause_past"); },
  get resume() { return t("capability_verb.resume_past"); },
  get cancel() { return t("capability_verb.cancel_past"); },
  get share() { return t("capability_verb.share_past"); },
  get unshare() { return t("capability_verb.unshare_past"); },
  get duplicate() { return t("capability_verb.duplicate_past"); },
  get remember() { return t("capability_verb.remember_past"); },
  get request() { return t("capability_verb.request_past"); },
  get execute() { return t("capability_verb.execute_past"); },
  get run() { return t("capability_verb.run_past"); },
  get open() { return t("capability_verb.open_past"); },
  get query() { return t("capability_verb.query_past"); },
}

const BASE_VERB: Record<string, string> = {
  get ask() { return t("capability_verb.ask_base"); },
  get search() { return t("capability_verb.search_base"); },
  get find() { return t("capability_verb.find_base"); },
  get get() { return t("capability_verb.get_base"); },
  get fetch() { return t("capability_verb.fetch_base"); },
  get list() { return t("capability_verb.list_base"); },
  get read() { return t("capability_verb.read_base"); },
  get check() { return t("capability_verb.check_base"); },
  get prepare() { return t("capability_verb.prepare_base"); },
  get create() { return t("capability_verb.create_base"); },
  get add() { return t("capability_verb.add_base"); },
  get send() { return t("capability_verb.send_base"); },
  get update() { return t("capability_verb.update_base"); },
  get delete() { return t("capability_verb.delete_base"); },
  get remove() { return t("capability_verb.remove_base"); },
  get archive() { return t("capability_verb.archive_base"); },
  get activate() { return t("capability_verb.activate_base"); },
  get deactivate() { return t("capability_verb.deactivate_base"); },
  get pause() { return t("capability_verb.pause_base"); },
  get resume() { return t("capability_verb.resume_base"); },
  get cancel() { return t("capability_verb.cancel_base"); },
  get share() { return t("capability_verb.share_base"); },
  get unshare() { return t("capability_verb.unshare_base"); },
  get duplicate() { return t("capability_verb.duplicate_base"); },
  get remember() { return t("capability_verb.remember_base"); },
  get request() { return t("capability_verb.request_base"); },
  get execute() { return t("capability_verb.execute_base"); },
  get run() { return t("capability_verb.run_base"); },
  get open() { return t("capability_verb.open_base"); },
  get query() { return t("capability_verb.query_base"); },
}

const PRESENT_TENSE: Record<string, string> = {
  get ask() { return t("capability_verb.ask_present"); },
  get search() { return t("capability_verb.search_present"); },
  get find() { return t("capability_verb.find_present"); },
  get get() { return t("capability_verb.get_present"); },
  get fetch() { return t("capability_verb.fetch_present"); },
  get list() { return t("capability_verb.list_present"); },
  get read() { return t("capability_verb.read_present"); },
  get check() { return t("capability_verb.check_present"); },
  get prepare() { return t("capability_verb.prepare_present"); },
  get create() { return t("capability_verb.create_present"); },
  get add() { return t("capability_verb.add_present"); },
  get send() { return t("capability_verb.send_present"); },
  get update() { return t("capability_verb.update_present"); },
  get delete() { return t("capability_verb.delete_present"); },
  get remove() { return t("capability_verb.remove_present"); },
  get archive() { return t("capability_verb.archive_present"); },
  get activate() { return t("capability_verb.activate_present"); },
  get deactivate() { return t("capability_verb.deactivate_present"); },
  get pause() { return t("capability_verb.pause_present"); },
  get resume() { return t("capability_verb.resume_present"); },
  get cancel() { return t("capability_verb.cancel_present"); },
  get share() { return t("capability_verb.share_present"); },
  get unshare() { return t("capability_verb.unshare_present"); },
  get duplicate() { return t("capability_verb.duplicate_present"); },
  get remember() { return t("capability_verb.remember_present"); },
  get request() { return t("capability_verb.request_present"); },
  get execute() { return t("capability_verb.execute_present"); },
  get run() { return t("capability_verb.run_present"); },
  get open() { return t("capability_verb.open_present"); },
  get query() { return t("capability_verb.query_present"); },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseRecord(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value
  if (typeof value !== "string") return null
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

const BRAND_WORDS: Record<string, string> = { openwork: "OpenWork", github: "GitHub", gitlab: "GitLab", hubspot: "HubSpot" }

function titleCase(slug: string): string {
  return slug
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => BRAND_WORDS[word.toLowerCase()] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
}

export function serviceNameFromSlug(slug: string): string {
  const cleaned = slug.replace(/^openwork-direct-/i, "").replace(/-[0-9a-f]{6}$/i, "")
  return titleCase(cleaned || slug)
}

function normalizeAction(action: string, serviceSlug: string): string {
  const serviceWords = new Set(serviceSlug.toLowerCase().split(/[-_.\s]+/))
  const words = action.split(/[-_.\s]+/).filter(Boolean)
  const withoutService = words.filter((word) => !serviceWords.has(word.toLowerCase()))
  const kept = withoutService.length > 0 ? withoutService : words
  const verbIndex = kept.findIndex((word) => PAST_TENSE[word.toLowerCase()] !== undefined)
  if (verbIndex > 0) kept.unshift(...kept.splice(verbIndex, 1))
  return kept.join("_")
}

function baseVerbPhrase(action: string): string {
  const [verb = "", ...rest] = humanize(action).toLowerCase().split(" ")
  return [BASE_VERB[verb] ?? verb, ...rest].join(" ")
}

function humanize(slug: string): string {
  return slug.split(/[-_.\s]+/).filter(Boolean).join(" ")
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function extractQuery(input: unknown, max = 80): string | null {
  if (!isRecord(input)) return null
  const direct = input.query ?? input.q ?? input.search ?? input.prompt
  if (typeof direct === "string" && direct.trim()) return truncate(direct.trim(), max)
  const args = parseRecord(input.arguments)
  for (const body of [args, parseRecord(args?.body), parseRecord(input.body)]) {
    const nested = body?.query ?? body?.q ?? body?.search ?? body?.prompt ?? body?.question ?? body?.message ?? body?.text
    if (typeof nested === "string" && nested.trim()) return truncate(nested.trim(), max)
  }
  return null
}

export function getCapabilityCallQuote(part: DynamicToolUIPart): string | null {
  return extractQuery(part.input, 280)
}

function splitCapabilityName(name: string): { service: string; action: string } | null {
  const separator = name.includes(".") ? "." : name.includes("/") ? "/" : null
  if (!separator) return null
  const index = name.indexOf(separator)
  const service = name.slice(0, index)
  const action = name.slice(index + 1)
  if (!service || !action) return null
  return { service: serviceNameFromSlug(service), action }
}

function verbPhrase(action: string, tense: "present" | "past"): string {
  const words = action.split(/[-_.\s]+/).filter(Boolean)
  const first = words[0]?.toLowerCase()
  const mapped = first ? (tense === "past" ? PAST_TENSE[first] : PRESENT_TENSE[first]) : undefined
  if (mapped) {
    return [mapped, ...words.slice(1)].join(" ")
  }
  const name = humanize(action)
  return tense === "past" ? t("app.used_tool", { name }) : t("app.using_tool", { name })
}

function skillReference(part: DynamicToolUIPart): string | null {
  const input = parseRecord(part.input)
  const asked = typeof input?.name === "string" ? input.name.trim() : ""
  if (asked && !asked.includes(":")) return asked
  const raw = "output" in part ? part.output : undefined
  const output = parseRecord(raw)
  if (typeof output?.name === "string" && output.name.trim()) return output.name.trim()
  const frontmatter = typeof raw === "string" ? /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] : undefined
  const name = frontmatter ? /^name:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim() ?? "" : ""
  return (asked.startsWith("plugin:") ? name.replace(/-[a-z0-9]{8}$/, "") : name) || null
}

function plainSkillName(name: string): string {
  return name.replace(/-(?=[a-z0-9]*\d)[a-z0-9]{8}$/, "")
}

function sentence(service: string | null, present: string, past: string, failure: string): CapabilityCallSentence {
  return { service, present, past, failure }
}

function engineToolSentence(action: string, input: Record<string, unknown> | null): CapabilityCallSentence {
  const server = typeof input?.server === "string" && input.server.trim() ? serviceNameFromSlug(input.server.trim()) : null
  if (action === "read_mcp_resource") {
    const uri = typeof input?.uri === "string" ? input.uri : ""
    if (uri === "skill://index.json") {
      return sentence(null, t("app.looking_through_your_skills"), t("app.looked_through_your_skills"), t("app.couldnt_look_through_your_skills"))
    }
    const skill = /^skill:\/\/([^/]+)\/SKILL\.md$/.exec(uri)?.[1]
    if (skill) {
      const target = t("app.your_skill", { plain_skill_name: plainSkillName(skill) })
      return sentence(null, t("app.using", { target }), t("app.used", { target }), t("app.couldnt_use", { target }))
    }
    const from = server ? ` ${t("app.from", { server })}` : ""
    return sentence(server, t("app.reading_a_document", { from }), t("app.read_a_document", { from }), t("app.couldnt_read_a_document", { from }))
  }
  if (action === "list_mcp_resources") {
    const from = server ? ` ${t("app.from", { server })}` : ""
    return sentence(server, t("app.listing_available_documents", { from }), t("app.listed_available_documents", { from }), t("app.couldnt_list_documents", { from }))
  }
  if (action === "models") return sentence(null, t("app.looking_up_models"), t("app.looked_up_models"), t("app.couldnt_look_up_models"))
  if (action === "session_rename") {
    const title = typeof input?.title === "string" && input.title.trim() ? ` ${t("app.to", { truncate: truncate(input.title.trim(), 60) })}` : ""
    return sentence(null, t("app.renaming_this_chat", { title }), t("app.renamed_this_chat", { title }), t("app.couldnt_rename_this_chat"))
  }
  if (action === "session_move") {
    const folder = typeof input?.directory === "string" ? input.directory.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) : undefined
    const to = folder ? ` ${t("app.to_2", { folder })}` : ""
    return sentence(null, t("app.moving_this_chat", { to }), t("app.moved_this_chat", { to }), t("app.couldnt_move_this_chat"))
  }
  return sentence(null, verbPhrase(action, "present"), verbPhrase(action, "past"), t("app.couldnt_do", { phrase: baseVerbPhrase(action) }))
}

const CONNECT_TOOL_PREFIX = "openwork-cloud_"

const ARTIFACT_CALL = /^(?:openwork-cloud_)?(prepare|create|update|read)_app$/

export function isOpenWorkAgentTool(toolName: string): boolean {
  return ARTIFACT_CALL.test(toolName) || /^(?:openwork-cloud_)?(?:search_capabilities|execute_capability)$/.test(toolName)
}

export function getArtifactCallSentence(part: DynamicToolUIPart, knownTitle?: string | null): CapabilityCallSentence | null {
  const action = ARTIFACT_CALL.exec(part.toolName)?.[1]
  if (!action) return null
  const title = parseRecord(part.input)?.title
  const name = (typeof title === "string" ? title.trim() : "") || knownTitle?.trim()
  const target = name ? `“${truncate(name, 80)}”` : t("app.an_artifact")
  if (action === "prepare") return sentence(null, t("app.artifact_prepare_present", { target }), t("app.artifact_prepare_past", { target }), t("app.artifact_prepare_failure", { target }))
  if (action === "create") return sentence(null, t("app.artifact_create_present", { target }), t("app.artifact_create_past", { target }), t("app.artifact_create_failure", { target }))
  if (action === "update") return sentence(null, t("app.artifact_update_present", { target }), t("app.artifact_update_past", { target }), t("app.artifact_update_failure", { target }))
  return sentence(null, t("app.artifact_read_present", { target }), t("app.artifact_read_past", { target }), t("app.artifact_read_failure", { target }))
}

export const CONNECT_STATUS_TOOL = `${CONNECT_TOOL_PREFIX}connection_status`

const CONNECT_OWN_TOOLS = new Set([
  "search_capabilities",
  "execute_capability",
  "execute_capability_script",
  "list_skills",
  "get_skill",
  "create_skill",
  "update_skill",
  "prepare_app",
  "create_app",
  "update_app",
  "read_app",
  "connection_status",
  "connection_action",
  "render_workflow_artifact",
  "read_artifact_view",
  "save_artifact_view",
  "activate_artifact_view_revision",
  "retire_artifact_view",
])

export function connectActionToolName(toolName: string): string | null {
  if (!toolName.startsWith(CONNECT_TOOL_PREFIX)) return null
  const action = toolName.slice(CONNECT_TOOL_PREFIX.length)
  return !action || CONNECT_OWN_TOOLS.has(action) || action.startsWith("run_artifact_") ? null : action
}

export function connectToolNamespace(connectionName: string): string {
  const namespace = connectionName.toLowerCase().replace(/[^a-z0-9_]+/g, "_")
  if (!namespace) return "_"
  return /^[a-z_]/.test(namespace) ? namespace : `_${namespace}`
}

export function connectActionForConnection(action: string, connectionName: string): string | null {
  const namespace = connectToolNamespace(connectionName)
  if (!action.startsWith(`${namespace}_`)) return null
  return action.slice(namespace.length + 1).replace(/^\d+_(?=.)/, "") || null
}

export function connectRemoteSessionAction(toolName: string): string | null {
  return /^openwork-cloud_remote-session_([a-z]+)$/.exec(toolName)?.[1] ?? null
}

export function connectDenOperation(toolName: string): string | null {
  return /^openwork-cloud_den_([A-Za-z0-9]+)$/.exec(toolName)?.[1] ?? null
}

function operationParts(name: string): { verb: string | undefined; rest: string[]; service: string | null } {
  const words = name.split(/(?=[A-Z])|[-_.\s]+/).filter(Boolean)
  let rest = words.slice(1)
  if (/^capabilit(y|ies)$/i.test(rest[0] ?? "")) rest = rest.slice(1)
  const service = /^GoogleWorkspace/.test(rest.join("")) ? "Google Workspace"
    : /^Microsoft365/.test(rest.join("")) ? "Microsoft 365" : null
  if (service) rest = rest.slice(service === "Google Workspace" ? 2 : 1)
  return { verb: words[0]?.toLowerCase(), rest, service }
}

const HTTP_VERBS: Record<string, string> = { post: "create", put: "update", patch: "update" }

function operationAction(name: string): string {
  if (!/^[a-z]+[A-Z]/.test(name) || /[-_.\s]/.test(name)) return name
  const { verb, rest } = operationParts(name)
  return [verb ? HTTP_VERBS[verb] ?? verb : "", ...rest].filter(Boolean).join("_").toLowerCase() || name
}

function searchPhrase(verb: string, service: string, quoted: string): string {
  return quoted ? t("app.search_service_for", { verb, service, quoted }) : t("app.search_service", { verb, service })
}

export function searchPhraseWithoutService(text: string, service: string): string {
  for (const verb of [t("capability_verb.search_past"), t("capability_verb.search_present")]) {
    const named = searchPhrase(verb, service, " ")
    if (text.startsWith(named)) return `${t("app.search_for", { verb, quoted: " " })}${text.slice(named.length)}`
  }
  return text
}

export function isServiceSearch(past: string, service: string): boolean {
  return past === searchPhrase(t("capability_verb.search_past"), service, "")
}

function connectionActionSentence(rawAction: string, service: string | null, quoted: string): CapabilityCallSentence {
  const action = normalizeAction(rawAction, service ?? "")
  if (service && /^(?:search|find|query)(?:_|$)/i.test(action)) {
    const verb = action.split("_")[0]!.toLowerCase()
    return {
      service,
      present: searchPhrase(PRESENT_TENSE[verb] ?? verb, service, quoted),
      past: searchPhrase(PAST_TENSE[verb] ?? verb, service, quoted),
      failure: t("app.couldnt_do_in", { verb: BASE_VERB[verb] ?? verb, service }),
    }
  }
  const suffix = quoted ? `:${quoted}` : ""
  const tail = service ? ` · ${service}` : ""
  return {
    service,
    present: `${verbPhrase(action, "present")}${tail}${suffix}`,
    past: `${verbPhrase(action, "past")}${tail}${suffix}`,
    ...(service ? { failure: t("app.couldnt_do", { phrase: `${baseVerbPhrase(action)}${tail}` }) } : {}),
  }
}

export function getConnectionStatusProbeId(part: DynamicToolUIPart): string | null {
  if (part.toolName !== "openwork_execute_capability" && part.toolName !== "openwork-cloud_execute_capability") return null
  const input = parseRecord(part.input)
  return typeof input?.name === "string" ? /^mcp:([^:\s]+):\*$/.exec(input.name)?.[1] ?? null : null
}

export function getCapabilityCallSentence(
  part: DynamicToolUIPart,
  options?: { includeQuery?: boolean; connectionName?: string | null },
): CapabilityCallSentence {
  const toolName = part.toolName
  const artifact = getArtifactCallSentence(part)
  if (artifact) return artifact
  if (toolName === "browser_observe") return sentence(null, t("app.reading_the_page"), t("app.read_the_page"), t("app.couldnt_read_the_page"))
  if (toolName === "browser_click") return sentence(null, t("app.selecting_an_item"), t("app.selected_an_item"), t("app.couldnt_select_an_item"))
  if (toolName === "browser_scroll") return sentence(null, t("app.scrolling_the_page"), t("app.scrolled_the_page"), t("app.couldnt_scroll_the_page"))
  if (toolName === "browser_open") return sentence(null, t("app.opening_a_page"), t("app.opened_a_page"), t("app.couldnt_open_a_page"))
  if (toolName === "browser_extract") return sentence(null, t("app.reading_the_page"), t("app.read_the_page"), t("app.couldnt_read_the_page"))
  if (toolName === "browser_act") return sentence(null, t("app.working_on_the_page"), t("app.worked_on_the_page"), t("app.couldnt_work_on_the_page"))
  if (toolName === "browser_tabs") return sentence(null, t("app.checking_browser_tabs"), t("app.checked_browser_tabs"), t("app.couldnt_check_browser_tabs"))
  if (toolName === "browser_handoff") return sentence(null, t("app.handing_the_browser_to_you"), t("app.handed_the_browser_to_you"), t("app.couldnt_hand_over_the_browser"))
  if (toolName === "computer_run") {
    const browser = parseRecord(part.input)?.surface === "browser"
    return browser
      ? sentence(null, t("agents.status_browser"), t("app.used_the_browser"), t("app.couldnt_use_the_browser"))
      : sentence(null, t("app.using_the_computer"), t("app.used_the_computer"), t("app.couldnt_use_the_computer"))
  }
  if (toolName === "computer_script") return sentence(null, t("app.using_the_computer"), t("app.used_the_computer"), t("app.couldnt_use_the_computer"))
  if (toolName === "runs_on") return sentence(null, t("app.switching_computers"), t("app.switched_computers"), t("app.couldnt_switch_computers"))
  if (toolName === "question" || toolName === "ask_without_waiting") return sentence(null, t("app.asking_a_question"), t("common.asked_a_question"), t("app.couldnt_ask_a_question"))
  if (toolName === "openwork_gmail_draft" || toolName === "openwork_outlook_draft") {
    const service = toolName === "openwork_gmail_draft" ? "Gmail" : "Outlook"
    return { service, present: t("app.drafting_an_email_in", { service }), past: t("app.drafted_an_email_in", { service }), failure: t("app.couldnt_draft_an_email_in", { service }) }
  }
  if (toolName === "use_private_values") {
    return sentence(null, t("common.using_private_values"), t("common.used_private_values"), t("app.couldnt_use_private_values"))
  }
  if (toolName === "openwork_drive_upload") {
    const input = parseRecord(part.input)
    const name = typeof input?.path === "string" ? input.path.split(/[\\/]/).filter(Boolean).at(-1) : null
    const file = name ? `“${name}”` : t("text_activity.object_file")
    return {
      service: "Google Drive",
      present: t("app.uploading_to_google_drive", { file }),
      past: t("app.uploaded_to_google_drive", { file }),
      failure: t("app.couldnt_upload_to_google_drive", { file }),
    }
  }
  if (toolName === "openwork_slack_upload") {
    const input = parseRecord(part.input)
    const names = Array.isArray(input?.paths)
      ? input.paths.map((path: unknown) => typeof path === "string" ? path.split(/[\\/]/).at(-1)?.trim() : null)
      : []
    const files = names.length > 0 && names.every(Boolean)
      ? names.length === 1 ? names[0] : t("common.files", { total: names.length })
      : t("app.some_files")
    return {
      service: "Slack",
      present: t("app.uploading_to_slack", { files: String(files) }),
      past: t("app.uploaded_to_slack", { files: String(files) }),
      failure: t("app.couldnt_upload_to_slack", { files: String(files) }),
    }
  }
  if (getConnectionStatusProbeId(part) || toolName === CONNECT_STATUS_TOOL) {
    const service = options?.connectionName?.trim() || null
    const target = service ? t("app.connection", { service }) : t("app.a_connection")
    return {
      service,
      present: t("app.checking", { target }),
      past: t("app.checked", { target }),
      failure: t("app.couldnt_check", { target }),
    }
  }
  if (toolName.endsWith("_get_skill")) {
    const name = skillReference(part)
    const target = name ? t("app.your_skill_2", { name }) : t("app.a_skill")
    return {
      service: null,
      present: t("app.using", { target }),
      past: t("app.used", { target }),
      failure: t("app.couldnt_use", { target }),
    }
  }

  if (toolName === "request_agent_connector_access") {
    return { service: null, present: t("app.asking_you_for_access"), past: t("app.asked_you_for_access"), failure: t("app.couldnt_ask_you_for_access") }
  }
  if (toolName === "bash") {
    return { service: t("composer.computer_type_desktop"), present: t("app.running_a_command_computer"), past: t("app.ran_a_command_computer"), failure: t("app.couldnt_run_command_computer") }
  }
  if (toolName === "look") {
    return { service: t("composer.computer_type_desktop"), present: t("app.checking_files_computer"), past: t("app.checked_files_computer"), failure: t("app.couldnt_check_files_computer") }
  }

  if (toolName.endsWith("_list_skills")) {
    return { service: null, present: t("app.looking_through_your_skills_2"), past: t("app.looked_through_your_skills") }
  }

  if (toolName === "search") {
    return {
      service: null,
      present: t("app.checking_which_tools_are_available"),
      past: t("app.checked_which_tools_are_available"),
      failure: t("app.couldnt_check_which_tools_are_available"),
    }
  }

  const query = options?.includeQuery === false ? null : extractQuery(part.input)
  const quoted = query ? ` “${query}”` : ""

  if (toolName === "cloud_connector_act" && part.state === "output-error") {
    const error = part.errorText.toLowerCase()
    const failure = error.includes("could not confirm whether the connected account changed") ? t("app.connector_outcome_unknown_check_the_account")
      : error.includes("user rejected this tool call") ? t("app.connector_action_denied_no_changes_made")
      : error.includes("organization blocked") ? t("app.connector_action_blocked_by_your_organization")
      : error.includes("separate approval") ? t("app.connector_action_needs_separate_approval")
      : error.includes("do not have access") ? t("app.connector_action_unavailable_to_your_account") : t("app.couldnt_run_the_connector_action")
    return sentence(null, t("app.running_a_connector_action"), t("app.ran_a_connector_action"), failure)
  }

  if (toolName.endsWith("search_capabilities") || toolName === "cloud_connector_search") {
    return {
      service: null,
      present: (quoted ? t("app.searching_your_connections_for", { quoted }) : t("app.searching_your_connections")),
      past: (quoted ? t("app.searched_your_connections_for", { quoted }) : t("app.searched_your_connections")),
      failure: t("app.couldnt_search_your_connections"),
    }
  }

  if (toolName.endsWith("execute_capability_script")) {
    return {
      service: "OpenWork Cloud",
      present: t("app.running_a_script_on_openwork_cloud"),
      past: t("app.ran_a_script_on_openwork_cloud"),
      failure: t("app.script_on_openwork_cloud_failed"),
    }
  }

  const denOperation = connectDenOperation(toolName)
  if (toolName.endsWith("execute_capability") || denOperation || toolName === "cloud_connector_read" || toolName === "cloud_connector_act") {
    const name = denOperation ?? (isRecord(part.input) && typeof part.input.name === "string" ? part.input.name : null)
    if (name && /(?:^|:)getOrg$/.test(name)) {
      return {
        service: null,
        present: t("app.looking_up_people_in_your_organization"),
        past: t("app.looked_up_people_in_your_organization"),
        failure: t("app.couldnt_look_up_people_in_your_organization"),
      }
    }
    const split = name && !/^(?:mcp|native|plugin|skill):/.test(name) ? splitCapabilityName(name) : null
    if (split) {
      const suffix = quoted ? `:${quoted}` : ""
      return {
        service: split.service,
        present: `${verbPhrase(split.action, "present")} · ${split.service}${suffix}`,
        past: `${verbPhrase(split.action, "past")} · ${split.service}${suffix}`,
        failure: t("app.couldnt_do", { phrase: `${baseVerbPhrase(split.action)} · ${split.service}` }),
      }
    }

    const rawAction = name ? /^mcp:[^:]+:([^:]+)$/.exec(name)?.[1] : null
    if (rawAction && rawAction !== "*") return connectionActionSentence(rawAction, options?.connectionName?.trim() || null, quoted)

    if (name?.startsWith("plugin:")) {
      const output = parseRecord("output" in part ? part.output : undefined)
      const kind = output?.kind === "workflow" ? "workflow" : output?.kind === "skill" ? "skill" : "plugin"
      const pluginName = typeof output?.plugin === "string" ? output.plugin.trim() : ""
      const label = pluginName ? (kind === "workflow" ? t("app.workflow_named", { name: pluginName }) : kind === "skill" ? t("app.skill_named", { name: pluginName }) : t("app.plugin_named", { name: pluginName })) : kind === "workflow" ? t("app.a_workflow_action") : kind === "skill" ? t("app.a_skill_action") : t("app.a_plugin_action")
      return sentence(pluginName || null, t("app.using_2", { label }), t("app.used_2", { label }), t("app.couldnt_use_2", { label }))
    }

    if (name) {
      const { verb: first, rest, service: nativeService } = operationParts(name.replace(/^native:[^:]+:/, ""))
      const verbPast = first ? PAST_TENSE[first] : undefined
      const verbPresent = first ? PRESENT_TENSE[first] : undefined
      if (verbPast && verbPresent && rest.length > 0) {
        const phrase = rest.join(" ").toLowerCase()
        const suffix = nativeService ? ` · ${nativeService}` : ""
        return {
          service: nativeService,
          present: `${verbPresent} ${phrase}${suffix}`,
          past: `${verbPast} ${phrase}${suffix}`,
          failure: t("app.couldnt_do", { phrase: `${first ? BASE_VERB[first] ?? first : ""} ${phrase}${suffix}`.trim() }),
        }
      }
    }

    return {
      service: null,
      present: (quoted ? t("app.running_an_action_for", { quoted }) : t("app.running_an_action")),
      past: (quoted ? t("app.ran_an_action_for", { quoted }) : t("app.ran_an_action")),
      failure: t("app.couldnt_run_the_action"),
    }
  }

  const connectAction = connectActionToolName(toolName)
  const connection = options?.connectionName?.trim()
  const ownAction = connectAction && connection ? connectActionForConnection(connectAction, connection) : null
  if (ownAction) return connectionActionSentence(operationAction(ownAction), connection ?? null, quoted)

  if (toolName.startsWith("opencode_")) {
    return engineToolSentence(toolName.slice("opencode_".length), parseRecord(part.input))
  }

  const underscore = toolName.indexOf("_")
  if (underscore > 0) {
    const serviceSlug = toolName.slice(0, underscore)
    const service = serviceNameFromSlug(serviceSlug)
    const action = normalizeAction(toolName.slice(underscore + 1), serviceSlug)
    if (/^(?:search|find|query)(?:_|$)/i.test(action)) {
      const verb = action.split("_")[0]!.toLowerCase()
      return {
        service,
        present: searchPhrase(PRESENT_TENSE[verb] ?? verb, service, quoted),
        past: searchPhrase(PAST_TENSE[verb] ?? verb, service, quoted),
        failure: t("app.couldnt_do_in", { verb: BASE_VERB[verb] ?? verb, service }),
      }
    }
    const suffix = quoted ? `:${quoted}` : ""
    return {
      service,
      present: `${verbPhrase(action, "present")} · ${service}${suffix}`,
      past: `${verbPhrase(action, "past")} · ${service}${suffix}`,
      failure: t("app.couldnt_do", { phrase: `${baseVerbPhrase(action)} · ${service}` }),
    }
  }

  const suffix = quoted ? `:${quoted}` : ""
  return {
    service: null,
    present: `${verbPhrase(toolName, "present")}${suffix}`,
    past: `${verbPhrase(toolName, "past")}${suffix}`,
  }
}

