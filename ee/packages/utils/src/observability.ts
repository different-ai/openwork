export type ObservabilityBackend = "none" | "otel" | "sentry"
export type ObservabilityEnv = Record<string, string | undefined>

export type OTelProtocol = "http/protobuf"
export type OTelSignal = "traces" | "metrics" | "logs"
export type OTelSignalExporter = "otlp" | "none"
export type OTelEndpointSource = "default" | "base" | "signal"
export type OTelSampler =
  | "always_on"
  | "always_off"
  | "traceidratio"
  | "parentbased_always_on"
  | "parentbased_always_off"
  | "parentbased_traceidratio"

export type OTelSamplerConfig = {
  name: OTelSampler
  ratio: number
  argument?: string
}

export type OTelSignalConfig = {
  exporter: OTelSignalExporter
  protocol: OTelProtocol
  endpoint?: string
  endpointSource: OTelEndpointSource
}

export type OTelObservabilityConfig = {
  protocol: OTelProtocol
  baseEndpoint?: string
  sampler: OTelSamplerConfig
  signals: {
    traces: OTelSignalConfig
    metrics: OTelSignalConfig
    logs: OTelSignalConfig
  }
}

export type SentryBuildVariableValues = {
  SENTRY_ORG?: string
  SENTRY_PROJECT?: string
  SENTRY_URL?: string
  SENTRY_RELEASE?: string
  SENTRY_ENVIRONMENT?: string
  SENTRY_DIST?: string
}

export type SentryBuildVariables = {
  values: SentryBuildVariableValues
  redactedKeys: string[]
}

export type SentryObservabilityConfig = {
  dsn: string
  tracesSampleRate: number
}

type BaseObservabilityConfig = {
  serviceName: string
  sentryBuild: SentryBuildVariables
}

export type NoneObservabilityConfig = BaseObservabilityConfig & {
  backend: "none"
}

export type OTelBackendObservabilityConfig = BaseObservabilityConfig & {
  backend: "otel"
  otel: OTelObservabilityConfig
}

export type SentryBackendObservabilityConfig = BaseObservabilityConfig & {
  backend: "sentry"
  sentry: SentryObservabilityConfig
}

export type ObservabilityConfig =
  | NoneObservabilityConfig
  | OTelBackendObservabilityConfig
  | SentryBackendObservabilityConfig

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject
export type JsonObject = {
  readonly [key: string]: JsonValue | undefined
}

export type JsonStdoutLogger = {
  log: (level: StructuredLogLevel, message: string, fields?: JsonObject) => void
  debug: (message: string, fields?: JsonObject) => void
  info: (message: string, fields?: JsonObject) => void
  warn: (message: string, fields?: JsonObject) => void
  error: (message: string, fields?: JsonObject) => void
  child: (fields: JsonObject) => JsonStdoutLogger
}

export type StructuredLogLevel = "debug" | "info" | "warn" | "error"

export type JsonStdoutLoggerOptions = {
  serviceName: string
  fields?: JsonObject
  now?: () => Date
  write?: (line: string) => void
}

export class ObservabilityConfigError extends Error {
  readonly envKey?: string

  constructor(message: string, envKey?: string) {
    super(envKey ? `${envKey}: ${message}` : message)
    this.name = "ObservabilityConfigError"
    this.envKey = envKey
  }
}

const OTEL_DEFAULT_PROTOCOL: OTelProtocol = "http/protobuf"

function envValue(env: ObservabilityEnv, key: string): string | undefined {
  const value = env[key]
  if (value === undefined) {
    return undefined
  }

  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function parseBackend(env: ObservabilityEnv): ObservabilityBackend {
  const backend = envValue(env, "DEN_OBSERVABILITY_BACKEND")
  if (backend === undefined) {
    return "none"
  }

  switch (backend) {
    case "none":
    case "otel":
    case "sentry":
      return backend
    default:
      throw new ObservabilityConfigError(
        "must be one of none, otel, sentry",
        "DEN_OBSERVABILITY_BACKEND",
      )
  }
}

function requireServiceName(serviceName: string): string {
  const trimmed = serviceName.trim()
  if (!trimmed) {
    throw new ObservabilityConfigError("service name is required")
  }
  return trimmed
}

function validateHttpUrl(value: string, envKey: string): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ObservabilityConfigError("must be an absolute http(s) URL", envKey)
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ObservabilityConfigError("must use http or https", envKey)
  }
  if (!parsed.hostname) {
    throw new ObservabilityConfigError("must include a hostname", envKey)
  }

  return value
}

