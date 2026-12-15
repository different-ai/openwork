import { join } from "node:path"
import { loadSandboxImageSdk, prepareSandboxGuestImage } from "../../../../apps/server/src/packaged-sandbox-assets.ts"
import { createSandboxToolHost, SandboxToolError } from "../../../../apps/server/src/sandbox-tool-host.ts"
import { destroyScope } from "../../../../packages/sandbox/src/index.ts"
import { createMicrosandboxProvider } from "../../../../packages/sandbox-microsandbox/src/index.ts"
import { configureManagedSandbox, createManagedSandbox } from "../../den-api/src/computers/managed-sandbox.ts"
import { diskWorkspaceStore } from "./workspace-store.mjs"

export async function startLocalManagedSandbox({ root, scope }) {
  const image = await prepareSandboxGuestImage(await loadSandboxImageSdk())
  const guests = createMicrosandboxProvider({ image, network: { egress: "none" } })
  const created = []
  const provider = {
    ...guests,
    async create(spec, opts) {
      const handle = await guests.create(spec, opts)
      created.push(handle)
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
    provider, scope, created, workspaces,
    close() {
      return closing ??= (async () => {
        configureManagedSandbox(null)
        const { failed } = await destroyScope(provider, scope, { timeoutMs: 30_000 })
        if (failed.length) throw failed[0].error
      })()
    },
  }
}
