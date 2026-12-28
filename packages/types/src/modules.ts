import { z } from "zod"

const maxActions = 32
const maxModules = 32
const maxText = 16_384
const maxManifestSize = 131_072
const maxSnapshotSize = 1_048_576

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const label = (limit: number) => z.string().min(1).max(limit).refine((value) => value.trim().length > 0, "Must not be blank")
const identifier = (limit: number) => z.string().max(limit).regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/)
const revision = z.number().int().nonnegative()
const layout = z.enum(["grid", "list"])

const hostedPermissions = ["models.list", "models.request", "users.me", "computers.list", "agents.list", "connections.call"] as const
export const modulePrimitive = z.enum(hostedPermissions)
export type ModulePrimitive = z.infer<typeof modulePrimitive>
const permission = z.enum([
  "composer.style",
  "composer.read",
  "composer.insert",
  "composer.send",
  "composer.replace",
  "artifacts.style",
  "library.add",
  ...hostedPermissions,
])

export const moduleTargets = ["composer.button.voice", "composer.button.send", "artifacts.search"] as const
const modifications = z.strictObject({
  "composer.button.send": z.strictObject({ showLabel: z.boolean() }).optional(),
  "artifacts.search": z.strictObject({ placeholder: label(120) }).optional(),
})
const placement = z.strictObject({
  target: z.enum(moduleTargets),
  position: z.enum(["before", "after", "replace"]),
  action: slug,
})
const librarySection = z.strictObject({
  title: label(100),
  description: label(500).optional(),
  composer: z.boolean().optional(),
  submit: slug.optional(),
  buttons: z.array(slug).max(maxActions),
})
const surface = z.strictObject({
  composer: z.strictObject({
    placeholder: label(160).optional(),
    tone: z.enum(["plain", "accent", "muted"]).optional(),
    buttons: z.array(slug).max(maxActions).optional(),
  }).optional(),
  artifacts: z.strictObject({
    layout,
    sort: z.enum(["title", "recent"]).optional(),
  }).optional(),
  library: z.union([librarySection, z.array(librarySection).min(1).max(8)]).optional(),
})

const action = z.strictObject({
  id: slug,
  title: label(100),
  description: label(500).optional(),
  kind: z.enum(["insert", "send", "run", "layout", "local"]),
  code: label(32_768).optional(),
  text: label(maxText).optional(),
  layout: layout.optional(),
  input: z.enum(["none", "draft", "text"]).optional(),
  result: z.enum(["show", "insert"]).optional(),
})

const binding = z.strictObject({
  connectionId: identifier(160),
  tool: identifier(128),
})

const server = z.unknown().refine(
  (value) => value === null || typeof value !== "object" || !Object.hasOwn(value, "__proto__"),
  "Invalid action ID",
).pipe(z.record(slug, label(32_768)))

const manifestFields = z.strictObject({
  id: slug,
  name: label(100),
  version: label(64),
  permissions: z.array(permission).max(permission.options.length),
  reason: label(1_000),
  surfaces: surface.optional(),
  modifications: modifications.optional(),
  placements: z.array(placement).max(maxActions).optional(),
  actions: z.array(action).max(maxActions),
  models: z.array(z.string().max(128).regex(/^gwm_[A-Za-z0-9_-]+$/)).min(1).max(32).optional(),
  connections: z.array(binding).min(1).max(32).optional(),
  server: server.optional(),
  remote: binding.optional(),
})

type IssuePath = Array<string | number>
type ReportIssue = (path: IssuePath, message: string) => void

function checkUnique(keys: readonly string[], path: IssuePath, report: ReportIssue) {
  const seen = new Set<string>()
  keys.forEach((key, index) => {
    if (seen.has(key)) report([...path, index], "Duplicate entry")
    seen.add(key)
  })
}

