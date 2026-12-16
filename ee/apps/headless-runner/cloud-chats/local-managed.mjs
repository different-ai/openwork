import { join } from "node:path"
import { loadSandboxImageSdk, prepareSandboxGuestImage } from "../../../../apps/server/src/packaged-sandbox-assets.ts"
import { createSandboxToolHost, SandboxToolError } from "../../../../apps/server/src/sandbox-tool-host.ts"
import { sandboxResources } from "../../../../apps/server/src/sandbox-resources.ts"
import { destroyScope } from "../../../../packages/sandbox/src/index.ts"
import { createMicrosandboxProvider } from "../../../../packages/sandbox-microsandbox/src/index.ts"
import { configureManagedSandbox, createManagedSandbox } from "../../den-api/src/computers/managed-sandbox.ts"
import { installOfficeTools, prepareOfficeTools } from "./local-office.mjs"
import { diskWorkspaceStore } from "./workspace-store.mjs"

export async function startLocalManagedSandbox({ root, scope, officeTools = false }) {
  const sdk = await loadSandboxImageSdk()
  const office = officeTools ? await prepareOfficeTools() : null
  const image = office?.image ?? await prepareSandboxGuestImage(sdk)
  const guests = createMicrosandboxProvider({ image, network: { egress: "none" } })
  const created = []
  const provider = {
    ...guests,
    async create(spec, opts) {
      const handle = await guests.create({ ...spec, resources: sandboxResources() }, opts)
      created.push(handle)
      if (!office) return handle
      try {
        await installOfficeTools(guests, handle, office.wheels)
      } catch (error) {
        await guests.destroy(handle, { timeoutMs: 30_000 }).catch(() => undefined)
        throw error
      }
      return handle
    },
  }
  const workspaces = join(root, "cloud-workspaces")
  configureManagedSandbox(createManagedSandbox({
    provider, scope, blobs: diskWorkspaceStore(workspaces),
    createToolHost: createSandboxToolHost,
    isToolFailure: error => error instanceof SandboxToolError,
  }))
  let closing
  return {
    provider, scope, created, workspaces, image,
    close() {
      return closing ??= (async () => {
        configureManagedSandbox(null)
        const { failed } = await destroyScope(provider, scope, { timeoutMs: 30_000 })
        if (failed.length) throw failed[0].error
      })()
    },
  }
}
