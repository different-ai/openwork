import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname } from "node:path"
import {
  EXTENSION_ABI, extensionManifest, extensionDigest, sha256, verifyExtensionRelease,
  type ExtensionManifest, type ExtensionRelease,
} from "#extension-schema"
import { downloadRelease } from "./extension-https.ts"
import { CliError } from "./io.ts"
import { isRecord } from "./json.ts"
import { moduleReader } from "./module-source.ts"
import { previewPair } from "./extension-installation.ts"

type Runtime = {
  parseJSON(text: string): unknown
  checkBackend(release: ExtensionManifest): { digest: string, actions: string[], tools: string[] } | undefined
  declarations(release: ExtensionManifest, sharedOnly?: boolean): string
}
type Compiler = {
  compileGuest(read: ReturnType<typeof moduleReader>, entry: string): Promise<string>
  compileClient(read: ReturnType<typeof moduleReader>, manifest: ExtensionManifest, client: string): Promise<string | { variants: unknown }>
}

const packaged = import.meta.resolve("#extension-schema") === new URL("./extension-schema.ts", import.meta.url).href
const directory = new URL(packaged ? "../module-host/runtime/" : "../../module-host/runtime/", import.meta.url)
const runtime: Runtime = await import(new URL("release.mjs", directory).href)
const { namedRoots }: { namedRoots: readonly string[] } = await import(new URL("../source/roots.generated.mjs", directory).href)

export function extensionTypes() {
  const file = new URL(packaged ? "./workspace-api.ts" : "../../types/src/workspace-api.ts", import.meta.url)
  const declarations = readFileSync(file, "utf8").trimEnd().split("\n")
  const hooks = ["useWorkspace", "useCollection", "usePresence", "useAgent"]
  const channels = new URL(packaged ? "./channel-api.ts" : "../../types/src/channel-api.ts", import.meta.url)
  const media = new URL(packaged ? "./media-api.ts" : "../../types/src/media-api.ts", import.meta.url)
  return modelBehaviorTypes() + pageTypes() + '\ndeclare module "openwork:permissions" {\n' +
    '  export type SystemPermission = "accessibility" | "screenRecording"\n' +
    '  export function available(permission: SystemPermission): boolean\n' +
    '  export function request(permission: SystemPermission, options?: { signal?: AbortSignal }): Promise<{ ok: true } | { ok: false; reason: import("openwork:media").MediaFailure; message: string }>\n}\n' +
    '\ndeclare module "openwork:media" {\n' +
    readFileSync(media, "utf8").trimEnd().split("\n").map(line => "  " + line).join("\n") +
    '\n  export const available: MediaAccess["available"]\n  export const request: MediaAccess["request"]\n}\n' +
    '\ndeclare module "openwork:channels" {\n' +
    readFileSync(channels, "utf8").trimEnd().split("\n").map(line => "  " + line).join("\n") +
    "\n  export const openChannel: OpenChannel\n}\n" + '\ndeclare module "openwork:workspace" {\n' +
    [...declarations, ...hooks.map(name => 'export const ' + name + ': WorkspaceHooks["' + name + '"]'),
      'export function WorkspaceSharing(props: SharingProps): import("react").ReactElement | null',
      'export function GuestReview(props: GuestReviewProps): import("react").ReactElement | null']
      .map(line => line ? "  " + line : "").join("\n") + "\n}\n"
}

function pageTypes() {
  const file = new URL(packaged ? "./page-api.ts" : "../../ui/src/react/modules/page-api.ts", import.meta.url)
  const typed = ["sidebar", "content", "composer"]
  const parts = namedRoots.filter(name => !typed.includes(name)).map(name => JSON.stringify(name)).join(" | ")
  const components = ["useLayoutProtection", "usePrimitives", "useModuleServices", "usePartRef", "useFloatingSurface", "MemberLink"]
  return '\ndeclare module "@openwork/ui/modules" {\n' + [
    ...readFileSync(file, "utf8").trimEnd().split("\n"),
    ...components.map(name => "export const " + name + ': PageModule["' + name + '"]'),
    "export type ClientExports = {",
    "  sidebar?: Dynamic<SidebarExports>",
    "  content?: Dynamic<ContentExports>",
    "  composer?: Dynamic<ComposerExports>",
    "} & { [Part in " + parts + "]?: Dynamic<object> }",
  ].map(line => line ? "  " + line : "").join("\n") + "\n}\n"
}

