#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

export const CLOSE_RATIO = 0.8
export const ALERT_RATIO = 0.75
export const WARN_RATIO = 0.65
export const FLEETS = {
  runner: { title: "Runner fleet", slackTitle: "Cloud runner fleet", owned: "conversations" },
  "artifact-storage": { title: "Artifact storage fleet", slackTitle: "Artifact storage fleet", owned: "artifact databases" },
}

const MB = 1024 * 1024
const mb = (bytes) => Math.round(bytes / MB).toLocaleString("en-US")
const percent = (ratio) => `${Math.round(ratio * 100)}%`

export function servingPeers(nodes) {
  if (!Array.isArray(nodes)) throw new Error("Invalid workerd peer sample")
  return new Set(nodes.filter(node => node.fresh && !node.draining && node.address).map(node => node.address)).size
}

export function assessFleet({ instances, memoryLimitBytes, leases = null, logs = {}, settings = null, fleet = FLEETS.runner }) {
  const findings = []
  const add = (level, code, text) => findings.push({ level, code, text })

  for (const instance of instances) {
    if (!memoryLimitBytes) break
    const ratio = instance.memoryBytes / memoryLimitBytes
    const size = `${percent(ratio)} of its memory (${mb(instance.memoryBytes)} of ${mb(memoryLimitBytes)} MB)`
    if (ratio >= CLOSE_RATIO) add("alert", "node_critical", `Node ${instance.id} is at ${size}. Check capacity for the ${fleet.owned} it serves.`)
    else if (ratio >= ALERT_RATIO) add("alert", "node_memory_high", `Node ${instance.id} is at ${size}.`)
    else if (ratio >= WARN_RATIO) add("warn", "node_memory_rising", `Node ${instance.id} is at ${size}.`)
  }
  if (leases && servingPeers(leases) < 2) add("alert", "peer_shortfall", "Fewer than two distinct workerd peers hold serving leases.")
  if (logs.capacityRefusals > 0) add("alert", "capacity_refusals", `${logs.capacityRefusals}${logs.capacityRefusalsCapped ? "+" : ""} requests were refused for capacity in the last ${logs.windowMinutes} minutes.`)
  if (logs.workerFailures > 0) add("alert", "worker_unhealthy", "A shared worker failed its local health check. Inspect the runner service logs.")
  if (logs.fences > 0) add("warn", "node_fenced", `${logs.fences} node stop${logs.fences === 1 ? "" : "s"} for a lost lease in the last ${logs.windowMinutes} minutes.`)

  if (instances.length > 0 && instances.length < 2) add("alert", "single_node", "Only one node is running: there is no failover.")

  if (settings && settings.shutdownGraceSeconds < 60) add("warn", "setting_shutdown_grace", "Allow at least 60 seconds for shutdown.")
  const order = { alert: 0, warn: 1 }
  findings.sort((a, b) => order[a.level] - order[b.level])
  const level = findings.some((finding) => finding.level === "alert") ? "alert" : findings.length > 0 ? "warn" : "ok"
  return { level, findings }
}

/** The summary as Markdown: findings, then each node's memory. */
export function renderSummary({ level, findings }, { instances, memoryLimitBytes }, fleet = FLEETS.runner) {
  const title = level === "alert" ? `${fleet.title} needs attention` : level === "warn" ? `${fleet.title}: warnings` : `${fleet.title} is healthy`
  const lines = [`### ${title}`, ""]
  for (const finding of findings) lines.push(`- ${finding.level === "alert" ? "**Alert:**" : "Warning:"} ${finding.text}`)
  if (findings.length > 0) lines.push("")
  lines.push("| Node | Memory (MB) | Of limit |", "| --- | ---: | ---: |")
  for (const instance of [...instances].sort((a, b) => b.memoryBytes - a.memoryBytes)) {
    lines.push(`| ${instance.id} | ${mb(instance.memoryBytes)} | ${memoryLimitBytes ? percent(instance.memoryBytes / memoryLimitBytes) : "?"} |`)
  }
  return lines.join("\n")
}

