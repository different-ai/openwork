import { extensionCatalog, extensionChange, type ExtensionRelease } from "#extension-schema"
import { api } from "../api.ts"
import { noArgs, oneArg, openSession, type Context } from "../context.ts"
import { clientTypes, loadExtension, saveExtension } from "../extension-source.ts"
import { CliError } from "../io.ts"
import { field } from "../json.ts"
import { emit, table } from "../output.ts"

const path = "/v1/org/extensions"
type ChangeContext = Context & { flags: { devApproval?: string } }

async function inspect(context: Context, mode: "build" | "review") {
  const { io, flags, json } = context
  if (mode === "build" && !flags.out) throw new CliError("usage", "Specify a new release file with --out.")
  const { release, backend, digest } = await loadExtension(oneArg(context, "source"), mode)
  const { id, name, version, permissions, requiredPermissions, client } = release
  const output = flags.dryRun ? undefined : flags.out
  if (output) saveExtension(output, JSON.stringify(release))
  const review = output
    ? "Inspect the entire saved release, including client.code and backend.descriptor, before approving."
    : "Use --out <new-file> to inspect the full release before approval."
  const trust = client ? "Native client code runs with full page privileges in signed-in sessions." : "Backend only."
  const report = {
    id, name, version, permissions, requiredPermissions, digest, output, review, trust,
    client: client && { abi: client.abi, sha256: client.sha256, bytes: Buffer.byteLength(client.code) },
    backend: backend && { binding: release.backend?.binding, digest: backend.digest, actions: backend.actions, tools: backend.tools },
  }
  emit(io, json, report, [
    name + " (" + id + " " + version + ")", trust,
    "Member permissions required  " + (requiredPermissions.join(", ") || "all enabled members"),
    "Backend permissions  " + (permissions.join(", ") || "none"),
    ...(client ? ["Client SHA-256  " + client.sha256] : []),
    ...(backend ? ["Binding  " + release.backend?.binding, "Descriptor digest  " + backend.digest,
      "Actions  " + backend.actions.join(", "), "Declared tools  " + (backend.tools.join(", ") || "none")] : []),
    "Release digest  " + digest, review,
  ].join("\n"))
}

export const build = (context: Context) => inspect(context, "build")
export const review = (context: Context) => inspect(context, "review")

export async function client(context: Context) {
  const { io, flags, json } = context
  if (!flags.out) throw new CliError("usage", "Specify a new .d.ts file with --out.")
  const { release } = await loadExtension(oneArg(context, "source"), "types")
  const declarations = clientTypes(release)
  if (!flags.dryRun) saveExtension(flags.out, declarations)
  emit(io, json, { id: release.id, output: flags.out, dryRun: flags.dryRun },
    flags.dryRun ? "Would generate client declarations." : "Generated declarations for openwork:backend.")
}

async function catalog(context: Context) {
  if (!context.flags.org) throw new CliError("usage", "Specify the immutable organization ID with --org.")
  const session = await openSession(context)
  if (session.orgId !== context.flags.org) throw new CliError("usage", "Use the organization ID instead of its slug.")
  const result = extensionCatalog.safeParse(await api(context.io, session, "GET", path + "/source"))
  if (!result.success || result.data.organizationId !== session.orgId) {
    throw new CliError("unexpected_response", "The API did not return a valid extension catalog for this organization.")
  }
  return { session, data: result.data }
}

export async function list(context: Context) {
  noArgs(context)
  const { data } = await catalog(context)
  emit(context.io, context.json, data, table(["ID", "VERSION", "REVISION", "DIGEST"],
    data.installations.map(pin => [pin.id, pin.version, pin.revision, pin.digest])))
}

async function change(context: ChangeContext, mode: "install" | "remove") {
  const { io, flags, json } = context
  const source = oneArg(context, mode === "install" ? "source" : "extension ID")
  const approvedDigest = flags.devApproval
  if (!flags.org || !approvedDigest || !/^[a-f0-9]{64}$/.test(approvedDigest)) {
    throw new CliError("usage", "Specify --org <id> and --approve <reviewed-release-digest>.")
  }
  let id = source
  let release: ExtensionRelease | null = null
  if (mode === "install") {
    const loaded = await loadExtension(source)
    if (loaded.digest !== approvedDigest) throw new CliError("approval_mismatch", "The extension differs from the approved release. Review it again.")
    release = loaded.release
    id = release.id
  }
  const { session, data } = await catalog(context)
  const current = data.installations.find(pin => pin.id === id)
  if (!release && current?.digest !== approvedDigest) {
    throw new CliError("approval_mismatch", "The installed extension is absent or changed. List installed releases again.")
  }
  const { organizationId } = data
  const expectedRevision = current?.revision ?? 0
  const body = extensionChange.parse({ organizationId, id, expectedRevision, approvedDigest, release })
  const summary = { organizationId, id, expectedRevision, approvedDigest, mode }
  if (flags.dryRun) return emit(io, json, { ...summary, dryRun: true }, "Would " + mode + " " + id + " in " + organizationId + ".")
  const revision = field(await api(io, session, "PUT", path, body), "revision")
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision <= expectedRevision) {
    throw new CliError("unexpected_response", "The API did not confirm the change. Check installed versions before retrying.")
  }
  emit(io, json, { ...summary, revision }, (release ? "Installed " : "Removed ") + id + " in " + organizationId + " at revision " + revision + ".")
}

export const install = (context: ChangeContext) => change(context, "install")
export const remove = (context: ChangeContext) => change(context, "remove")