function validateSentryDsn(value: string): string {
  validateHttpUrl(value, "SENTRY_DSN")

  const parsed = new URL(value)
  if (!parsed.username) {
    throw new ObservabilityConfigError("must include a public key", "SENTRY_DSN")
  }

  const projectId = parsed.pathname.split("/").filter(Boolean).at(-1)
  if (!projectId) {
    throw new ObservabilityConfigError("must include a project id", "SENTRY_DSN")
  }

  return value
}

function parseUnitInterval(raw: string, envKey: string): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new ObservabilityConfigError("must be a number from 0 through 1", envKey)
  }
  return value
}

function parseOtelProtocol(env: ObservabilityEnv, envKey: string, fallback: OTelProtocol): OTelProtocol {
  const protocol = envValue(env, envKey)
  if (protocol === undefined) {
    return fallback
  }

  if (protocol === "http/protobuf") {
    return protocol
  }

  throw new ObservabilityConfigError("must be http/protobuf", envKey)
}

function parseOtelExporter(env: ObservabilityEnv, envKey: string): OTelSignalExporter {
  const exporter = envValue(env, envKey)
  if (exporter === undefined) {
    return "otlp"
  }

  switch (exporter) {
    case "otlp":
    case "none":
      return exporter
    default:
      throw new ObservabilityConfigError("must be otlp or none", envKey)
  }
}

function parseOtelSamplerName(env: ObservabilityEnv): OTelSampler {
  const sampler = envValue(env, "OTEL_TRACES_SAMPLER")
  if (sampler === undefined) {
    return "parentbased_always_on"
  }

  switch (sampler) {
    case "always_on":
    case "always_off":
    case "traceidratio":
    case "parentbased_always_on":
    case "parentbased_always_off":
    case "parentbased_traceidratio":
      return sampler
    default:
      throw new ObservabilityConfigError(
        "must be a standard OpenTelemetry sampler",
        "OTEL_TRACES_SAMPLER",
      )
  }
}

function isRatioSampler(sampler: OTelSampler): boolean {
  return sampler === "traceidratio" || sampler === "parentbased_traceidratio"
}

function parseOtelSampler(env: ObservabilityEnv): OTelSamplerConfig {
  const name = parseOtelSamplerName(env)
  const rawArgument = envValue(env, "OTEL_TRACES_SAMPLER_ARG")

  if (isRatioSampler(name)) {
    const ratio = rawArgument === undefined ? 1 : parseUnitInterval(rawArgument, "OTEL_TRACES_SAMPLER_ARG")
    return { name, ratio, argument: String(ratio) }
  }

  if (rawArgument !== undefined) {
    throw new ObservabilityConfigError(
      "is only supported for traceidratio samplers",
      "OTEL_TRACES_SAMPLER_ARG",
    )
  }

  if (name === "always_off" || name === "parentbased_always_off") {
    return { name, ratio: 0 }
  }

  return { name, ratio: 1 }
}

function otelSignalPath(signal: OTelSignal): string {
  switch (signal) {
    case "traces":
      return "/v1/traces"
    case "metrics":
      return "/v1/metrics"
    case "logs":
      return "/v1/logs"
  }
}

function appendOtelSignalPath(baseEndpoint: string, signal: OTelSignal): string {
  const parsed = new URL(baseEndpoint)
  const basePath = parsed.pathname.replace(/\/+$/u, "")
  parsed.pathname = `${basePath}${otelSignalPath(signal)}`
  return parsed.toString()
}

function otelSignalEnv(signal: OTelSignal): {
  endpoint: string
  exporter: string
  protocol: string
} {
  switch (signal) {
    case "traces":
      return {
        endpoint: "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
        exporter: "OTEL_TRACES_EXPORTER",
        protocol: "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
      }
    case "metrics":
      return {
        endpoint: "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
        exporter: "OTEL_METRICS_EXPORTER",
        protocol: "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
      }
    case "logs":
      return {
        endpoint: "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
        exporter: "OTEL_LOGS_EXPORTER",
        protocol: "OTEL_EXPORTER_OTLP_LOGS_PROTOCOL",
      }
  }
}