/** What a public run log may say: how many findings, never which node or setting. */
export function publicSummary({ level, findings }, fleet = FLEETS.runner) {
  const alerts = findings.filter((finding) => finding.level === "alert").length
  const warnings = findings.length - alerts
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`
  if (level === "ok") return `${fleet.title} check: healthy.`
  const counts = [alerts > 0 ? plural(alerts, "alert") : "", warnings > 0 ? plural(warnings, "warning") : ""].filter(Boolean).join(", ")
  return `${fleet.title} check: ${counts}. The detail is in Slack; for a fresh reading run .github/scripts/workerd-fleet-health.mjs by hand.`
}

/** The standing warnings as one Slack message, sent once a day. */
export function slackWarningsText({ findings }, fleet = FLEETS.runner) {
  const warnings = findings.filter((finding) => finding.level === "warn").map((finding) => `• ${finding.text}`)
  return [`:warning: *${fleet.slackTitle}: warnings*`, ...warnings].join("\n")
}

/** The alert as one Slack message: only what needs action. */
export function slackText({ findings }, runUrl, fleet = FLEETS.runner) {
  const alerts = findings.filter((finding) => finding.level === "alert").map((finding) => `• ${finding.text}`)
  return [`:rotating_light: *${fleet.slackTitle} needs attention*`, ...alerts, runUrl ? `<${runUrl}|Details>` : ""].filter(Boolean).join("\n")
}

/** Each instance's highest value across a Render metric's series. */
export function highestPerInstance(series) {
  const highest = new Map()
  for (const entry of Array.isArray(series) ? series : []) {
    const instance = entry.labels?.find((label) => label.field === "instance")?.value
    if (typeof instance !== "string") continue
    const id = instance.split("-").at(-1)
    for (const point of entry.values ?? []) {
      if (typeof point.value === "number") highest.set(id, Math.max(highest.get(id) ?? 0, point.value))
    }
  }
  return [...highest].map(([id, memoryBytes]) => ({ id, memoryBytes }))
}

async function main() {
  const { RENDER_API_KEY: key, RENDER_SERVICE_ID: service, FLEET_SAMPLE_FILE, SLACK_WEBHOOK_URL, RUN_URL, GITHUB_ACTIONS, GITHUB_STEP_SUMMARY, GITHUB_OUTPUT } = process.env
  if (!key || !service) throw new Error("RENDER_API_KEY and RENDER_SERVICE_ID are required")
  const fleetKey = process.env.FLEET || "runner"
  if (!Object.hasOwn(FLEETS, fleetKey)) throw new Error(`FLEET must be one of ${Object.keys(FLEETS).join(", ")}`)
  const fleet = FLEETS[fleetKey]
  const windowMinutes = Number(process.env.WINDOW_MINUTES ?? 20)
  const now = Date.now()
  const start = new Date(now - windowMinutes * 60_000).toISOString()
  const end = new Date(now).toISOString()
  const render = async (path, params = {}) => {
    const url = new URL(`https://api.render.com/v1/${path}`)
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value))
    const response = await fetch(url, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`Render ${path} answered ${response.status}`)
    return response.json()
  }

  const details = await render(`services/${service}`)
  const range = { resource: service, startTime: start, endTime: end, resolutionSeconds: 300 }
  const instances = highestPerInstance(await render("metrics/memory", range))
  const limit = await render("metrics/memory-limit", range)
  const memoryLimitBytes = limit?.[0]?.values?.at(-1)?.value ?? null
  const count = async (text) => {
    const found = await render("logs", { ownerId: details.ownerId, resource: service, startTime: start, endTime: end, text, limit: 100 })
    return Array.isArray(found.logs) ? found.logs.length : 0
  }
  const refusedByHost = await count("CapacityExhausted")
  const refusedByRouter = await count("capacity_exhausted")
  const capacityRefusals = refusedByHost + refusedByRouter
  const fences = await count("SELF-FENCE")
  const workerFailures = await count("Shared worker health failed")
  const leases = FLEET_SAMPLE_FILE ? JSON.parse(readFileSync(FLEET_SAMPLE_FILE, "utf8")) : null
  const input = {
    fleet,
    instances,
    memoryLimitBytes,
    leases,
    logs: { capacityRefusals, capacityRefusalsCapped: refusedByHost >= 100 || refusedByRouter >= 100, fences, workerFailures, windowMinutes },
    settings: {
      shutdownGraceSeconds: details.serviceDetails?.maxShutdownDelaySeconds ?? 0,
    },
  }
  if (instances.length === 0) throw new Error("Render returned no memory series for the fleet")
  const result = assessFleet(input)
  // Actions logs and summaries of this repository are public: counts there, the detail to Slack or a local terminal.
  const summary = GITHUB_ACTIONS === "true" ? publicSummary(result, fleet) : renderSummary(result, input, fleet)
  console.log(summary)
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${summary}\n`)
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `level=${result.level}\n`)
  const post = async (text) => {
    const posted = await fetch(SLACK_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15_000) }).catch(() => null)
    if (!posted?.ok) console.log("::warning::The Slack message could not be posted.")
  }
  if (result.level === "alert" && SLACK_WEBHOOK_URL && process.env.NOTIFY !== "false") await post(slackText(result, RUN_URL, fleet))
  const warned = result.findings.some((finding) => finding.level === "warn")
  if (warned && SLACK_WEBHOOK_URL && process.env.NOTIFY_WARNINGS === "true") await post(slackWarningsText(result, fleet))
  if (result.level !== "ok" && !SLACK_WEBHOOK_URL && GITHUB_ACTIONS === "true") {
    console.log("::notice title=Fleet findings not delivered::no Slack webhook is set on the celld-production environment, so this run's detail went nowhere.")
  }
  if (result.level === "alert") process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // A check that cannot run is not an all-clear: fail, with the reason and nothing from the responses.
    console.error(`::error::The fleet check could not run: ${error instanceof Error ? error.message : "unknown error"}`)
    process.exitCode = 2
  })
}
