import { getToolName } from "ai"
import type { AnyToolPart } from "@/lib/tool-aggregate"
import { t } from "@/i18n"

const publicSuffixes = new Set([
  "app", "au", "biz", "ca", "ch", "co", "com", "de", "dev", "edu", "es",
  "eu", "fr", "gov", "info", "io", "it", "jp", "me", "mil", "net", "nl",
  "no", "nz", "org", "se", "uk", "us", "xyz",
])
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function publicHost(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\/[a-z0-9.-]+(?=[/?#]|$)/i.test(value) || /[\s\\]/.test(value)) return null
  const url = URL.parse(value)
  if (!url) return null
  const host = url.hostname.replace(/\.$/, "")
  const labels = host.split(".")
  const suffix = labels.at(-1)
  return host.length <= 253 && labels.length >= 2 && suffix && publicSuffixes.has(suffix)
    && labels.every(label => dnsLabel.test(label) && !label.startsWith("xn--")) ? host.replace(/^www\.(?=[^.]+\.)/, "") : null
}

function urlField(value: unknown): unknown {
  return value && typeof value === "object" && "url" in value ? value.url : undefined
}

function browserResult(part: AnyToolPart): unknown {
  if (part.state !== "output-available") return undefined
  if (typeof part.output !== "string") return part.output
  if (part.output.length > 16384) return undefined
  try {
    return JSON.parse(part.output)
  } catch {
    return undefined
  }
}

export function isBrowserStep(part: AnyToolPart): boolean {
  const name = getToolName(part)
  if (name.startsWith("browser_")) return true
  return name === "computer_run" && typeof part.input === "object" && part.input !== null && "surface" in part.input && part.input.surface === "browser"
}

export function browserActivityLabel(parts: readonly AnyToolPart[], running: boolean): string | null {
  let count = 0
  const hosts = new Set<string | null>()
  for (const part of parts) {
    const name = getToolName(part)
    if (!isBrowserStep(part)) continue
    count += 1
    const navigation = name === "browser_open" || name === "browser_navigate"
    const urls = navigation ? [urlField(part.input)] : []
    if (navigation || name === "browser_observe" || name === "browser_extract" || name === "browser_act") {
      const output = browserResult(part)
      urls.push(urlField(output))
      if (name === "browser_act" && output && typeof output === "object" && "observation" in output) {
        urls.push(urlField(output.observation))
      }
    }
    for (const url of urls) {
      if (url !== undefined) hosts.add(publicHost(url))
    }
  }
  if (!count) return null
  const host = hosts.size === 1 ? hosts.values().next().value : null
  return (running ? (host ? t("session.using_the_browser_on_actions", { count: count, host }) : t("session.using_the_browser_actions", { count: count })) : (host ? t("session.used_the_browser_on_actions", { count: count, host }) : t("session.used_the_browser_actions", { count: count })))
}
