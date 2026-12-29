import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { CliError } from "./io.ts"
import type { Context } from "./context.ts"
import type { ModuleFlags } from "./commands/modules.ts"
import type { DevAccount } from "./dev-account.ts"

type ReviewedBuild = {
  digest: string
  metadata: {
    organizationId: string
    apps: Array<{ name: string; version: string }>
    clients: Array<{ id: string; permissions: string[] }>
    services: Array<{ id: string; permissions: string[] }>
  }
}
type Event = { type: string; message: string; [key: string]: unknown }
type PreviewKit = {
  project(directory: string): Promise<string>
  build(file: string): Promise<ReviewedBuild>
  run(options: {
    file: string; initial: ReviewedBuild; account: DevAccount; home: string
    model?: string; whisper?: string; report: (event: Event) => void
    approve: (build: ReviewedBuild, signal?: AbortSignal) => Promise<boolean>
  }): Promise<void>
}

function digestMessage(build: ReviewedBuild): string {
  const { apps, clients, services } = build.metadata
  const names = apps.map(app => app.name + " " + app.version).join(", ")
  const grants = clients.map(client => "Client " + client.id + " (" + (client.permissions.join(", ") || "no service calls") + ")")
  const resources = services.map(service => "Server " + service.id + " (" + (service.permissions.join(", ") || "no resources") + ")")
  return [
    names, ...grants, ...resources, "Review digest " + build.digest,
    "Trusted client and server code runs locally. Real Gateway requests use this member’s grants and may incur charges.",
    "This command does not sync. Older hosted servers may provision managed providers on inventory reads.",
    "Use --once --json for the full review.",
  ].join("\n").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ")
}

export async function preview(context: Context & { flags: ModuleFlags }, directory: string): Promise<void> {
  const { flags, io, json } = context
  const { devApproval, devAccount, devWhisper, devOnce, dryRun, model } = flags
  if (devAccount !== "current") throw new CliError("usage", "Use --account current to preview a reviewed TypeScript deployment.")
  if (flags.devSync || flags.devPreview || flags.org || flags.surface || flags.epoch || flags.force || flags.baseUrl) {
    throw new CliError("usage", "Account previews use the current organization and a new local workspace. Run manifest sync separately.")
  }
  if (devApproval !== undefined && !/^[0-9a-f]{64}$/.test(devApproval)) {
    throw new CliError("usage", "Use the exact 64-character digest from dev --account current --once.")
  }
  if (devWhisper !== undefined && !devWhisper.trim()) throw new CliError("usage", "Choose a local Python executable for --whisper.")
  if (model !== undefined && !model.trim()) throw new CliError("usage", "Choose a granted provider/model pair.")
  const entry = new URL("../../module-host/dev/preview.mjs", import.meta.url)
  if (!existsSync(entry)) throw new CliError("checkout_required",
    "This preview needs an OpenWork source checkout. Run node packages/cli/bin/openwork.mjs dev there with workspace dependencies installed.")
  const kit: PreviewKit = await import(entry.href)
  const report = (event: Event) => io.out(json ? JSON.stringify(event) : event.message)
  const approve = async (build: ReviewedBuild, signal?: AbortSignal) => {
    const prompt = signal ? "Save your work before reloading. Enter approve " + build.digest + " to restart or press Enter to keep the current build." : ""
    report({ type: "review", digest: build.digest, review: build.metadata, message: [digestMessage(build), prompt].filter(Boolean).join("\n") })
    if (signal && io.approveReload) return io.approveReload(build.digest, signal)
    return !json && io.interactive && io.confirm("Approve this exact build for local use with your current account?")
  }
  const file = await kit.project(resolve(directory))
  const initial = await kit.build(file)
  if (devApproval !== undefined && initial.digest !== devApproval) {
    throw new CliError("review_changed", "The build differs from --approve. Review the current files with --once.")
  }
  if (devOnce || dryRun) {
    report({ type: "review", digest: initial.digest, review: initial.metadata, message: digestMessage(initial) })
    return
  }
  if (!devApproval && !await approve(initial)) {
    throw new CliError("approval_required", "No preview started. Use --approve with the exact reviewed digest.")
  }
  const { openDevAccount } = await import("./dev-account.ts")
  const account = await openDevAccount(context)
  await kit.run({
    file, initial, account, home: io.homeDir, model,
    whisper: devWhisper?.includes("/") ? resolve(devWhisper) : devWhisper, report, approve,
  })
}