export function modelBehaviorTypes() {
  const file = new URL(packaged ? "./model-behavior-api.ts" : "../../types/src/model-behavior-api.ts", import.meta.url)
  return 'declare module "@openwork/sdk" {\n' + readFileSync(file, "utf8").trimEnd().split("\n")
    .map(line => line ? "  " + line : "").join("\n") + "\n}\n"
}

function invalid(message: string): never {
  throw new CliError("invalid_extension", message)
}

const permissionFields = ["permissions", "workspacePermissions", "servicePermissions", "behaviorPermissions"]

function invalidManifest(source: Record<string, unknown>, issues: readonly { path: readonly PropertyKey[]; message: string }[]): never {
  const details = issues.map(({ path: [field, ...rest], message }) => {
    if (field === undefined) return message
    const name = String(field)
    if (!permissionFields.includes(name)) return [name, ...rest].join(".") + ": " + message
    const list = source[name]
    const entry = Array.isArray(list) ? list[Number(rest[0])] : undefined
    return "permissions: " + (typeof entry === "string" ? JSON.stringify(entry.slice(0, 80)) + " isn't available here. " : "") + message
  })
  const file = issues.every(({ path }) => path[0] === "backend") ? "backend.json" : "openwork.json"
  invalid("Fix " + file + ". " + [...new Set(details)].slice(0, 6).join(" "))
}

function parse(text: string) {
  try {
    return runtime.parseJSON(text)
  } catch {
    invalid("Expected UTF-8 JSON without duplicate keys.")
  }
}

export function readFixture(path: string) {
  return parse(moduleReader(dirname(path))(basename(path)))
}

async function build(read: ReturnType<typeof moduleReader>, text: string, typesOnly: boolean) {
  const raw = parse(text)
  if (isRecord(raw) && (Object.hasOwn(raw, "actions") || Object.hasOwn(raw, "surfaces"))) {
    invalid("This openwork.json describes a declarative module. Try it with openwork dev <dir> --preview and share it with openwork publish <dir>. An extension built here has a client file instead of actions and surfaces.")
  }
  if (!isRecord(raw) || Object.hasOwn(raw, "backend") || Object.hasOwn(raw, "format") || ["variants", "behaviors", "modelRoute", "behaviorPermissions", "workspacePermissions", "servicePermissions"].some(key => Object.hasOwn(raw, key))) {
    invalid("Use openwork.json for metadata, the client export for variants and backend.json for an optional reviewed binding.")
  }
  const { client, server, guest, ...metadata } = raw
  const app = Array.isArray(metadata.permissions) && metadata.permissions.includes("workspace.app")
  if (app !== (guest !== undefined) || (app && (typeof guest !== "string" || !guest || !client || guest === client))) {
    invalid("Use workspace.app with a separate guest entry and a member client in openwork.json.")
  }
  const backend = read("backend.json", true)
  if (server !== undefined) {
    if (typeof client === "string" && client && typeof server === "string" && server) {
      throw new CliError("invalid_extension", previewPair.message, { reason: previewPair.reason })
    }
    if (typeof server !== "string" || !server.endsWith(".ts") || client !== undefined || backend !== undefined || typesOnly) {
      invalid("Use a standalone TypeScript server entry for model behaviors.")
    }
    const source = read(server)
    try {
      const { compileModelBehaviors } = await import("./model-behavior.ts")
      const behaviors = compileModelBehaviors(source, server)
      const scheduled = behaviors.some(plan => plan.persistent)
      const result = extensionManifest.safeParse({
        id: metadata.name, requiredPermissions: [], ...metadata, format: 1, permissions: [],
        behaviorPermissions: metadata.permissions ?? [], behaviors,
        ...(scheduled ? { variants: [{
          id: "persistent", behavior: "openai.responses.persistent", model: "gpt-6.3-astra", deadline: "24h",
        }] } : {}),
      })
      if (!result.success) invalid("Check the extension identity, version and model behavior permissions.")
      return result.data
    } catch (error) {
      if (error instanceof CliError) throw error
      const reason = error instanceof Error ? error.message.slice(0, 380).replace(/[\p{Cc}\p{Cf}]/gu, " ") : "Check the server entry."
      invalid("Behavior compilation failed. " + reason)
    }
  }
  const workspace = (key: unknown) => typeof key === "string" && key.startsWith("workspace.")
  const service = (key: unknown) => typeof key === "string" && /^(service|channel)\./.test(key)
  const keys = Array.isArray(metadata.permissions) ? metadata.permissions : []
  const shared = keys.filter(workspace)
  const services = keys.filter(service)
  const source = {
    permissions: [], requiredPermissions: [], ...metadata, format: 1, ...(backend && { backend: parse(backend) }),
    ...((shared.length || services.length) && { permissions: keys.filter(key => !workspace(key) && !service(key)) }),
    ...(shared.length && { workspacePermissions: shared }),
    ...(services.length && { servicePermissions: services }),
  }
  const result = extensionManifest.safeParse(source)
  if (!result.success) invalidManifest(source, result.error.issues)
  if (backend === "") invalid("backend.json is empty. Add the reviewed binding or remove the file.")
  if (client !== undefined && (typeof client !== "string" || !client)) invalid("Fix openwork.json. client: Use a file name, such as client.tsx.")
  const manifest = result.data
  if (!manifest.backend && manifest.permissions.length) {
    invalid("Fix openwork.json. permissions: " + manifest.permissions.join(", ") + " is only for a service described in backend.json. To keep shared records without a service, use workspace.read.")
  }
  runtime.checkBackend(manifest)
  if (!client || typesOnly) return manifest
  const compiler: Compiler = await import(new URL("build.mjs", directory).href)
  try {
    const code = await compiler.compileClient(read, manifest, client)
    if (typeof code !== "string") {
      const result = extensionManifest.safeParse({ ...manifest, variants: code.variants })
      if (!result.success || manifest.backend || manifest.permissions.length || manifest.requiredPermissions.length) {
        invalid("Use the supported standalone Persistent variant without backend, resource or member permissions.")
      }
      return result.data
    }
    const page = typeof guest === "string" ? await compiler.compileGuest(read, guest) : undefined
    return { ...manifest, client: { abi: EXTENSION_ABI, sha256: await sha256(code), code,
      ...(page && { guest: { abi: 1, sha256: await sha256(page), code: page } }) } }
  } catch (error) {
    if (error instanceof CliError) throw error
    const reason = error instanceof Error ? error.message.slice(0, 480).replace(/[\p{Cc}\p{Cf}]/gu, " ") : "Check the client entry."
    invalid("Client compilation failed. " + reason)
  }
}

