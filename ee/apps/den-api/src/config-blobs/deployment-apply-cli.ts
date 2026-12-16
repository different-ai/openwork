import { readFile } from "node:fs/promises"
import { CONFIG_SECRET_ENV_NAMESPACE } from "./env-secrets.js"

async function run() {
  const [verb, flag, file, ...extra] = process.argv.slice(2)
  if ((verb !== "plan" && verb !== "apply") || flag !== "--file" || !file || extra.length) {
    throw new Error("Usage: den-config plan|apply --file <path>")
  }
  const contents = await readFile(file, "utf8").catch(() => { throw new Error("Cannot read the configuration file.") })
  process.env.DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST ??= `${CONFIG_SECRET_ENV_NAMESPACE}*`
  const { applyDeploymentConfig } = await import("./deployment-apply.js")
  const { status, summary, skipped, blocked, errors, warnings, changeRequestId } = await applyDeploymentConfig({
    contents, mode: "merge", allowDelete: false, dryRun: verb === "plan", requireComplete: true,
  })
  return { status, summary, skipped, blocked, errors, warnings, changeRequestId }
}

const output = process.stdout.write.bind(process.stdout)
// stdout carries the one result line; everything the job logs goes to stderr.
process.stdout.write = process.stderr.write.bind(process.stderr)
console.log = console.info = console.error
const result = await run().catch((error: unknown) => ({
  status: "failed", summary: null, skipped: [], blocked: [], warnings: [], changeRequestId: null,
  errors: [error instanceof Error && /^(Usage:|Cannot read the configuration file\.)/.test(error.message)
    ? error.message : "Could not run Den configuration. Check the job environment and database connection."],
}))
const code = result.status === "unchanged" ? 0 : result.status === "planned" || result.status === "applied" ? 2 : 1
output(`${JSON.stringify(result)}\n`, () => process.exit(code))