function parseOtelSignal(
  env: ObservabilityEnv,
  signal: OTelSignal,
  protocol: OTelProtocol,
  baseEndpoint: string | undefined,
): OTelSignalConfig {
  const keys = otelSignalEnv(signal)
  const endpointOverride = envValue(env, keys.endpoint)

  let endpoint: string | undefined
  let endpointSource: OTelEndpointSource = "default"
  if (endpointOverride !== undefined) {
    endpoint = validateHttpUrl(endpointOverride, keys.endpoint)
    endpointSource = "signal"
  } else if (baseEndpoint !== undefined) {
    endpoint = appendOtelSignalPath(baseEndpoint, signal)
    endpointSource = "base"
  }

  return {
    exporter: parseOtelExporter(env, keys.exporter),
    protocol: parseOtelProtocol(env, keys.protocol, protocol),
    endpoint,
    endpointSource,
  }
}

function validateOtelSignalEndpoint(signal: OTelSignal, config: OTelSignalConfig): void {
  if (config.exporter === "none" || config.endpoint !== undefined) {
    return
  }

  throw new ObservabilityConfigError(
    "is required when the signal exporter is otlp",
    otelSignalEnv(signal).endpoint,
  )
}

function parseOtelConfig(env: ObservabilityEnv): OTelObservabilityConfig {
  const protocol = parseOtelProtocol(env, "OTEL_EXPORTER_OTLP_PROTOCOL", OTEL_DEFAULT_PROTOCOL)
  const rawBaseEndpoint = envValue(env, "OTEL_EXPORTER_OTLP_ENDPOINT")
  const baseEndpoint = rawBaseEndpoint === undefined
    ? undefined
    : validateHttpUrl(rawBaseEndpoint, "OTEL_EXPORTER_OTLP_ENDPOINT")
  const sampler = parseOtelSampler(env)

  const signals = {
    traces: parseOtelSignal(env, "traces", protocol, baseEndpoint),
    metrics: parseOtelSignal(env, "metrics", protocol, baseEndpoint),
    logs: parseOtelSignal(env, "logs", protocol, baseEndpoint),
  }

  validateOtelSignalEndpoint("traces", signals.traces)
  validateOtelSignalEndpoint("metrics", signals.metrics)
  validateOtelSignalEndpoint("logs", signals.logs)

  return {
    protocol,
    baseEndpoint,
    sampler,
    signals,
  }
}

function parseSentryConfig(env: ObservabilityEnv): SentryObservabilityConfig {
  const dsn = envValue(env, "SENTRY_DSN")
  if (dsn === undefined) {
    throw new ObservabilityConfigError(
      "is required when DEN_OBSERVABILITY_BACKEND=sentry",
      "SENTRY_DSN",
    )
  }

  const sampleRate = envValue(env, "SENTRY_TRACES_SAMPLE_RATE")

  return {
    dsn: validateSentryDsn(dsn),
    tracesSampleRate: sampleRate === undefined
      ? 0.01
      : parseUnitInterval(sampleRate, "SENTRY_TRACES_SAMPLE_RATE"),
  }
}

function parseSentryBuildVariables(
  env: ObservabilityEnv,
  options: { validateUrls: boolean },
): SentryBuildVariables {
  const values: SentryBuildVariableValues = {}
  const org = envValue(env, "SENTRY_ORG")
  const project = envValue(env, "SENTRY_PROJECT")
  const url = envValue(env, "SENTRY_URL")
  const release = envValue(env, "SENTRY_RELEASE")
  const environment = envValue(env, "SENTRY_ENVIRONMENT")
  const dist = envValue(env, "SENTRY_DIST")
  const authToken = envValue(env, "SENTRY_AUTH_TOKEN")

  if (org !== undefined) {
    values.SENTRY_ORG = org
  }
  if (project !== undefined) {
    values.SENTRY_PROJECT = project
  }
  if (url !== undefined) {
    values.SENTRY_URL = options.validateUrls ? validateHttpUrl(url, "SENTRY_URL") : url
  }
  if (release !== undefined) {
    values.SENTRY_RELEASE = release
  }
  if (environment !== undefined) {
    values.SENTRY_ENVIRONMENT = environment
  }
  if (dist !== undefined) {
    values.SENTRY_DIST = dist
  }

  return {
    values,
    redactedKeys: authToken === undefined ? [] : ["SENTRY_AUTH_TOKEN"],
  }
}