async function resolveSource(source: string, mode: "build" | "review" | "types") {
  if (/^[a-z][a-z0-9+.-]*:/i.test(source) && !/^[a-z]:[\\/]/i.test(source)) {
    if (mode === "build") invalid("Build from a local source directory.")
    return parse(await downloadRelease(source))
  }
  if (source.startsWith("//") || source.startsWith("\\\\")) invalid("Use a local source path or HTTPS.")
  const info = lstatSync(source)
  if (info.isDirectory()) {
    const read = moduleReader(source)
    const text = read("openwork.json", true)
    if (text !== undefined) return build(read, text, mode === "types")
    if (mode !== "build") return parse(read("release.json"))
  } else if (info.isFile() && mode !== "build") {
    return parse(moduleReader(dirname(source))(basename(source)))
  }
  invalid("Use a local directory with openwork.json or a regular release file.")
}

export async function loadExtension(source: string, mode: "build" | "review" | "types" = "review") {
  try {
    const release = await verifyExtensionRelease(await resolveSource(source, mode))
    const backend = runtime.checkBackend(release)
    return { release, backend, digest: await extensionDigest(release) }
  } catch (error) {
    if (error instanceof CliError) throw error
    invalid("Check the extension source, format, integrity, size, backend contract and exact resource permissions.")
  }
}

export function clientTypes(release: ExtensionRelease, sharedOnly = false) {
  if (!release.backend) invalid("A backend descriptor is required to generate a client.")
  if (sharedOnly && !release.backend.provides?.functions?.length) invalid("This provider publishes no shared functions.")
  return runtime.declarations(release, sharedOnly)
}

export function saveExtension(path: string, contents: string) {
  try {
    writeFileSync(path, contents, { flag: "wx", mode: 0o600 })
  } catch {
    throw new CliError("extension_output", "Select a new writable file with --out. Existing files are never overwritten.")
  }
}
