import {
  getAggregateRowFile,
  getToolFamily,
  getWorkspacePathResolutions,
  type AnyToolPart,
} from "@/lib/tool-aggregate"
import { t } from "@/i18n"

function targetPath(value: string): string | null {
  const path = value.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "")
  if (!path || path.endsWith("/") || /[:?#%\p{Cc}\p{Cf}]/u.test(path.replace(/^[a-z]:\//i, "/"))) return null
  if (path.split("/").includes("..")) return null
  return path
}

function safeName(name: string | undefined): string | null {
  return name && /^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,39}$/u.test(name) && name.trimEnd() === name ? name : null
}

function commonArea(paths: readonly string[]): string | null {
  const directories = paths.map(path => path.split("/").slice(0, -1))
  const [first, ...rest] = directories
  if (!first) return null
  let depth = first.findIndex((segment, index) => rest.some(directory => directory[index] !== segment))
  if (depth === -1) depth = first.length

  const rooted = first[0] === "" || /^[a-z]:$/i.test(first[0] ?? "")
  if (rooted && depth < 3) return null
  if (first[0] === "" && first[1] === "" && depth < 5) return null
  if (rooted && /^(users|home|volumes)$/i.test(first[1] ?? "") && depth < 4) return null
  return safeName(first[depth - 1])
}

function hasCompleteInput(part: AnyToolPart): boolean {
  if (part.state !== "input-streaming") return true
  const parsedByOpenCode = typeof part.callProviderMetadata?.opencode?.partId === "string"
  const executionStarted = Number.isFinite(part.callProviderMetadata?.openwork?.toolStartedAt)
  return parsedByOpenCode || executionStarted
}

function fileTargets(parts: readonly AnyToolPart[]): string {
  const paths = new Set<string>()
  let unknown = 0
  for (const part of parts) {
    const row = getAggregateRowFile(part)
    const resolved = getWorkspacePathResolutions(part)
    const targets = row
      ? [resolved.find(path => path.requested === row.path)?.resolved ?? row.path]
      : resolved.map(path => path.resolved)
    const known = hasCompleteInput(part) ? targets.flatMap(value => targetPath(value) ?? []) : []
    if (!known.length) unknown += 1
    for (const path of known) paths.add(path)
  }

  const count = paths.size + unknown
  if (unknown === 0 && count === 1) {
    const name = safeName([...paths][0]?.split("/").at(-1))
    if (name) return name
  }
  const area = unknown === 0 && count > 1 ? commonArea([...paths]) : null
  return (area ? t("session.files_in", { count: count, area }) : t("session.files_4", { count: count }))
}

export function fileActivityLabel(parts: readonly AnyToolPart[], running: boolean): string | null {
  const edits: AnyToolPart[] = []
  const reads: AnyToolPart[] = []
  let searches = 0
  for (const part of parts) {
    switch (getToolFamily(part)) {
      case "edit": edits.push(part); break
      case "read": reads.push(part); break
      case "search": searches += 1; break
    }
  }

  const phrases: string[] = []
  if (edits.length) phrases.push((running ? t("session.editing", { file_targets: fileTargets(edits) }) : t("session.edited", { file_targets: fileTargets(edits) })))
  if (reads.length) phrases.push((running ? t("session.reading", { file_targets: fileTargets(reads) }) : t("session.read_2", { file_targets: fileTargets(reads) })))
  if (searches) phrases.push((running ? t("session.running_searches", { count: searches }) : t("session.ran_searches", { count: searches })))
  const label = phrases.join(", ")
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : null
}
