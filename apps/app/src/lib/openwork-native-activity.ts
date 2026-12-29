import type { DynamicToolUIPart } from "ai"

import { parseRecord, type CapabilityCallSentence } from "./capability-call"
import { t } from "@/i18n"

export const OPENWORK_NATIVE_TOOL = /^openwork_(context|query|execute)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown, max = 60): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function label(value: unknown): string | null {
  const candidate = text(value)
  return candidate && !/^[a-z]{2,8}_[A-Za-z0-9-]{6,}$/.test(candidate) ? candidate : null
}

function resultRecord(part: DynamicToolUIPart): Record<string, unknown> | null {
  if (part.state !== "output-available") return null
  const output: unknown = part.output
  if (Array.isArray(output)) {
    return parseRecord(output.flatMap((item) => isRecord(item) && typeof item.text === "string" ? [item.text] : []).join(""))
  }
  const record = parseRecord(output)
  if (record && isRecord(record.result)) return record.result
  return record
}

export function openWorkNativeFailure(part: DynamicToolUIPart): string | null {
  if (!OPENWORK_NATIVE_TOOL.test(part.toolName)) return null
  const result = resultRecord(part)
  if (result?.ok !== false) return null
  return text(result.error, 140) ?? t("app.openwork_could_not_complete_this")
}

function quoted(value: string | null, prefix = " ") {
  return value ? `${prefix}“${value}”` : ""
}

function sentence(present: string, past: string, failure: string): CapabilityCallSentence {
  return { service: null, present, past, failure }
}

export function openWorkNativeSentence(part: DynamicToolUIPart, options?: { includeQuery?: boolean }): CapabilityCallSentence | null {
  const tool = OPENWORK_NATIVE_TOOL.exec(part.toolName)?.[1]
  if (!tool) return null
  if (tool === "context") return sentence(t("app.checking_what_openwork_can_do_here"), t("app.checked_what_openwork_can_do_here"), t("app.couldnt_check_what_openwork_can_do_here"))

  const input = parseRecord(part.input)
  const id = text(input?.id) ?? ""
  const args = parseRecord(input?.args) ?? {}
  const result = resultRecord(part)

  if (id === "session.search") {
    const query = options?.includeQuery === false ? "" : quoted(text(args.query), t("app.search_for_prefix"))
    return sentence(t("app.searching_your_chats", { query }), t("app.searched_your_chats", { query }), t("app.couldnt_search_your_chats"))
  }
  if (id === "session.read") {
    const title = label(result?.title) ?? (isRecord(result?.session) ? label(result.session.title) : null)
    return sentence(t("app.reading_another_chat"), title ? t("app.read", { quoted: quoted(title) }) : t("app.read_another_chat"), t("app.couldnt_read_that_chat"))
  }
  if (id === "session.group.list") return sentence(t("app.checking_your_chat_groups"), t("app.checked_your_chat_groups"), t("app.couldnt_check_your_chat_groups"))
  if (id === "session.group.create") {
    const name = label(result?.label) ?? label(args.label)
    const found = result?.created === false
    return sentence(name ? t("app.creating_the_named_group", { name }) : t("app.creating_a_group"),
      found ? t("app.found_the_group", { quoted: quoted(name) }) : name ? t("app.created_the_named_group", { name }) : t("app.created_a_group"),
      t("app.couldnt_create_the_group"))
  }
  if (id === "session.group.move") {
    const title = label(result?.title)
    const target = result ? label(result.label) : label(args.groupId)
    const ungroup = result ? result.label === null : args.groupId === null || args.groupId === undefined
    const chat = title ? `“${title}”` : t("app.a_chat")
    return ungroup
      ? sentence(t("app.removing_from_its_group", { chat }), t("app.removed_from_its_group", { chat }), t("app.couldnt_move_the_chat"))
      : sentence((target ? t("app.moving_to", { chat, quoted: quoted(target) }) : t("app.moving_to_another_group", { chat })), (target ? t("app.moved_to", { chat, quoted: quoted(target) }) : t("app.moved_to_another_group", { chat })), t("app.couldnt_move_the_chat"))
  }
  if (id === "session.group.remove") {
    const name = label(result?.label) ?? label(args.groupId)
    return sentence(name ? t("app.removing_the_named_group", { name }) : t("app.removing_a_group"), name ? t("app.removed_the_named_group", { name }) : t("app.removed_a_group"), t("app.couldnt_remove_the_group"))
  }
  if (id === "session.create") {
    const sessions = Array.isArray(args.sessions) ? args.sessions.filter(isRecord) : []
    const only = sessions.length === 1 ? label(sessions[0]?.title) : null
    const what = only ? `“${only}”` : sessions.length > 1 ? t("app.new_chats", { total: sessions.length }) : t("app.a_new_chat")
    return sentence(t("app.starting", { what }), t("app.started", { what }), t("app.couldnt_start_a_new_chat"))
  }
  if (id === "session.send") return sentence(t("app.sending_a_message_to_another_chat"), t("app.sent_a_message_to_another_chat"), t("app.couldnt_send_the_message"))
  if (id === "models.list") return sentence(t("app.looking_up_available_models"), t("app.looked_up_available_models"), t("app.couldnt_look_up_models"))
  if (id === "automation.propose") return sentence(t("app.proposing_an_automation"), t("app.proposed_an_automation"), t("app.couldnt_propose_the_automation"))

  const words = id.split(/[._-]+/).filter(Boolean).join(" ")
  return tool === "query"
    ? sentence(t("app.looking_up", { names: words || "OpenWork" }), t("app.looked_up", { names: words || "OpenWork" }), t("app.couldnt_look_up", { words: words || "OpenWork" }))
    : sentence(t("app.updating_2", { words: words || "OpenWork" }), t("app.updated_3", { words: words || "OpenWork" }), t("app.couldnt_update_2", { words: words || "OpenWork" }))
}
