import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHost, listen, connect } from "../../../../packages/module-host/index.mjs"
import { publicNames } from "../contracts.mjs"

export const rejected = code => error => error.code === code

export async function fixture(t, modules, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "openwork-modules-"))
  let now = Date.UTC(2026, 11, 28, 14)
  const filename = join(root, "modules.sqlite")
  const actions = publicNames(modules)
  const accounts = options.accounts ?? { owner: "person", editor: "person", reviewer: "person", guest: "person", helper: "agent", timer: "service" }
  const environment = { root, filename, actions, accounts,
    get now() { return now }, advance(ms) { now += ms },
    get origin() { return server.origin },
    get host() { return host },
    get settings() { return settings },
    setup, start, stop,
    issue(actor = "owner", app = "desk", scopes = actions, org = "tenant", extra = {}) {
      return host.issue({ org, actor, app, actions: scopes, ...extra })
    },
    client(...args) { return connect(server.origin, this.issue(...args)) },
  }
  const settings = { defaults: [], permitted: actions, ...options.config }
  let host, server
  function setup(org, config = settings) {
    host.configure(org, config)
    for (const [actor, kind] of Object.entries(accounts)) host.account(org, actor, {
      kind, member: kind === "person" ? actor : "owner", allowed: config.permitted,
    })
    for (const app of ["desk", "phone", "terminal", "worker"]) host.install(org, app, { allowed: config.permitted })
  }
  async function start() {
    host = createHost({ filename, clock: () => now })
    for (const module of modules) host.register(module)
    options.register?.(host, environment)
    server = await listen(host, { onError: error => t.diagnostic(String(error.stack)), assets: options.assets })
  }
  async function stop() {
    if (server) await server.close()
    host?.close()
    host = server = undefined
  }
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }) })
  await start()
  setup("tenant")
  return environment
}
