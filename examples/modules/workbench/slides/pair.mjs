import { randomUUID } from "node:crypto"
import { provide, pack, person } from "../contracts.mjs"

export const screenActions = ["player.open@1", "player.report@1", "player.listen@1", "player.close@1"]
export const screens = pack("screens", {
  invite: provide("Open a separate playback screen", {}, async ctx => {
    person(ctx)
    return ctx.invoke("pair", { player: randomUUID() })
  }, { cache: false }),
})

export function bindScreen(host, org, actor, app) {
  host.install(org, app, { allowed: screenActions })
  host.bind(org, "screens", "pair", ({ player }) => ({
    player, credential: host.issue({ org, actor, app, actions: screenActions, ttl: 30 * 60_000 }),
  }))
}