export function parseObservabilityEnv(
  env: ObservabilityEnv,
  options: { serviceName: string },
): ObservabilityConfig {
  const serviceName = requireServiceName(options.serviceName)
  const backend = parseBackend(env)
  const sentryBuild = parseSentryBuildVariables(env, { validateUrls: backend === "sentry" })

  switch (backend) {
    case "none":
      return { backend, serviceName, sentryBuild }
    case "otel":
      return { backend, serviceName, sentryBuild, otel: parseOtelConfig(env) }
    case "sentry":
      return { backend, serviceName, sentryBuild, sentry: parseSentryConfig(env) }
  }
}

function defaultWrite(line: string): void {
  console.log(line)
}

function mergeJsonFields(first: JsonObject | undefined, second: JsonObject | undefined): JsonObject {
  return {
    ...(first ?? {}),
    ...(second ?? {}),
  }
}

export function createJsonStdoutLogger(options: JsonStdoutLoggerOptions): JsonStdoutLogger {
  const serviceName = requireServiceName(options.serviceName)
  const write = options.write ?? defaultWrite
  const now = options.now ?? (() => new Date())
  const baseFields = options.fields

  const log = (level: StructuredLogLevel, message: string, fields?: JsonObject) => {
    const entry: JsonObject = {
      ...mergeJsonFields(baseFields, fields),
      timestamp: now().toISOString(),
      level,
      service: serviceName,
      message,
    }

    write(JSON.stringify(entry))
  }

  return {
    log,
    debug: (message, fields) => log("debug", message, fields),
    info: (message, fields) => log("info", message, fields),
    warn: (message, fields) => log("warn", message, fields),
    error: (message, fields) => log("error", message, fields),
    child: (fields) => createJsonStdoutLogger({
      serviceName,
      fields: mergeJsonFields(baseFields, fields),
      now,
      write,
    }),
  }
}

type SentryService = "den-api" | "gateway"
type SentrySizeBucket = "<=32KiB" | ">32KiB" | "unknown"
type SentryProbe = { bucket: SentrySizeBucket }
type SentryPort<E, R> = {
  send(envelope: E): PromiseLike<R>
  flush(timeout?: number): PromiseLike<boolean>
}

const sentryCategoryOrder = ["error", "trace_metric", "transaction", "log", "client_report", "span", "session", "other"] as const
type SentryCategory = typeof sentryCategoryOrder[number]
type SentryStatusClass = "2xx" | "413" | "429" | "4xx" | "5xx" | "none"
type SentryOutcome = "accepted" | "http_error" | "transport_rejected" | "missing_status"
type SentryShutdownCall = "close" | "flush"
type SentryShutdownResult = "complete" | "incomplete" | "rejected"

const sentryErrorCodes = [
  "ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED",
  "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "EPIPE", "EPROTO",
  "ERR_SOCKET_CLOSED", "ABORT_ERR", "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT",
] as const
type SentryErrorCode = typeof sentryErrorCodes[number] | "ERR_TLS_OTHER" | "ERR_SSL_OTHER" | "unknown"
type SentryErrorSyscall = "connect" | "read" | "write" | "getaddrinfo" | "none" | "other"

let currentProbe: SentryProbe | undefined

export function sentryTransportProtocol(url: string): "http:" | "https:" | undefined {
  try {
    const { protocol } = new URL(url)
    if (protocol === "http:" || protocol === "https:") return protocol
  } catch {
    // Leave invalid URLs to the SDK, unchanged.
  }
}

