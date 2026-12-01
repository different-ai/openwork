import type {
  ConfigBlobItem,
  ConfigMatchCandidate,
  ConfigMatchTier,
  ConfigPlanFlag,
} from "@openwork/types/den/config-blobs"
import { isConfigRef, isConfigSecret } from "@openwork/types/den/config-blobs"
import type { ConfigArea, ConfigItem } from "../area.js"
import { stringifyCanonical } from "./canonical.js"
import { isPlainObject, joinPath } from "./util.js"

export const PROPOSE_THRESHOLD = 0.35
export const SUGGEST_MIN_SCORE = 0.85
export const SUGGEST_MIN_LEAD = 0.15
const MAX_CANDIDATES = 5
export const MAX_PROPOSAL_PAIRS = 50_000
export const TOO_MANY_TO_SUGGEST = "too many items to suggest matches; choose manually"
const MAX_NAME_COMPARE = 64
const MAX_LEAVES = 256

export type ItemMatch = {
  index: number
  ref: string
  blob: ConfigBlobItem
  target: ConfigItem | null
  matchedBy: ConfigMatchTier | null
  flags: ConfigPlanFlag[]
  reasons: string[]
  candidates?: ConfigMatchCandidate[]
  suggestedTargetId?: string
  decidedCreate?: boolean
}

export type AreaMatchInput = {
  area: Pick<ConfigArea, "key" | "naturalKeys" | "similarity" | "identityOnly">
  blobItems: readonly ConfigBlobItem[]
  targetItems: readonly ConfigItem[]
  aliases?: ReadonlyMap<string, string>
  decisions?: ReadonlyArray<{ ref: string; targetId: string }>
}

export type AreaMatchResult = {
  matches: ItemMatch[]
  unmatchedTargets: ConfigItem[]
  errors: string[]
}

export function blobItemRef(item: Pick<ConfigBlobItem, "id" | "key">, index: number): string {
  if (item.id) return item.id
  if (item.key) return `key:${item.key}`
  return `#${index}`
}

export function blobItemAsConfigItem(item: ConfigBlobItem, index: number): ConfigItem {
  return { id: item.id ?? blobItemRef(item, index), key: item.key ?? null, name: item.name, spec: item.spec }
}

export function validateBlobItems(areaKey: string, items: readonly ConfigBlobItem[]): string[] {
  const errors: string[] = []
  const ids = new Map<string, number>()
  const keys = new Map<string, number>()
  items.forEach((item, index) => {
    if (item.id) {
      const first = ids.get(item.id)
      if (first !== undefined) errors.push(`${areaKey}: items #${first} and #${index} have the same id "${item.id}"`)
      else ids.set(item.id, index)
    }
    if (item.key) {
      const first = keys.get(item.key)
      if (first !== undefined) errors.push(`${areaKey}: items #${first} and #${index} have the same key "${item.key}"`)
      else keys.set(item.key, index)
    }
  })
  return errors
}

