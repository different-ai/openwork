import "../observability/preload.js"
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

const EXIT: Record<string, number> = { unchanged: 0, planned: 0, applied: 0, invalid: 2, blocked: 3, failed: 1 }

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      file: { type: "string" },
      mode: { type: "string" },
      "allow-delete": { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
    strict: true,
  })
  const file = values.file ?? process.env.OPENWORK_CONFIG_FILE
  const mode = values.mode ?? process.env.OPENWORK_CONFIG_MODE ?? "merge"
  if (!file) throw new Error("Give the config file with --file <path> or OPENWORK_CONFIG_FILE.")
  if (mode !== "merge" && mode !== "mirror") throw new Error("--mode is merge or mirror.")
  const contents = readFileSync(file, "utf8")

  const { applyDeploymentConfig } = await import("./deployment-apply.js")
  const result = await applyDeploymentConfig({
    contents,
    mode,
    allowDelete: values["allow-delete"] ?? process.env.OPENWORK_CONFIG_ALLOW_DELETE === "true",
    dryRun: values["dry-run"] ?? false,
  })
  process.stdout.write(`${JSON.stringify({ event: "deployment_config", file, ...result })}\n`)
  return EXIT[result.status] ?? 1
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${JSON.stringify({ event: "deployment_config", status: "failed", errors: [error instanceof Error ? error.message : String(error)] })}\n`)
    process.exit(1)
  },
)
