import type { ComputerProviderConfig } from "@openwork-ee/headless-computer"
import { dirname, join } from "node:path"
import { z } from "zod"
import { parseDsn, type ErrorReportingConfig } from "./error-reporting.js"

function isSafeUrl(value: string) {
  const url = new URL(value)
  if (url.protocol === "https:") return true
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
}
const safeUrl = z
  .url()
  .refine(isSafeUrl, "must be https (http is allowed only for loopback hosts)")
  .transform((value) => value.replace(/\/+$/, ""))
const denUrl = safeUrl

const csv = z
  .string()
  .optional()
  .transform((value) => (value ? value.split(",").map((item) => item.trim()).filter(Boolean) : []))

const optionalText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)

const telemetryDenOrigin = safeUrl
  .refine((value) => {
    const url = new URL(value)
    return !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash
  }, "must be the trusted Den API origin, without credentials, a path, query or fragment")
  .transform((value) => new URL(value).origin)

const configSchema = z.object({
  HEADLESS_API_TOKEN: z.string().min(32, "HEADLESS_API_TOKEN must be at least 32 characters"),
  HEADLESS_PORT: z.coerce.number().int().min(1).max(65_535).default(8795),
  HEADLESS_DB_PATH: z.string().min(1).default("./data/headless.sqlite"),
  HEADLESS_MODEL_PROTOCOL: z.enum(["anthropic", "openai", "openai-responses"]),
  HEADLESS_MODEL_BASE_URL: safeUrl,
  HEADLESS_MODEL: z.string().min(1),
  HEADLESS_MODEL_API_KEY: z.string().min(1).optional(),
  HEADLESS_MCP_URL: safeUrl.optional(),
  HEADLESS_WORKBOT_DEN_API_URL: optionalText.pipe(telemetryDenOrigin.optional()),
  HEADLESS_MCP_TOOL_ALLOWLIST: csv,
  HEADLESS_MAX_CONCURRENT_TURNS: z.coerce.number().int().min(1).max(1_000).default(32),
  HEADLESS_MAX_STEPS: z.coerce.number().int().min(0).default(0),
  HEADLESS_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(128_000).default(16_384),
  HEADLESS_TURN_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(0)
    .default(0)
    .refine((value) => value === 0 || value >= 10_000, "must be 0 (no limit) or at least 10000"),
  HEADLESS_CREDENTIAL_REFRESH_MS: z.coerce.number().int().min(60_000).default(50 * 60_000),
  HEADLESS_CONTEXT_CHAR_BUDGET: z.coerce.number().int().min(10_000).default(400_000),
  HEADLESS_SYSTEM_PROMPT: z.string().optional(),
  HEADLESS_FILES: z.enum(["off", "disk", "s3"]).default("off"),
  HEADLESS_FILES_DIR: z.string().min(1).optional(),
  HEADLESS_FILES_MAX_BYTES: z.coerce.number().int().min(1024).default(100 * 1024 * 1024),
  HEADLESS_FILES_MAX_SESSION_BYTES: z.coerce.number().int().min(1024).default(5 * 1024 * 1024 * 1024),
  HEADLESS_SEGMENTS: z.enum(["on", "off"]).default("off"),
  HEADLESS_TRACE: z.enum(["on", "off"]).default("off"),
  HEADLESS_TRACE_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  HEADLESS_HOT_LIMIT_BYTES: z.coerce.number().int().min(65_536).default(32 * 1024 * 1024),
  HEADLESS_SEGMENT_TARGET_BYTES: z.coerce.number().int().min(1024).default(8 * 1024 * 1024),
  HEADLESS_LARGE_BODY_BYTES: z.coerce.number().int().min(1024).default(8192),
  HEADLESS_S3_ENDPOINT: safeUrl.optional(),
  HEADLESS_S3_REGION: z.string().min(1).default("auto"),
  HEADLESS_S3_BUCKET: z.string().min(1).optional(),
  HEADLESS_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  HEADLESS_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  HEADLESS_S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
  HEADLESS_COMPUTER: z.enum(["off", "freestyle", "daytona"]).default("off"),
  DAYTONA_API_KEY: z.string().min(1).optional(),
  DAYTONA_API_URL: safeUrl.default("https://app.daytona.io/api"),
  DAYTONA_TARGET: z.string().min(1).optional(),
  HEADLESS_DIFFERENTLY_URL: safeUrl.refine((value) => {
    const url = new URL(value)
    return !url.username && !url.password && !url.hash && !url.search
  }, "must not contain credentials, a query or fragment").optional(),
  HEADLESS_DIFFERENTLY_API_KEY: optionalText,
  HEADLESS_DIFFERENTLY_ORGANIZATION_ID: optionalText.pipe(z.string().regex(/^org_[a-z0-9]+$/).max(64).optional()),
  HEADLESS_DIFFERENTLY_PROJECT_ID: optionalText,
  HEADLESS_DIFFERENTLY_TEMPLATE: optionalText,
  HEADLESS_DIFFERENTLY_CONTRACT_COMMIT: optionalText.pipe(z.string().regex(/^[a-f0-9]{40}$/).optional()),
  HEADLESS_DIFFERENTLY_SEED_NAME: optionalText,
  HEADLESS_DIFFERENTLY_SEED_VERSION: optionalText,
  HEADLESS_DIFFERENTLY_PORT_MODE: z.enum(["native", "gateway"]).default("native"),
  HEADLESS_COMPUTER_CLASS: z.enum(["container", "linux-vm"]).default("container"),
  HEADLESS_COMPUTER_DESKTOP: z.enum(["true", "false"]).default("false"),
  HEADLESS_COMPUTER_SCOPE: z.string().min(1).optional(),
  FREESTYLE_API_KEY: z
    .string()
    .optional()
    .transform((value) => value || undefined),
  HEADLESS_COMPUTER_SNAPSHOT: z.string().min(1).optional(),
  HEADLESS_COMPUTER_PAUSE_SECONDS: z.coerce.number().int().min(10).default(300),
  HEADLESS_COMPUTER_KEEP_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  HEADLESS_COMPUTER_PERSISTENT: z.enum(["true", "false"]).default("false"),
  HEADLESS_COMPUTER_DOMAIN: z.string().regex(/^(?=.{1,40}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, "HEADLESS_COMPUTER_DOMAIN must be a lowercase domain of at most 40 characters").optional(),
  HEADLESS_SENTRY_DSN: optionalText.refine((value) => value === undefined || parseDsn(value) !== null, "must be a Sentry DSN (https://<key>@<host>/<project>)"),
  HEADLESS_SENTRY_ENVIRONMENT: optionalText,
  HEADLESS_SENTRY_RELEASE: optionalText,
  HEADLESS_RUNNER_VERSION: optionalText,
  HEADLESS_DEN_API_URL: optionalText.pipe(denUrl.optional()),
  HEADLESS_DEN_CALLBACK_TOKEN: optionalText.refine((value) => value === undefined || value.length >= 32, "must be at least 32 characters"),
  HEADLESS_GRANT_KEY: optionalText.refine((value) => value === undefined || value.length >= 32, "must be at least 32 characters"),
})

export type Config = {
  apiToken: string
  port: number
  dbPath: string
  model: {
    protocol: "anthropic" | "openai" | "openai-responses"
    baseUrl: string
    model: string
    defaultApiKey?: string
    maxOutputTokens: number
  }
  mcp?: { url: string; toolAllowlist: string[] }
  workbotTelemetryUrl?: string
  limits: {
    maxConcurrentTurns: number
    maxSteps: number
    turnTimeoutMs: number
    credentialRefreshMs: number
    contextCharBudget: number
  }
  systemPrompt?: string
  files:
    | { kind: "off" }
    | { kind: "disk"; directory: string }
    | { kind: "s3"; endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; forcePathStyle: boolean }
  fileLimits: { maxFileBytes: number; maxSessionBytes: number }
  storage: { segments: boolean; hotLimitBytes: number; segmentTargetBytes: number; largeBodyBytes: number }
  trace: { enabled: boolean; retentionMs: number; runnerVersion?: string }
  computer?: ComputerProviderConfig & ComputerSettings
  computerLifecycle: Pick<ComputerSettings, "idlePauseMs" | "keepDays">
  denCallback?: DenCallbackConfig
  differently?: DifferentlyComputerConfig
  errorReporting?: ErrorReportingConfig
  selfResume?: SelfResumeConfig
}

export type DifferentlyComputerConfig = {
  url: string; apiKey: string; organizationId: string; projectId: string; template: string
  contractCommit?: string; seed?: { name: string; version: string }
  gateway: boolean; idlePauseMs: number; keepDays: number
  denApiUrl: string; callbackToken: string
}

export type DenCallbackConfig = { denApiUrl: string; callbackToken: string }
export type SelfResumeConfig = DenCallbackConfig & { grantKey: string }

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = configSchema.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    throw new Error(`Invalid headless-runner configuration:\n${issues.join("\n")}`)
  }
  const value = parsed.data
  const { HEADLESS_DEN_API_URL: denApiUrl, HEADLESS_DEN_CALLBACK_TOKEN: callbackToken } = value
  return {
    apiToken: value.HEADLESS_API_TOKEN,
    port: value.HEADLESS_PORT,
    dbPath: value.HEADLESS_DB_PATH,
    model: {
      protocol: value.HEADLESS_MODEL_PROTOCOL,
      baseUrl: value.HEADLESS_MODEL_BASE_URL,
      model: value.HEADLESS_MODEL,
      defaultApiKey: value.HEADLESS_MODEL_API_KEY,
      maxOutputTokens: value.HEADLESS_MAX_OUTPUT_TOKENS,
    },
    mcp: value.HEADLESS_MCP_URL
      ? { url: value.HEADLESS_MCP_URL, toolAllowlist: value.HEADLESS_MCP_TOOL_ALLOWLIST }
      : undefined,
    workbotTelemetryUrl: value.HEADLESS_WORKBOT_DEN_API_URL
      ? new URL("/v1/workbot/telemetry", value.HEADLESS_WORKBOT_DEN_API_URL).toString()
      : undefined,
    limits: {
      maxConcurrentTurns: value.HEADLESS_MAX_CONCURRENT_TURNS,
      maxSteps: value.HEADLESS_MAX_STEPS === 0 ? Number.POSITIVE_INFINITY : value.HEADLESS_MAX_STEPS,
      turnTimeoutMs: value.HEADLESS_TURN_TIMEOUT_MS === 0 ? Number.POSITIVE_INFINITY : value.HEADLESS_TURN_TIMEOUT_MS,
      credentialRefreshMs: value.HEADLESS_CREDENTIAL_REFRESH_MS,
      contextCharBudget: value.HEADLESS_CONTEXT_CHAR_BUDGET,
    },
    systemPrompt: value.HEADLESS_SYSTEM_PROMPT,
    files: filesConfig(value),
    fileLimits: { maxFileBytes: value.HEADLESS_FILES_MAX_BYTES, maxSessionBytes: value.HEADLESS_FILES_MAX_SESSION_BYTES },
    storage: storageConfig(value),
    trace: {
      enabled: value.HEADLESS_TRACE === "on",
      retentionMs: value.HEADLESS_TRACE_RETENTION_DAYS * 24 * 3_600_000,
      ...(value.HEADLESS_RUNNER_VERSION && value.HEADLESS_RUNNER_VERSION !== "dev" ? { runnerVersion: value.HEADLESS_RUNNER_VERSION } : {}),
    },
    computer: computerConfig(value),
    computerLifecycle: { idlePauseMs: value.HEADLESS_COMPUTER_PAUSE_SECONDS * 1000, keepDays: value.HEADLESS_COMPUTER_KEEP_DAYS },
    denCallback: denApiUrl && callbackToken ? { denApiUrl, callbackToken } : undefined,
    differently: differentlyConfig(value),
    errorReporting: errorReportingConfig(value),
    selfResume: selfResumeConfig(value),
  }
}

