import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const cli = fileURLToPath(new URL("../../../packages/cli/bin/openwork.mjs", import.meta.url))
const run = promisify(execFile)

export async function saveSnapshot(folder, { token, openworkUrl }) {
  const { stdout } = await run(process.execPath, [cli, "inspect", "ui", "--json"], {
    env: { OPENWORK_SERVER_TOKEN: token, OPENWORK_SERVER_URL: openworkUrl },
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
  })
  const name = JSON.parse(stdout).state?.app?.name
  if (typeof name !== "string" || !name) throw new Error("No active app.")
  const file = join(folder, "ui-" + Date.now() + "-" + randomUUID() + ".json")
  await writeFile(file, stdout, { mode: 0o600, flag: "wx" })
  return { file, name }
}
