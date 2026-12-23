import type { Env, Hono } from "hono"
import { verifyTeamsRequest } from "./auth.js"
import { teamsConfig, type TeamsConfig } from "./config.js"
import { handleTeamsControl } from "./controls.js"
import { runTeamsDesktop } from "./desktop.js"
import { resolveTeamsActor } from "./identity.js"
import { registerTeamsAssistantRoutes } from "./routes.js"
import { runTeamsTurn } from "./runner.js"
import { createTeamsStore, type TeamsStore } from "./store.js"
import { createTeamsTransport } from "./transport.js"
import { startTeamsWorker } from "./worker.js"

const config = teamsConfig()
let queue: TeamsStore | undefined

function store(settings: TeamsConfig) {
  return queue ??= createTeamsStore(settings)
}

export function registerTeamsBot<T extends Env>(app: Hono<T>) {
  registerTeamsAssistantRoutes(app, {
    config,
    verify: verifyTeamsRequest,
    resolve: resolveTeamsActor,
    enqueue: async (turn) => config ? store(config).enqueue(turn) : false,
    control: async (turn, actor) => {
      if (config) await handleTeamsControl(turn, actor, store(config))
    },
  })
}

export function startTeamsBot() {
  if (!config) return () => {}
  const storage = store(config)
  const stop = startTeamsWorker({
    config,
    store: storage,
    transport: createTeamsTransport(config),
    resolve: resolveTeamsActor,
    run: (input) => /^\/desktop(?:\s|$)/.test(input.turn.text) ? runTeamsDesktop(input) : runTeamsTurn(input),
  })
  return () => {
    stop()
    storage.close()
    queue = undefined
  }
}
