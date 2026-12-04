import { RUNNER_FLEET_NODE_LIMIT, type AdminRunnerFleet, type RunnerFleetNode, type WorkerdFleetNode } from "@openwork/types/den/admin-runner-fleet"
import type { RunnerFleetConfig } from "./config.js"
import { fleetFromNodes, fleetFromReadiness, nodeFromState, unreachableNode } from "./state.js"

export type RunnerFleetReaderDeps = {
  resolve: (host: string) => Promise<string[]>
  fetch: typeof fetch
  now: () => Date
}

const STATE_TIMEOUT_MS = 2_500
const MAX_STATE_CHARS = 16 * 1024 * 1024
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/

type Address = { ip: string; port: number }

function request(address: Address, path: "/state" | "/ready", deps: RunnerFleetReaderDeps) {
  return deps.fetch(`http://${address.ip}:${address.port}${path}`, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(STATE_TIMEOUT_MS),
  })
}

function requestError(error: unknown) {
  const name = error instanceof Error ? error.name : ""
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "unreachable"
}

async function readReadiness(address: Address, id: string, deps: RunnerFleetReaderDeps): Promise<WorkerdFleetNode> {
  try {
    const response = await request(address, "/ready", deps)
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 200) return { id, state: "serving", error: null }
    if (response.status === 503) return { id, state: "not_ready", error: null }
    return { id, state: "unreachable", error: `http_${response.status}` }
  } catch (error) {
    return { id, state: "unreachable", error: requestError(error) }
  }
}

async function readNode(address: Address, id: string, limitBytes: number | null, deps: RunnerFleetReaderDeps): Promise<RunnerFleetNode> {
  try {
    const response = await request(address, "/state", deps)
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return unreachableNode(id, `http_${response.status}`, limitBytes)
    }
    if (Number(response.headers.get("content-length") ?? 0) > MAX_STATE_CHARS) {
      await response.body?.cancel().catch(() => undefined)
      return unreachableNode(id, "state_too_large", limitBytes)
    }
    const body = await response.text()
    if (body.length > MAX_STATE_CHARS) return unreachableNode(id, "state_too_large", limitBytes)
    return nodeFromState(id, JSON.parse(body), limitBytes)
  } catch (error) {
    return unreachableNode(id, error instanceof Error && error.name === "SyntaxError" ? "invalid_state" : requestError(error), limitBytes)
  }
}

export async function readRunnerFleet(config: RunnerFleetConfig, deps: RunnerFleetReaderDeps): Promise<AdminRunnerFleet> {
  const found = new Map<string, Address>()
  let failed = 0
  await Promise.all(config.targets.map(async (target) => {
    try {
      const ips = IPV4.test(target.host) || target.host === "localhost" ? [target.host] : await deps.resolve(target.host)
      for (const ip of ips) if (IPV4.test(ip) || ip === "localhost") found.set(`${ip}:${target.port}`, { ip, port: target.port })
    } catch {
      failed += 1
    }
  }))
  const addresses = [...found.values()].sort((a, b) => a.ip.localeCompare(b.ip) || a.port - b.port).slice(0, RUNNER_FLEET_NODE_LIMIT)
  const shared = new Set(addresses.map((address) => address.ip)).size < addresses.length
  const id = (address: Address) => shared ? `${address.ip}:${address.port}` : address.ip
  const error = addresses.length === 0 ? (failed > 0 ? "dns_failed" : "no_nodes") : null
  if (config.host === "workerd") {
    const nodes = await Promise.all(addresses.map((address) => readReadiness(address, id(address), deps)))
    return fleetFromReadiness(nodes, deps.now(), error)
  }
  const nodes = await Promise.all(addresses.map((address) => readNode(address, id(address), config.nodeMemoryBytes, deps)))
  return fleetFromNodes(nodes, deps.now(), error)
}