function differentlyConfig(value: z.infer<typeof configSchema>): Config["differently"] {
  const {
    HEADLESS_DIFFERENTLY_URL: url, HEADLESS_DIFFERENTLY_API_KEY: apiKey, HEADLESS_DIFFERENTLY_ORGANIZATION_ID: organizationId,
    HEADLESS_DIFFERENTLY_PROJECT_ID: projectId, HEADLESS_DIFFERENTLY_TEMPLATE: template,
    HEADLESS_DEN_API_URL: denApiUrl, HEADLESS_DEN_CALLBACK_TOKEN: callbackToken,
  } = value
  if (!url && !apiKey && !organizationId && !projectId && !template) return undefined
  if (!url || !apiKey || !organizationId || !projectId || !template || !denApiUrl || !callbackToken) {
    throw new Error("Differently needs HEADLESS_DIFFERENTLY_URL, HEADLESS_DIFFERENTLY_API_KEY, HEADLESS_DIFFERENTLY_ORGANIZATION_ID, HEADLESS_DIFFERENTLY_PROJECT_ID, HEADLESS_DIFFERENTLY_TEMPLATE, HEADLESS_DEN_API_URL and HEADLESS_DEN_CALLBACK_TOKEN")
  }
  const { HEADLESS_DIFFERENTLY_CONTRACT_COMMIT: contractCommit, HEADLESS_DIFFERENTLY_SEED_NAME: name, HEADLESS_DIFFERENTLY_SEED_VERSION: version } = value
  if (Boolean(name) !== Boolean(version)) throw new Error("Set HEADLESS_DIFFERENTLY_SEED_NAME and HEADLESS_DIFFERENTLY_SEED_VERSION together")
  return {
    url, apiKey, organizationId, projectId, template, denApiUrl, callbackToken, contractCommit, seed: name && version ? { name, version } : undefined,
    gateway: value.HEADLESS_DIFFERENTLY_PORT_MODE === "gateway",
    idlePauseMs: value.HEADLESS_COMPUTER_PAUSE_SECONDS * 1000,
    keepDays: value.HEADLESS_COMPUTER_KEEP_DAYS,
  }
}