export const moduleManifest = manifestFields.superRefine((manifest, ctx) => {
  const report: ReportIssue = (path, message) => ctx.addIssue({ code: "custom", path, message })
  const granted = new Set(manifest.permissions)
  const requirePermission = (permission: ModulePermission, path: IssuePath) => {
    if (!granted.has(permission)) report(path, `Requires ${permission}`)
  }
  const actions = new Map(manifest.actions.map((action) => [action.id, action]))
  const runActions = manifest.actions.filter((action) => action.kind === "run")
  const { server, remote, models, connections, surfaces } = manifest

  checkUnique(manifest.permissions, ["permissions"], report)
  checkUnique(manifest.actions.map((action) => action.id), ["actions"], report)
  const usesModels = granted.has("models.list") || granted.has("models.request")
  if (models) {
    if (!usesModels) report(["models"], "Requires models.list or models.request")
    checkUnique(models, ["models"], report)
  } else if (usesModels) {
    report(["models"], "Declare the permitted model aliases")
  }
  if (connections) {
    requirePermission("connections.call", ["connections"])
    checkUnique(connections.map(({ connectionId, tool }) => JSON.stringify([connectionId, tool])), ["connections"], report)
  } else if (granted.has("connections.call")) {
    report(["connections"], "Declare the permitted connection and tool pairs")
  }

  if (server && remote) report(["remote"], "Choose either server or remote hosting")
  if ((server || remote) && runActions.length === 0) report(["actions"], "Hosting requires a run action")
  if (!server && !remote) {
    for (const permission of hostedPermissions) {
      if (granted.has(permission)) report(["permissions"], `${permission} requires hosted execution`)
    }
  }
  if (remote) {
    requirePermission("connections.call", ["remote"])
    if (!connections?.some(({ connectionId, tool }) => connectionId === remote.connectionId && tool === remote.tool)) {
      report(["remote"], "The remote binding must match a permitted connection and tool pair")
    }
  }
  if (server) {
    for (const key of Object.keys(server)) {
      if (actions.get(key)?.kind !== "run") report(["server", key], "Server code must match a run action")
    }
  }

  manifest.actions.forEach((action, index) => {
    const path = ["actions", index]
    if (action.input === "draft") requirePermission("composer.read", [...path, "input"])
    if (action.result === "insert") requirePermission("composer.insert", [...path, "result"])

    if (action.kind === "insert") requirePermission("composer.insert", path)
    if (action.kind === "send") requirePermission("composer.send", path)
    if (action.kind === "insert" && action.input === "draft") {
      report([...path, "input"], "Use a reviewed local or hosted action to transform a draft")
    }
    if (action.kind === "insert" || action.kind === "send") {
      if (action.input === "none" && !action.text) report([...path, "text"], "Provide text for this action")
      if (action.text && (action.input === "draft" || action.input === "text")) {
        report([...path, "input"], "Choose either predefined text or a dynamic input")
      }
    }
    if (action.kind === "layout") {
      requirePermission("artifacts.style", path)
      if (!action.layout) report([...path, "layout"], "Layout action requires a layout")
      if (action.input && action.input !== "none") report([...path, "input"], "Layout actions do not take text input")
    } else if (action.layout !== undefined) {
      report([...path, "layout"], "Only layout actions may declare a layout")
    }
    if (action.text !== undefined && action.kind !== "insert" && action.kind !== "send") {
      report([...path, "text"], "Only insert and send actions may declare predefined text")
    }
    if (action.kind === "local" && !action.code) report([...path, "code"], "Local actions need a program")
    if (action.kind !== "local" && action.code !== undefined) report([...path, "code"], "Only local actions accept client code")
    if (action.kind === "run") {
      if (!remote && (!server || !Object.hasOwn(server, action.id))) {
        report(path, "Run action requires server code or remote hosting")
      }
    } else if (action.kind !== "local" && action.result !== undefined) {
      report([...path, "result"], "Only hosted and local programs may declare a result")
    }
  })

  if (surfaces?.artifacts) requirePermission("artifacts.style", ["surfaces", "artifacts"])
  if (surfaces?.library) requirePermission("library.add", ["surfaces", "library"])
  for (const target of Object.keys(manifest.modifications ?? {})) {
    requirePermission(target === "artifacts.search" ? "artifacts.style" : "composer.style", ["modifications", target])
  }
  const composer = surfaces?.composer
  if (composer?.placeholder !== undefined) requirePermission("composer.style", ["surfaces", "composer", "placeholder"])
  if (composer?.tone !== undefined) requirePermission("composer.style", ["surfaces", "composer", "tone"])
  const replaced = new Set<string>()
  manifest.placements?.forEach(({ target, position, action }, index) => {
    const path = ["placements", index]
    const entry = actions.get(action)
    if (!entry) report(path, "Placement must reference a module action")
    if (target === "artifacts.search") {
      requirePermission("artifacts.style", path)
      if (entry?.input === "draft" || entry?.result === "insert" || entry?.kind === "send" || entry?.kind === "insert") {
        report(path, "This action needs a composer")
      }
    } else {
      requirePermission(position === "replace" ? "composer.replace" : "composer.style", path)
    }
    if (position === "replace") {
      if (Object.hasOwn(manifest.modifications ?? {}, target)) report(path, "Choose either a native modification or a replacement")
      if (replaced.has(target)) report(path, "Duplicate replacement")
      replaced.add(target)
    }
  })
  function checkButtons(buttons: string[], path: IssuePath, section?: ModuleLibrarySection) {
    checkUnique(buttons, path, report)
    buttons.forEach((id, index) => {
      const entry = actions.get(id)
      if (!entry) report([...path, index], "Button must reference a module action")
      if (!entry || !section) return
      if (entry.kind === "send") report([...path, index], "Send actions need a chat")
      if (!section.composer && (entry.input === "draft" || entry.result === "insert" || entry.kind === "insert")) {
        report([...path, index], "This Library action needs a composer")
      }
    })
  }
  if (composer?.buttons) checkButtons(composer.buttons, ["surfaces", "composer", "buttons"])
  librarySections(surfaces?.library).forEach((section, index) => {
    const path: IssuePath = ["surfaces", "library"]
    if (Array.isArray(surfaces?.library)) path.push(index)
    checkButtons(section.buttons, [...path, "buttons"], section)
    if (section.submit && !section.composer) report([...path, "submit"], "A submit action needs a composer")
    if (section.composer && !librarySubmitAction(section, manifest.actions)) {
      report([...path, "submit"], "Choose a local or run button with draft input for Enter and Send")
    }
  })
  if (JSON.stringify(manifest).length > maxManifestSize) report([], "Module manifest is too large")
})

