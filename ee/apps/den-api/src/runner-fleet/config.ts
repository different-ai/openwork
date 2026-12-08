export type RunnerFleetTarget = { host: string; port: number }
export type RunnerFleetConfig = { host: "celld" | "workerd"; targets: RunnerFleetTarget[]; nodeMemoryBytes: number | null }

const DEFAULT_PORT = { celld: 8081, workerd: 7000 }
const MAX_TARGETS = 16
const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/

function port(value: string | undefined, fallback: number): number | null {
  if (value === undefined || value === "") return fallback
  if (!/^\d{1,5}$/.test(value)) return null
  const parsed = Number(value)
  return parsed >= 1 && parsed <= 65_535 ? parsed : null
}

export function runnerFleetHost(env: Record<string, string | undefined> = process.env): RunnerFleetConfig["host"] | null {
  const host = env.DEN_HEADLESS_FLEET_HOST?.trim() ?? "celld"
  return host === "celld" || host === "workerd" ? host : null
}

export function runnerFleetConfig(env: Record<string, string | undefined> = process.env): RunnerFleetConfig | null {
  const hosts = env.DEN_HEADLESS_FLEET_STATE_HOST?.trim()
  const host = runnerFleetHost(env)
  if (!hosts || !host) return null
  const defaultPort = port(env.DEN_HEADLESS_FLEET_STATE_PORT?.trim(), DEFAULT_PORT[host])
  if (defaultPort === null) return null
  const targets: RunnerFleetTarget[] = []
  for (const entry of hosts.split(",").map((value) => value.trim()).filter(Boolean)) {
    const [host, ownPort, ...rest] = entry.split(":")
    const resolved = port(ownPort, defaultPort)
    if (!host || rest.length > 0 || !HOST.test(host) || resolved === null) return null
    targets.push({ host: host.toLowerCase(), port: resolved })
  }
  if (targets.length === 0 || targets.length > MAX_TARGETS) return null
  const megabytes = env.DEN_HEADLESS_FLEET_NODE_MEMORY_MB?.trim()
  const memory = megabytes && /^\d{1,7}$/.test(megabytes) && Number(megabytes) > 0 ? Number(megabytes) * 1024 * 1024 : null
  return { host, targets, nodeMemoryBytes: host === "celld" ? memory : null }
}