export function matchArea(input: AreaMatchInput): AreaMatchResult {
  const { area, blobItems, targetItems } = input
  const errors = validateBlobItems(area.key, blobItems)
  const onlyIdentity = (match: ItemMatch) => area.identityOnly?.(blobItemAsConfigItem(match.blob, match.index)) === true
  const compatible = (match: ItemMatch, item: ConfigItem) => onlyIdentity(match) === (area.identityOnly?.(item) === true)
  const ownerRef = (spec: ConfigItem["spec"]) => {
    const access = spec.access
    if (!isPlainObject(access) || !isPlainObject(access.members)) return null
    const manager = access.members.manager
    return Array.isArray(manager) && manager.length === 1 && isConfigRef(manager[0]) ? manager[0].$ref : null
  }
  const compatibleKey = (match: ItemMatch, item: ConfigItem) => {
    if (!compatible(match, item)) return false
    if (!onlyIdentity(match)) return true
    const owner = ownerRef(match.blob.spec)
    return owner !== null && owner === ownerRef(item.spec)
  }
  const targetsById = new Map(targetItems.map((item) => [item.id, item]))
  const targetsByKey = new Map<string, ConfigItem[]>()
  for (const item of targetItems) if (item.key) pushTo(targetsByKey, item.key, item)
  const taken = new Set<string>()
  const matches: ItemMatch[] = blobItems.map((blob, index) => ({
    index,
    ref: blobItemRef(blob, index),
    blob,
    target: null,
    matchedBy: null,
    flags: [],
    reasons: [],
  }))
  const decided = new Set<number>()
  const isOpen = (match: ItemMatch) => match.target === null && !decided.has(match.index)
  const claim = (match: ItemMatch, target: ConfigItem, tier: ConfigMatchTier, reason?: string) => {
    match.target = target
    match.matchedBy = tier
    taken.add(target.id)
    if (reason) match.reasons.push(reason)
  }

  const decisionsByRef = new Map((input.decisions ?? []).map((decision) => [decision.ref, decision.targetId]))
  for (const match of matches) {
    const targetId = decisionsByRef.get(match.ref)
    if (targetId === undefined) continue
    decided.add(match.index)
    if (targetId === "create") {
      match.matchedBy = "decision"
      match.decidedCreate = true
      match.reasons.push("create new item (confirmed)")
      continue
    }
    const target = targetsById.get(targetId)
    if (!target || taken.has(targetId) || !compatible(match, target)) {
      match.flags.push("needs_mapping")
      match.reasons.push(!target ? `confirmed target ${targetId} no longer exists` : !compatible(match, target) ? "the selected item has different privacy" : `confirmed target ${targetId} is already matched to another item`)
      continue
    }
    const tier: ConfigMatchTier = match.blob.id === targetId ? "id" : match.blob.id && input.aliases?.get(match.blob.id) === targetId ? "alias" : "decision"
    claim(match, target, tier, tier === "decision" ? "confirmed match" : undefined)
  }

  for (const match of matches) {
    if (!isOpen(match) || !match.blob.id) continue
    const target = targetsById.get(match.blob.id)
    if (target && !taken.has(target.id) && compatible(match, target)) claim(match, target, "id")
  }

  for (const match of matches) {
    if (!isOpen(match) || !match.blob.id) continue
    const localId = input.aliases?.get(match.blob.id)
    const target = localId ? targetsById.get(localId) : undefined
    if (target && !taken.has(target.id) && (!onlyIdentity(match) || compatible(match, target))) claim(match, target, "alias")
  }

  for (const match of matches) {
    if (!match.target || decided.has(match.index) || (match.matchedBy !== "id" && match.matchedBy !== "alias") || !match.blob.key) continue
    const byKey = targetsByKey.get(match.blob.key)?.[0]
    if (byKey && byKey.id !== match.target.id && compatibleKey(match, byKey)) {
      match.flags.push("conflict.identity")
      match.reasons.push(`${match.matchedBy} matches "${match.target.name}" but key "${match.blob.key}" matches "${byKey.name}"`)
      match.candidates = [
        { id: match.target.id, name: match.target.name, score: 1, reasons: [`same ${match.matchedBy}`] },
        { id: byKey.id, name: byKey.name, score: 1, reasons: ["same key"] },
      ]
    }
  }

  for (const match of matches) {
    if (!isOpen(match) || !match.blob.key) continue
    const target = targetsByKey.get(match.blob.key)?.find((item) => !taken.has(item.id) && compatibleKey(match, item))
    if (target) claim(match, target, "key")
  }

  for (const naturalKey of area.naturalKeys) {
    const blobByValue = new Map<string, ItemMatch[]>()
    for (const match of matches) {
      if (!isOpen(match) || onlyIdentity(match)) continue
      const value = naturalKey.get(blobItemAsConfigItem(match.blob, match.index))
      if (value === null) continue
      pushTo(blobByValue, value, match)
    }
    const targetByValue = new Map<string, ConfigItem[]>()
    for (const item of targetItems) {
      if (taken.has(item.id) || area.identityOnly?.(item)) continue
      const value = naturalKey.get(item)
      if (value === null) continue
      pushTo(targetByValue, value, item)
    }
    for (const [value, blobs] of blobByValue) {
      const targets = targetByValue.get(value)
      if (blobs.length !== 1 || !targets || targets.length !== 1) continue
      claim(blobs[0]!, targets[0]!, "natural", `matched by ${naturalKey.label}`)
    }
  }

  const openMatches = matches.filter((match) => isOpen(match) && !onlyIdentity(match))
  const openTargets = targetItems.filter((item) => !taken.has(item.id) && !area.identityOnly?.(item))
  if (openMatches.length > 0 && openTargets.length > 0 && openMatches.length * openTargets.length > MAX_PROPOSAL_PAIRS) {
    for (const match of openMatches) {
      match.matchedBy = "proposed"
      match.flags.push("needs_mapping")
      match.reasons.push(TOO_MANY_TO_SUGGEST)
    }
  } else if (openMatches.length > 0 && openTargets.length > 0) {
    const preparedTargets = area.similarity ? [] : openTargets.map(prepareForSimilarity)
    for (const match of openMatches) {
      const blobItem = blobItemAsConfigItem(match.blob, match.index)
      const preparedBlob = area.similarity ? null : prepareForSimilarity(blobItem)
      const candidates: ConfigMatchCandidate[] = []
      openTargets.forEach((target, index) => {
        const preparedTarget = preparedTargets[index]
        const scored = area.similarity
          ? area.similarity(blobItem, target)
          : preparedBlob && preparedTarget ? scorePrepared(preparedBlob, preparedTarget, area.naturalKeys) : { score: 0, reasons: [] }
        if (scored.score >= PROPOSE_THRESHOLD) {
          candidates.push({ id: target.id, name: target.name, score: round(scored.score), reasons: scored.reasons })
        }
      })
      if (candidates.length === 0) continue
      candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      match.candidates = candidates.slice(0, MAX_CANDIDATES)
      match.matchedBy = "proposed"
      match.flags.push("needs_mapping")
      const [best, next] = match.candidates
      if (best && best.score >= SUGGEST_MIN_SCORE && best.score - (next?.score ?? 0) >= SUGGEST_MIN_LEAD) {
        match.suggestedTargetId = best.id
        match.reasons.push(`is this the same as "${best.name}"? Suggested (${Math.round(best.score * 100)}%)`)
      } else {
        match.reasons.push("is this new, or the same as an existing item? Confirm to continue")
      }
    }
  }

  return { matches, unmatchedTargets: targetItems.filter((item) => !taken.has(item.id)), errors }
}