function selfResumeConfig(value: z.infer<typeof configSchema>): Config["selfResume"] {
  const { HEADLESS_DEN_API_URL: denApiUrl, HEADLESS_DEN_CALLBACK_TOKEN: callbackToken, HEADLESS_GRANT_KEY: grantKey } = value
  if (!denApiUrl && !callbackToken && !grantKey) return undefined
  if (!denApiUrl || !callbackToken || !grantKey) {
    const missing = [!denApiUrl && "HEADLESS_DEN_API_URL", !callbackToken && "HEADLESS_DEN_CALLBACK_TOKEN", !grantKey && "HEADLESS_GRANT_KEY"].filter(Boolean)
    throw new Error(`Invalid headless-runner configuration:\nself-resume needs HEADLESS_DEN_API_URL, HEADLESS_DEN_CALLBACK_TOKEN and HEADLESS_GRANT_KEY together; missing ${missing.join(", ")}`)
  }
  return { denApiUrl, callbackToken, grantKey }
}

function storageConfig(value: z.infer<typeof configSchema>): Config["storage"] {
  if (value.HEADLESS_SEGMENTS === "on" && value.HEADLESS_FILES === "off") {
    throw new Error("Invalid headless-runner configuration:\nHEADLESS_SEGMENTS=on needs HEADLESS_FILES=s3 or disk (sealed history and large outputs live there)")
  }
  return {
    segments: value.HEADLESS_SEGMENTS === "on",
    hotLimitBytes: value.HEADLESS_HOT_LIMIT_BYTES,
    segmentTargetBytes: value.HEADLESS_SEGMENT_TARGET_BYTES,
    largeBodyBytes: value.HEADLESS_LARGE_BODY_BYTES,
  }
}

