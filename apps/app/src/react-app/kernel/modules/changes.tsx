import type { ModuleView } from "@openwork/types/modules"

type Change = { path: string; before?: string; after?: string }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function moduleChanges(prior: ModuleView, proposal: ModuleView) {
  const changes: Change[] = []
  const walk = (path: string, a: unknown, b: unknown) => {
    if (a === b) return
    if (record(a) && record(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        walk(path ? path + "." + key : key, a[key], b[key])
      }
    } else if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) walk(path + "[" + i + "]", a[i], b[i])
    } else {
      changes.push({ path, before: JSON.stringify(a, null, 2), after: JSON.stringify(b, null, 2) })
    }
  }
  walk("", prior, proposal)
  return changes
}

export function ModuleChanges({ prior, proposal }: { prior: ModuleView; proposal: ModuleView }) {
  const changes = moduleChanges(prior, proposal)
  return <details open>
    <summary className="cursor-pointer font-medium">Changes from version <bdi>{prior.version}</bdi></summary>
    <div className="mt-2 space-y-2">
      {changes.length === 0 && <p>No source changes.</p>}
      {changes.map(({ path, before, after }) => <div key={path} className="rounded-md border border-dls-border p-2">
        <div className="mb-1 text-xs text-dls-secondary">{path}</div>
        {before !== undefined && <del className="block whitespace-pre-wrap font-mono text-xs"><span className="sr-only">Previous value </span><bdi>{before}</bdi></del>}
        {after !== undefined && <ins className="block whitespace-pre-wrap font-mono text-xs"><span className="sr-only">New value </span><bdi>{after}</bdi></ins>}
      </div>)}
    </div>
  </details>
}