export const moduleSet = z.array(moduleManifest).max(maxModules).superRefine((modules, ctx) => {
  checkUnique(modules.map((manifest) => manifest.id), [], (path, message) => ctx.addIssue({ code: "custom", path, message }))
  if (JSON.stringify(modules).length > maxSnapshotSize) ctx.addIssue({ code: "custom", message: "Module snapshot is too large" })
})

export const moduleRun = z.strictObject({
  revision,
  moduleId: slug,
  action: slug,
  text: z.string().max(maxText).optional(),
})

export const moduleChange = z.strictObject({
  expectedRevision: revision,
  manifest: moduleManifest.nullable(),
  moduleId: slug,
}).refine(({ manifest, moduleId }) => !manifest || manifest.id === moduleId, {
  path: ["moduleId"],
  message: "Module ID must match the manifest ID",
})

export const moduleView = manifestFields.omit({ server: true, remote: true }).extend({
  hosting: z.enum(["client", "sandbox", "remote"]),
})

export type ModuleManifest = z.infer<typeof moduleManifest>
export type ModuleAction = z.infer<typeof action>
export type ModulePermission = z.infer<typeof permission>
export type ModuleRun = z.infer<typeof moduleRun>
export type ModuleChange = z.infer<typeof moduleChange>
export type ModuleSurface = z.infer<typeof surface>
export type ModuleLibrarySection = z.infer<typeof librarySection>
export type ModuleView = z.infer<typeof moduleView>
export type ModulePlacement = z.infer<typeof placement>
export type ModuleTarget = ModulePlacement["target"]

type Edit = (manifest: ModuleManifest) => void

export function librarySections(value: ModuleSurface["library"]): ModuleLibrarySection[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

export function librarySubmitAction(section: ModuleLibrarySection, actions: ModuleAction[]) {
  return section.buttons.map(id => actions.find(item => item.id === id)).find(item =>
    (item?.kind === "local" || item?.kind === "run") && item.input === "draft" &&
    (!section.submit || section.submit === item.id))
}

type Modifications = z.infer<typeof modifications>

export function select<T extends ModuleTarget>(target: T) {
  const place = (position: ModulePlacement["position"]) => (action: string): Edit => manifest => {
    (manifest.placements ??= []).push({ target, position, action })
  }
  const modify = (props: T extends keyof Modifications ? NonNullable<Modifications[T]> : never): Edit => manifest => {
    manifest.modifications = { ...manifest.modifications, [target]: props }
  }
  return { before: place("before"), after: place("after"), replace: place("replace"), modify }
}

export function clientModuleSchema() {
  const client = manifestFields.omit({ server: true, remote: true, connections: true, models: true }).extend({
    permissions: z.array(permission.exclude(hostedPermissions)),
    actions: z.array(action.extend({ kind: action.shape.kind.exclude(["run"]) })).max(maxActions),
  })
  return z.toJSONSchema(client, { reused: "ref" })
}

export const ui = {
  composer: {
    modify: (props: NonNullable<ModuleSurface["composer"]>): Edit => manifest => {
      const surfaces = manifest.surfaces ??= {}
      surfaces.composer = { ...surfaces.composer, ...structuredClone(props) }
    },
    append: (...ids: string[]): Edit => manifest => {
      const composer = (manifest.surfaces ??= {}).composer ??= {}
      ;(composer.buttons ??= []).push(...ids)
    },
  },
  artifacts: {
    modify: (props: NonNullable<ModuleSurface["artifacts"]>): Edit => manifest => {
      (manifest.surfaces ??= {}).artifacts = props
    },
  },
  library: {
    append: (section: ModuleLibrarySection): Edit => manifest => {
      const surfaces = manifest.surfaces ??= {}
      surfaces.library = surfaces.library ? [...librarySections(surfaces.library), section] : section
    },
  },
}

export function defineModule(manifest: ModuleManifest, ...edits: Edit[]): ModuleManifest {
  const result = structuredClone(manifest)
  for (const edit of edits) edit(result)
  return moduleManifest.parse(result)
}