function isPlainObject(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function classifySentryEncoding(options: unknown): SentrySizeBucket {
  try {
    if (!isPlainObject(options) || !("headers" in options)) return "unknown"
    const headers = options.headers
    if (!isPlainObject(headers)) return "unknown"
    if (!("content-encoding" in headers)) return "<=32KiB"
    // The SDK tests serialized request.body.length > 32768 (JS length for strings), not compressed bytes.
    return headers["content-encoding"] === "gzip" ? ">32KiB" : "unknown"
  } catch {
    return "unknown"
  }
}

export function observeSentryEncoding(options: unknown): void {
  const probe = currentProbe
  if (probe) probe.bucket = classifySentryEncoding(options)
}

function safeRevision(revision: string | undefined): string {
  return typeof revision === "string" && revision.length === 40 && !/[^0-9a-f]/i.test(revision)
    ? revision.slice(0, 12).toLowerCase()
    : "unknown"
}

function sentryCategory(items: readonly unknown[], index: number): SentryCategory {
  try {
    const item = items[index]
    const header: unknown = Array.isArray(item) ? item[0] : undefined
    if (typeof header !== "object" || header === null || !("type" in header)) return "other"
    const type = header.type
    return sentryCategoryOrder.find((category) => type === (category === "error" ? "event" : category)) ?? "other"
  } catch {
    return "other"
  }
}

function sentryCategories(envelope: unknown): SentryCategory[] {
  const seen = new Set<SentryCategory>()
  try {
    const items: unknown = Array.isArray(envelope) ? envelope[1] : undefined
    if (!Array.isArray(items)) return ["other"]
    const length = items.length
    if (!Number.isSafeInteger(length) || length <= 0) return ["other"]
    if (length > 64) seen.add("other")
    for (let i = 0; i < Math.min(64, length); i++) seen.add(sentryCategory(items, i))
  } catch {
    seen.add("other")
  }
  return sentryCategoryOrder.filter((category) => seen.has(category))
}

function classifySentryResponse(response: { statusCode?: number }): [SentryOutcome, SentryStatusClass] {
  let status: unknown
  try {
    status = response?.statusCode
  } catch {
    return ["missing_status", "none"]
  }
  if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status >= 600) return ["missing_status", "none"]
  if (status >= 200 && status < 300) return ["accepted", "2xx"]
  if (status === 413) return ["http_error", "413"]
  if (status === 429) return ["http_error", "429"]
  if (status >= 500) return ["http_error", "5xx"]
  if (status >= 400) return ["http_error", "4xx"]
  return ["http_error", "none"]
}

function classifySentryFailure(reason: unknown): [SentryErrorCode, SentryErrorSyscall] {
  let errorCode: SentryErrorCode = "unknown"
  let syscall: SentryErrorSyscall = "none"
  try {
    const descriptor = Object.getOwnPropertyDescriptor(reason, "code")
    const code: unknown = descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined
    if (typeof code === "string") {
      const exact = sentryErrorCodes.find((candidate) => candidate === code)
      if (exact) errorCode = exact
      else if (code.startsWith("ERR_TLS_")) errorCode = "ERR_TLS_OTHER"
      else if (code.startsWith("ERR_SSL_")) errorCode = "ERR_SSL_OTHER"
    }
  } catch {
    // A rejection may be a primitive or a Proxy with throwing traps.
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(reason, "syscall")
    if (descriptor && Object.hasOwn(descriptor, "value")) {
      const value: unknown = descriptor.value
      syscall = value === "connect" || value === "read" || value === "write" || value === "getaddrinfo" ? value : "other"
    }
  } catch {
    // Read independently so a bad code descriptor cannot hide a valid syscall.
  }
  return [errorCode, syscall]
}

function sentryTiming(value: number): number {
  return Number.isNaN(value) ? 0 : Math.min(2_147_483_647, Math.max(0, Math.floor(value)))
}

function sentryWindowCounters() {
  return {
    sends: 0,
    accepted: 0,
    http_error: 0,
    transport_rejected: 0,
    missing_status: 0,
    gt32k_sends: 0,
    gt32k_rejected: 0,
    le32k_sends: 0,
    le32k_rejected: 0,
    unknown_size_sends: 0,
    lines_suppressed: 0,
  }
}

