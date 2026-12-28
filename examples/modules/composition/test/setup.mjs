import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { publish, review } from "../../../../packages/module-host/source/build.mjs"
import { startServices } from "../services.mjs"

export const sample = fileURLToPath(new URL("../deployment.json", import.meta.url))
export async function setup(options = {}) {
  const root = await mkdtemp(join(tmpdir(), "openwork-composition-"))
  const cleanup = new AsyncDisposableStack()
  cleanup.defer(() => rm(root, { recursive: true, force: true }))
  try {
    const directory = join(root, "release")
    let config = sample
    if (options.scope && options.scope !== "local") {
      const deployment = JSON.parse(await readFile(sample, "utf8"))
      const local = path => relative(root, join(dirname(sample), path))
      deployment.organizationId = options.scope.organizationId
      deployment.services = deployment.services.map(local)
      for (const app of deployment.apps) app.modules = app.modules.map(local)
      config = join(root, "deployment.json")
      await writeFile(config, JSON.stringify(deployment))
    }
    const result = await review(config)
    await publish(result, result.digest, directory)
    const host = await startServices({ directory, digest: result.digest, ...options })
    cleanup.defer(host.close)
    return {
      ...host, directory, release: result.digest,
      env: {
        OPENWORK_UI_DIGEST: result.digest, OPENWORK_UI_RELEASE: directory,
        OPENWORK_UI_SERVICES: JSON.stringify(host.binding),
      },
      close: () => cleanup.disposeAsync(),
    }
  } catch (error) { await cleanup.disposeAsync(); throw error }
}
