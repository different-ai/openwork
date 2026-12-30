import type { ClientApp } from "./contract"
import { partDefinitions, type Parts } from "./parts.generated"

export const defaultToolResults: Parts["tools.group"]["results"] = "all"

export type UiDataRelease = {
  id: "quiet"
  version: string
  settings: { "tools.group.results": Parts["tools.group"]["results"] }
}

export type UiData = { format: 1; revision: number; release: UiDataRelease | null }

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export function parseUiData(input: unknown): UiData {
  if (!exact(input, ["format", "revision", "release"]) || input.format !== 1 ||
      typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision < 1) {
    throw new Error("Expected UI data format 1 and a positive integer revision.")
  }
  const { revision, release } = input
  if (release === null) return { format: 1, revision, release }
  if (!exact(release, ["id", "version", "settings"]) || release.id !== "quiet" ||
      typeof release.version !== "string" || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(release.version) ||
      !exact(release.settings, ["tools.group.results"])) throw new Error("Expected a Quiet release with one setting.")
  const requested = release.settings["tools.group.results"]
  const results = partDefinitions["tools.group"].options.results.find(value => value === requested)
  if (!results) throw new Error("Unsupported tools.group.results value.")
  return { format: 1, revision, release: { id: release.id, version: release.version, settings: { "tools.group.results": results } } }
}

export function acceptUiData(current: UiData | undefined, input: unknown) {
  const candidate = parseUiData(input)
  return current && candidate.revision <= current.revision ? current : candidate
}

export const quietSlot = Object.freeze({ id: "data:quiet", digest: "ui-data/1/quiet" })

export function withUiData(app: ClientApp, data?: UiData): ClientApp {
  if (!data?.release) return app
  const { version, settings } = data.release
  const results = settings["tools.group.results"]
  return { ...app, sources: [...app.sources, {
    ...quietSlot, name: "Quiet (data)", version, permissions: [], files: [], entry: "quiet.json",
    features: { reads: { title: "Completed text reads", ui: { tools: { group: { results } } } } },
  }] }
}