function errorReportingConfig(value: z.infer<typeof configSchema>): Config["errorReporting"] {
  if (!value.HEADLESS_SENTRY_DSN) return undefined
  const version = value.HEADLESS_RUNNER_VERSION && value.HEADLESS_RUNNER_VERSION !== "dev" ? value.HEADLESS_RUNNER_VERSION : undefined
  return {
    dsn: value.HEADLESS_SENTRY_DSN,
    environment: value.HEADLESS_SENTRY_ENVIRONMENT,
    release: value.HEADLESS_SENTRY_RELEASE ?? (version ? `headless-runner@${version}` : undefined),
    runnerVersion: value.HEADLESS_RUNNER_VERSION,
  }
}

function computerConfig(value: z.infer<typeof configSchema>): Config["computer"] {
  if (value.HEADLESS_COMPUTER === "off") return undefined
  const apiKey = value.HEADLESS_COMPUTER === "daytona" ? value.DAYTONA_API_KEY : value.FREESTYLE_API_KEY
  if (!apiKey) throw new Error(`Invalid headless-runner configuration: HEADLESS_COMPUTER=${value.HEADLESS_COMPUTER} needs ${value.HEADLESS_COMPUTER === "daytona" ? "DAYTONA_API_KEY" : "FREESTYLE_API_KEY"}`)
  if (value.HEADLESS_COMPUTER === "daytona" && !value.HEADLESS_COMPUTER_SNAPSHOT) throw new Error("Daytona computers need HEADLESS_COMPUTER_SNAPSHOT (snapshot:build:daytona)")
  if (value.HEADLESS_COMPUTER === "daytona" && value.HEADLESS_COMPUTER_DESKTOP === "true" && value.HEADLESS_COMPUTER_CLASS !== "linux-vm") throw new Error("Daytona desktop computers require HEADLESS_COMPUTER_CLASS=linux-vm for memory-preserving pause and snapshots")
  if (value.HEADLESS_COMPUTER === "freestyle" && value.HEADLESS_COMPUTER_DESKTOP === "true" && !value.HEADLESS_COMPUTER_SNAPSHOT) throw new Error("Freestyle desktop computers need HEADLESS_COMPUTER_SNAPSHOT (snapshot:build:freestyle-desktop)")
  return {
    kind: value.HEADLESS_COMPUTER,
    apiKey,
    apiUrl: value.DAYTONA_API_URL,
    target: value.DAYTONA_TARGET,
    sandboxClass: value.HEADLESS_COMPUTER_CLASS,
    desktop: value.HEADLESS_COMPUTER_DESKTOP === "true",
    scope: value.HEADLESS_COMPUTER_SCOPE,
    snapshot: value.HEADLESS_COMPUTER_SNAPSHOT,
    idlePauseMs: value.HEADLESS_COMPUTER_PAUSE_SECONDS * 1000,
    keepDays: value.HEADLESS_COMPUTER_KEEP_DAYS,
    persistent: value.HEADLESS_COMPUTER_PERSISTENT === "true",
    ...(value.HEADLESS_COMPUTER_DOMAIN ? { endpointDomain: value.HEADLESS_COMPUTER_DOMAIN } : {}),
  }
}

type ComputerSettings = { scope?: string; idlePauseMs: number; keepDays: number; persistent?: boolean; desktop?: boolean }

function filesConfig(value: z.infer<typeof configSchema>): Config["files"] {
  if (value.HEADLESS_FILES === "disk") return { kind: "disk", directory: value.HEADLESS_FILES_DIR ?? join(dirname(value.HEADLESS_DB_PATH), "files") }
  if (value.HEADLESS_FILES !== "s3") return { kind: "off" }
  const { HEADLESS_S3_ENDPOINT: endpoint, HEADLESS_S3_BUCKET: bucket, HEADLESS_S3_ACCESS_KEY_ID: accessKeyId, HEADLESS_S3_SECRET_ACCESS_KEY: secretAccessKey } = value
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("Invalid headless-runner configuration:\nHEADLESS_FILES=s3 needs HEADLESS_S3_ENDPOINT, HEADLESS_S3_BUCKET, HEADLESS_S3_ACCESS_KEY_ID and HEADLESS_S3_SECRET_ACCESS_KEY")
  }
  return {
    kind: "s3",
    endpoint,
    region: value.HEADLESS_S3_REGION,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: value.HEADLESS_S3_FORCE_PATH_STYLE === "true",
  }
}
