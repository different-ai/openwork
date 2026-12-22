import "./load-env.js"
import * as fs from "node:fs"
import * as http from "node:http"
import * as https from "node:https"
import { createSentryDelivery, observeSentryRequest, sentryTransportProtocol } from "@openwork-ee/utils/observability"
import { init, makeNodeTransport } from "@sentry/hono/node"
import { flush, httpIntegration } from "@sentry/node"

const dsn = process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID ? undefined : process.env.SENTRY_DSN?.trim()
const defaultTracesSampleRate = 0.01

type SentryStructuredLogLevel = "debug" | "info" | "warn" | "error"
type SentryLogLevel = SentryStructuredLogLevel | "off"

const logLevelPriority: Record<SentryStructuredLogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

export const isSentryEnabled = Boolean(dsn)

export function parseUnitIntervalEnv(value: string | undefined, envKey: string, fallback: number) {
  const trimmed = value?.trim()
  if (!trimmed) {
    return fallback
  }

  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`${envKey} must be a number from 0 through 1`)
  }
  return parsed
}

export function parseSentryLogLevel(value: string | undefined): SentryLogLevel {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) {
    return "warn"
  }

  switch (normalized) {
    case "debug":
    case "info":
    case "warn":
    case "error":
    case "off":
      return normalized
    default:
      throw new Error("SENTRY_LOG_LEVEL must be one of debug, info, warn, error, off")
  }
}

export const sentryTracesSampleRate = parseUnitIntervalEnv(
  process.env.SENTRY_TRACES_SAMPLE_RATE,
  "SENTRY_TRACES_SAMPLE_RATE",
  defaultTracesSampleRate,
)
export const sentryLogLevel = parseSentryLogLevel(process.env.SENTRY_LOG_LEVEL)

export function shouldEmitSentryLog(level: SentryStructuredLogLevel) {
  if (sentryLogLevel === "off") {
    return false
  }
  return logLevelPriority[level] >= logLevelPriority[sentryLogLevel]
}

function healthPath(urlPath: string) {
  const path = urlPath.split(/[?#]/u, 1)[0]
  return path === "/health" || path === "/ready"
}

const delivery = dsn ? createSentryDelivery({
  service: "gateway",
  revision: process.env.RENDER_GIT_COMMIT,
  now: () => performance.now(),
  unixNow: () => Date.now(),
  write: (line) => fs.writeSync(2, line + "\n"),
}) : undefined

if (dsn && delivery) {
  type TransportOptions = Parameters<typeof makeNodeTransport>[0]
  const transport = (options: TransportOptions): ReturnType<typeof makeNodeTransport> => {
    const protocol = options.httpModule ? undefined : sentryTransportProtocol(options.url)
    if (!protocol) return delivery.wrap(makeNodeTransport(options))

    const nativeModule = protocol === "https:" ? https : http
    const adapter: NonNullable<TransportOptions["httpModule"]> = {
      request(opts, callback) {
        const request = typeof opts === "string" || opts instanceof URL
          ? nativeModule.request(opts, callback)
          : nativeModule.request(opts, callback)
        observeSentryRequest(request)
        return request
      },
    }
    return delivery.wrap(makeNodeTransport({ ...options, httpModule: adapter }), true)
  }

  init({
    dsn,
    transport,
    tracesSampleRate: sentryTracesSampleRate,
    enableLogs: sentryLogLevel !== "off",
    sendDefaultPii: false,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      queryParams: false,
      genAI: { inputs: false, outputs: false },
      stackFrameVariables: false,
    },
    integrations(defaults) {
      return [
        ...defaults.filter((integration) => integration.name !== "Http"),
        httpIntegration({
          ignoreIncomingRequests: (urlPath) => healthPath(urlPath),
          maxIncomingRequestBodySize: "none",
          ignoreIncomingRequestBody: () => true,
        }),
      ]
    },
  })
  delivery.startReporting((tick, ms) => {
    const timer = setInterval(tick, ms)
    timer.unref()
    return () => clearInterval(timer)
  })
}

export async function flushSentryForShutdown(timeoutMs: number): Promise<boolean> {
  if (!delivery) return flush(timeoutMs)
  return delivery.observeShutdown("flush", timeoutMs, () => flush(timeoutMs))
}