export function normalizeName(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim()
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost))
    }
    previous = current
  }
  return previous[b.length]!
}

export function nameSimilarity(a: string, b: string): number {
  return preparedNameSimilarity(prepareName(a), prepareName(b))
}

type PreparedName = { normalized: string; tokens: Set<string> }

function prepareName(name: string): PreparedName {
  const normalized = normalizeName(name)
  return { normalized, tokens: new Set(normalized.split(" ").filter(Boolean)) }
}

function preparedNameSimilarity(left: PreparedName, right: PreparedName): number {
  if (!left.normalized && !right.normalized) return 1
  let shared = 0
  for (const token of left.tokens) if (right.tokens.has(token)) shared += 1
  const unionSize = left.tokens.size + right.tokens.size - shared
  const jaccard = unionSize ? shared / unionSize : 0
  const a = left.normalized.slice(0, MAX_NAME_COMPARE)
  const b = right.normalized.slice(0, MAX_NAME_COMPARE)
  const longest = Math.max(a.length, b.length)
  const edit = longest ? 1 - levenshtein(a, b) / longest : 1
  return (jaccard + edit) / 2
}

export function specLeaves(spec: unknown, path = "", out = new Map<string, string>(), limit = Number.POSITIVE_INFINITY): Map<string, string> {
  if (out.size >= limit || isConfigSecret(spec)) return out
  if (isConfigRef(spec)) {
    out.set(path, spec.$ref)
    return out
  }
  if (Array.isArray(spec)) {
    for (const element of spec) {
      if (out.size >= limit) break
      const id = isPlainObject(element) && typeof element.id === "string" ? element.id : null
      specLeaves(element, `${path}[${id ?? (isConfigRef(element) ? element.$ref : stringifyCanonical(element))}]`, out, limit)
    }
    return out
  }
  if (isPlainObject(spec)) {
    for (const [key, value] of Object.entries(spec)) {
      if (out.size >= limit) break
      specLeaves(value, joinPath(path, key), out, limit)
    }
    return out
  }
  out.set(path, stringifyCanonical(spec))
  return out
}

function overlapOf(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): { score: number; equal: number; total: number } {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left]
  let equal = 0
  for (const [path, value] of small) if (large.get(path) === value) equal += 1
  let shared = 0
  for (const path of small.keys()) if (large.has(path)) shared += 1
  const total = left.size + right.size - shared
  return { score: total ? equal / total : 0, equal, total }
}

export function specOverlap(a: unknown, b: unknown): { score: number; equal: number; total: number } {
  return overlapOf(specLeaves(a), specLeaves(b))
}

export type PreparedItem = { item: ConfigItem; name: PreparedName; leaves: Map<string, string> }

export function prepareForSimilarity(item: ConfigItem): PreparedItem {
  return { item, name: prepareName(item.name), leaves: specLeaves(item.spec, "", new Map(), MAX_LEAVES) }
}

function scorePrepared(blob: PreparedItem, target: PreparedItem, naturalKeys: ConfigArea["naturalKeys"]): { score: number; reasons: string[] } {
  const reasons: string[] = []
  const name = preparedNameSimilarity(blob.name, target.name)
  if (blob.name.normalized === target.name.normalized) reasons.push("same name")
  else if (name >= 0.6) reasons.push("similar name")
  const overlap = overlapOf(blob.leaves, target.leaves)
  if (overlap.total > 0 && overlap.equal > 0) reasons.push(`${overlap.equal}/${overlap.total} fields equal`)
  let bonus = 0
  for (const naturalKey of naturalKeys) {
    const value = naturalKey.get(blob.item)
    if (value !== null && value === naturalKey.get(target.item)) {
      bonus = 0.15
      reasons.push(`same ${naturalKey.label}`)
    }
  }
  const confidence = Math.min(1, overlap.equal / 3)
  return { score: Math.min(1, 0.55 * name + 0.45 * overlap.score * confidence + bonus), reasons }
}

export function defaultSimilarity(
  blob: ConfigItem,
  target: ConfigItem,
  naturalKeys: ConfigArea["naturalKeys"] = [],
): { score: number; reasons: string[] } {
  return scorePrepared(prepareForSimilarity(blob), prepareForSimilarity(target), naturalKeys)
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

function round(score: number): number {
  return Math.round(score * 1000) / 1000
}
