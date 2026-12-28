import { createHost, listen } from "../../../../packages/module-host/index.mjs"
import { bindModel, gateway } from "../gateway.mjs"
import { fixtureModel } from "../model-fixture.mjs"

export async function correctionService() {
  const cleanup = new AsyncDisposableStack()
  try {
    const host = createHost()
    cleanup.defer(host.close)
    const org = "team", actor = "writer", app = "composer"
    const permitted = ["gateway.correct@1", "gateway.usage@1"]
    const routes = [{ name: "local", access: "private", purpose: ["correct"], cents: 4 }]
    host.register(gateway)
    host.configure(org, { permitted, rules: { gateway: { privateOnly: true, cap: 4, preferEconomyAt: 4, routes } } })
    host.account(org, actor, { kind: "person", member: actor, allowed: permitted })
    host.install(org, app, { allowed: permitted })
    const issue = action => host.issue({ org, actor, app, actions: [action] })
    const calls = []
    const model = await fixtureModel({
      onRequest: call => calls.push(call),
      output: () => "Please send the project notes by tomorrow morning.",
    })
    cleanup.defer(model.close)
    bindModel(host, org, "local", { ...model, access: "private" })
    const server = await listen(host)
    cleanup.defer(server.close)
    const reporter = issue("gateway.usage@1")
    return {
      calls, binding: { name: "proofreader", token: issue("gateway.correct@1"), scope: "local", origin: server.origin },
      usage: () => host.invoke(reporter, "gateway.usage@1", {}),
      close: () => cleanup.disposeAsync(),
    }
  } catch (error) { await cleanup.disposeAsync(); throw error }
}