export function createSentryDelivery({ service, revision: rawRevision, now, write }: {
  service: SentryService
  revision?: string
  now: () => number
  write: (line: string) => void
}) {
  const revision = safeRevision(rawRevision)
  let lastTime = 0
  function clock() {
    try {
      const value = now()
      if (Number.isFinite(value) && value >= lastTime) lastTime = value
    } catch {
      // Keep the last good monotonic time.
    }
    return lastTime
  }

  let windowStart = clock()
  let counters = sentryWindowCounters()
  let detailStart = windowStart
  let detailLines = 0
  let shuttingDown = false
  let writing = false

  function emit(row: object) {
    if (writing) return
    writing = true
    try {
      write(JSON.stringify(row))
    } catch {
      // Losing telemetry must not change delivery.
    } finally {
      writing = false
    }
  }

  function emitWindow(at: number) {
    const previous = counters
    const windowSeconds = sentryTiming((at - windowStart) / 1_000)
    counters = sentryWindowCounters()
    windowStart = at
    emit({
      event: "sentry_transport_window",
      service,
      revision,
      window_s: windowSeconds,
      sends: previous.sends,
      accepted: previous.accepted,
      http_error: previous.http_error,
      transport_rejected: previous.transport_rejected,
      missing_status: previous.missing_status,
      gt32k_sends: previous.gt32k_sends,
      gt32k_rejected: previous.gt32k_rejected,
      le32k_sends: previous.le32k_sends,
      le32k_rejected: previous.le32k_rejected,
      unknown_size_sends: previous.unknown_size_sends,
      lines_suppressed: previous.lines_suppressed,
    })
  }

  type Context = { start: number; categories: SentryCategory[] }
  function observe(context: Context, bucket: SentrySizeBucket, classify: () => [SentryOutcome, SentryStatusClass, SentryErrorCode, SentryErrorSyscall]) {
    try {
      const at = clock()
      const shuttingDownAtSettlement = shuttingDown
      const [outcome, statusClass, errorCode, syscall] = classify()
      if (at - windowStart >= 900_000) emitWindow(at)
      if (counters.sends === Number.MAX_SAFE_INTEGER) return
      counters.sends++
      counters[outcome]++
      if (bucket === ">32KiB") {
        counters.gt32k_sends++
        if (outcome === "transport_rejected") counters.gt32k_rejected++
      } else if (bucket === "<=32KiB") {
        counters.le32k_sends++
        if (outcome === "transport_rejected") counters.le32k_rejected++
      } else {
        counters.unknown_size_sends++
      }
      if (outcome === "accepted") return
      if (at - detailStart >= 60_000) {
        detailStart = at
        detailLines = 0
      }
      if (detailLines >= 10 || writing) {
        counters.lines_suppressed++
        return
      }
      detailLines++
      emit({
        event: "sentry_transport_send",
        service,
        revision,
        outcome,
        status_class: statusClass,
        envelope_categories: context.categories,
        error_code: errorCode,
        error_syscall: syscall,
        payload_size_bucket: bucket,
        duration_ms: sentryTiming(at - context.start),
        shutting_down: shuttingDownAtSettlement,
      })
    } catch {
      // An observer failure must not change the SDK response or thrown reason.
    }
  }

  function observeRejected(context: Context, bucket: SentrySizeBucket, reason: unknown) {
    observe(context, bucket, () => ["transport_rejected", "none", ...classifySentryFailure(reason)])
  }

  function observeShutdownResult(call: SentryShutdownCall, timeoutMs: number, result: SentryShutdownResult, start: number) {
    const at = clock()
    const duration = sentryTiming(at - start)
    emitWindow(at)
    emit({
      event: "sentry_shutdown_flush",
      service,
      revision,
      sdk_call: call,
      timeout_ms: sentryTiming(timeoutMs),
      result,
      duration_ms: duration,
    })
  }

  return {
    wrap<E, R extends { statusCode?: number }>(inner: SentryPort<E, R>): SentryPort<E, R> {
      return {
        send(envelope) {
          const context = { start: clock(), categories: sentryCategories(envelope) }
          const probe: SentryProbe = { bucket: "unknown" }
          const previous = currentProbe
          let pending: PromiseLike<R>
          try {
            currentProbe = probe
            try {
              pending = inner.send(envelope)
            } finally {
              currentProbe = previous
            }
          } catch (reason) {
            observeRejected(context, probe.bucket, reason)
            throw reason
          }
          const bucket = probe.bucket
          return pending.then(
            (response) => {
              observe(context, bucket, () => [...classifySentryResponse(response), "unknown", "none"])
              return response
            },
            (reason) => {
              observeRejected(context, bucket, reason)
              throw reason
            },
          )
        },
        flush: (...args) => inner.flush(...args),
      }
    },
    async observeShutdown(call: SentryShutdownCall, timeoutMs: number, run: () => PromiseLike<boolean>): Promise<boolean> {
      shuttingDown = true
      const start = clock()
      let complete: boolean
      try {
        complete = await run()
      } catch (reason) {
        observeShutdownResult(call, timeoutMs, "rejected", start)
        throw reason
      }
      observeShutdownResult(call, timeoutMs, complete ? "complete" : "incomplete", start)
      return complete
    },
    snapshot: (): Readonly<ReturnType<typeof sentryWindowCounters>> => ({ ...counters }),
  }
}
