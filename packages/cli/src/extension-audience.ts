import { extensionAudience, type ExtensionAudience } from "#extension-schema"
import { api, ApiError } from "./api.ts"
import type { Session } from "./config.ts"
import type { Context, Flags } from "./context.ts"
import { parseOrgDetails, type Member } from "./den.ts"
import { CliError } from "./io.ts"

type Directory = ReadonlyMap<string, Member> | undefined
type Edit = { kind: "none" } | { kind: "everyone" } | { kind: "members" | "add" | "remove"; people: string[] }

export function audienceEdit(flags: Flags & { none?: boolean }): Edit | undefined {
  const selected = (["members", "add", "remove"] as const).filter(key => flags[key] !== undefined)
  if (selected.length + Number(flags.everyone) + Number(flags.none === true) > 1) {
    throw new CliError("usage", "Choose just one audience option.")
  }
  if (flags.everyone) return { kind: "everyone" }
  if (flags.none) return { kind: "none" }
  const kind = selected[0]
  if (!kind) return undefined
  const people = flags[kind]?.split(",").map(person => person.trim())
  if (!people?.length || people.some(person => !person || /[\p{Cc}\p{Cf}]/u.test(person))) {
    throw new CliError("usage", "Specify comma-separated member IDs, emails or exact names. Use --none to assign nobody.")
  }
  return { kind, people }
}

export async function memberDirectory(context: Context, session: Session): Promise<Directory> {
  try {
    const details = parseOrgDetails(await api(context.io, session, "GET", "/v1/org"))
    if (details.id !== session.orgId) throw new CliError("unexpected_response", "The member directory belongs to another organization.")
    const active = details.members.filter(member => member.joinedAt)
    const directory = new Map(active.map(member => [member.id, member]))
    if (directory.size !== active.length) throw new CliError("unexpected_response", "The member directory contains duplicate IDs.")
    return directory
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return undefined
    throw error
  }
}

function label(member: Member) {
  return [member.name, member.email, member.id].filter(Boolean).join("  ").replace(/[\p{Cc}\p{Cf}]/gu, " ")
}

function resolveMember(directory: Directory, selector: string, removable: Set<string>) {
  if (removable.has(selector) || directory?.has(selector)) return selector
  if (!directory) {
    const selected = extensionAudience.safeParse({ mode: "members", members: [selector] })
    if (selected.success) return selector
    throw new CliError("forbidden", "Use a membership ID. Name and email lookup requires access to the organization’s members.")
  }
  const query = selector.toLowerCase()
  const key = query.includes("@") ? "email" : "name"
  const candidates = [...directory.values()].filter(member => member[key].toLowerCase().startsWith(query))
  const exact = candidates.filter(member => member[key].toLowerCase() === query)
  if (!query.startsWith("om_") && exact.length === 1 && exact[0]) return exact[0].id
  const choices = (exact.length ? exact : candidates).slice(0, 4).map(label)
  const reason = exact.length > 1 ? "Several members match " : "No active member matches "
  throw new CliError(exact.length > 1 ? "ambiguous_member" : "unknown_member",
    [reason + JSON.stringify(selector) + ". Use a membership ID from openwork members list.", ...choices].join("\n"))
}

export function editAudience(current: ExtensionAudience | undefined, edit: Edit, directory: Directory): ExtensionAudience {
  if (edit.kind === "everyone") return { mode: "everyone" }
  if (edit.kind === "none") return { mode: "members", members: [] }
  if (edit.kind !== "members" && current?.mode !== "members") {
    throw new CliError("usage", "Choose a named audience with --members or clear access with --none before using --add or --remove.")
  }
  const members = new Set(edit.kind !== "members" && current?.mode === "members" ? current.members : [])
  const removable = edit.kind === "remove" ? new Set(members) : new Set<string>()
  for (const selector of edit.people) {
    const id = resolveMember(directory, selector, removable)
    if (edit.kind === "remove") members.delete(id)
    else members.add(id)
  }
  if (directory) {
    for (const id of members) {
      if (!directory.has(id)) members.delete(id)
    }
  }
  const result = extensionAudience.safeParse({ mode: "members", members: [...members].sort() })
  if (!result.success) throw new CliError("invalid_audience", "Check the number of members and their membership IDs.")
  return result.data
}

export function sameAudience(left: ExtensionAudience, right: ExtensionAudience) {
  if (left.mode === "everyone" || right.mode === "everyone") return left.mode === right.mode
  const ids = new Set(left.members)
  return ids.size === right.members.length && right.members.every(id => ids.has(id))
}

export function audienceLabel(audience: ExtensionAudience, directory?: Directory) {
  if (audience.mode === "everyone") return "Everyone, including future members" + (directory ? " (" + directory.size + " current)" : "")
  if (!audience.members.length) return "Nobody"
  return audience.members.length === 1 ? "1 selected member" : audience.members.length + " selected members"
}

export function audiencePreview(audience: ExtensionAudience, directory: Directory) {
  const ids = audience.mode === "everyone" ? [] : audience.members
  const count = audience.mode === "everyone" ? directory?.size ?? null : ids.length
  const people = ids.map(id => {
    const member = directory?.get(id)
    return { id, name: member?.name, email: member?.email }
  })
  const lines = ids.map(id => {
    const member = directory?.get(id)
    return "  " + (member ? label(member) : id)
  })
  return { details: { audience, count, people }, lines: [audienceLabel(audience, directory), ...lines].join("\n") }
}
