import { z } from "zod"
import type { Action, Path, Role, Rule } from "./workspace-api.js"

export const resourceKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/)
export const resourcePath = z.array(resourceKey).max(16)
export const resourceAction = z.enum(["read", "create", "update", "delete", "use"])
const actions = resourceAction.options
const access = z.union([
  z.enum(["none", "viewer", "participant", "editor"]),
  z.array(resourceAction).min(1).max(5).refine(list => list.includes("read") && new Set(list).size === list.length),
])
export const resourceRule = z.strictObject({ path: resourcePath, access })
export const resourceRules = z.array(resourceRule).min(1).max(64)
  .refine(rules => new Set(rules.map(rule => JSON.stringify(rule.path))).size === rules.length)
export const dataRules = resourceRules.refine(rules => rules.every(rule =>
  rule.path[0] === "data" && rule.access !== "participant" && (typeof rule.access === "string" || !rule.access.includes("use"))))
export const agentRules = resourceRules.refine(rules => rules.every(rule =>
  rule.path[0] === "data" || samePath(rule.path, ["people"])))
export const externalRules = dataRules.refine(rules => rules.some(rule => rule.access !== "none"))
export type Rules = z.infer<typeof resourceRules>

export function inSharedCollection(record: { collection: string; parent?: Path }, collection: string) {
  return !record.parent && record.collection === collection
}

export function pathOf(record: { collection: string; id: string; parent?: Path }) {
  return ["data", ...(record.parent ?? []), record.collection, record.id]
}

export function samePath(a: Path, b: Path) {
  return a.length === b.length && a.every((part, index) => part === b[index])
}

export function rights(access: Rule["access"]): readonly Action[] {
  if (typeof access !== "string") return access
  if (access === "none") return []
  if (access === "viewer") return ["read"]
  if (access === "participant") return ["read", "use"]
  return actions
}

export function permits(rules: readonly Rule[], path: Path, action: Action) {
  let longest = -1
  let allowed = false
  for (const rule of rules) {
    if (rule.path.length <= longest || rule.path.length > path.length) continue
    if (!rule.path.every((part, index) => part === path[index])) continue
    longest = rule.path.length
    allowed = rights(rule.access).includes(action)
  }
  return allowed
}

export function roleRules(role: Role, rules?: Rules | null): Rules {
  if (role === "limited") return rules ?? []
  return [{ path: [], access: role === "admin" ? "editor" : role }]
}

export function combineTeams(groups: Rules[]): Rules {
  const merged = new Map<string, Rules[number]>()
  for (const rules of groups) {
    for (const rule of rules) {
      const key = JSON.stringify(rule.path)
      const prior = merged.get(key)
      if (!prior) merged.set(key, rule)
      else {
        const common = rights(prior.access).filter(action => rights(rule.access).includes(action))
        merged.set(key, { path: rule.path, access: common.length ? common : "none" })
      }
    }
  }
  return [...merged.values()]
}
