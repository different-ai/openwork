import { z } from "zod"
import { denServerFactsSchema, deploymentServiceReadinessSchema } from "@openwork/types/den/service-readiness"

/** Steps measured from desktop process start. */
export const desktopStartupStepSchema = z.enum(["window", "engine", "signed_in", "org_tools"])
export type DesktopStartupStep = z.infer<typeof desktopStartupStepSchema>
export const DESKTOP_STARTUP_STEPS = desktopStartupStepSchema.options

export const desktopStartupFailureReasonSchema = z.enum([
  "certificate", "dns", "offline", "timeout", "connection_refused", "server_error",
  "signed_out", "session_expired", "engine_failed", "org_unavailable", "unknown",
])
export type DesktopStartupFailureReason = z.infer<typeof desktopStartupFailureReasonSchema>

export const desktopStartupPlatformSchema = z.enum(["darwin", "win32", "linux", "other"])
export type DesktopStartupPlatform = z.infer<typeof desktopStartupPlatformSchema>

const stepMs = z.number().int().nonnegative().max(3_600_000).nullable()

/** POST /v1/diagnostics/desktop-startup body. One report per app launch. */
export const desktopStartupReportSchema = z.strictObject({
  attemptId: z.string().uuid(),
  appVersion: z.string().min(1).max(64).regex(/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/),
  platform: desktopStartupPlatformSchema,
  observedAt: z.string().datetime(),
  success: z.boolean(),
  steps: z.strictObject({
    window: stepMs,
    engine: stepMs,
    signed_in: stepMs,
    org_tools: stepMs,
  }),
  failedStep: desktopStartupStepSchema.nullable(),
  reason: desktopStartupFailureReasonSchema.nullable(),
}).superRefine((report, ctx) => {
  if (report.success && (report.failedStep !== null || report.reason !== null)) {
    ctx.addIssue({ code: "custom", message: "A successful startup has no failed step or reason.", path: ["failedStep"] })
  }
  if (!report.success && (report.failedStep === null || report.reason === null)) {
    ctx.addIssue({ code: "custom", message: "A failed startup names its failed step and reason.", path: ["failedStep"] })
  }
}).meta({ ref: "DesktopStartupReport" })
export type DesktopStartupReport = z.infer<typeof desktopStartupReportSchema>

export const diagnosticsSectionIdSchema = z.enum(["desktop", "providers", "connectors", "installation"])
export type DiagnosticsSectionId = z.infer<typeof diagnosticsSectionIdSchema>

/** A section the caller may not open. `permission` is the organization permission key that grants it. */
export const lockedDiagnosticsSectionSchema = z.strictObject({
  access: z.literal("locked"),
  permission: z.string().min(1).max(64),
})

export const desktopDiagnosticsSchema = z.strictObject({
  access: z.literal("granted"),
  windowHours: z.literal(24),
  startups: z.number().int().nonnegative(),
  connected: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  people: z.number().int().nonnegative(),
  typicalMs: z.number().int().nonnegative().nullable(),
  slowestMs: z.number().int().nonnegative().nullable(),
  steps: z.array(z.strictObject({ step: desktopStartupStepSchema, typicalMs: z.number().int().nonnegative().nullable() })).max(4),
  failures: z.array(z.strictObject({
    step: desktopStartupStepSchema,
    reason: desktopStartupFailureReasonSchema,
    count: z.number().int().positive(),
    people: z.number().int().positive(),
    lastSeenAt: z.string().datetime(),
  })).max(20),
  versions: z.array(z.strictObject({ version: z.string().max(64), startups: z.number().int().positive() })).max(10),
})
export type DesktopDiagnostics = z.infer<typeof desktopDiagnosticsSchema>

export const providerCheckStateSchema = z.enum([
  "ready", "key_rejected", "unreachable", "model_missing", "misconfigured",
  "member_credentials", "managed", "not_checked",
])
export type ProviderCheckState = z.infer<typeof providerCheckStateSchema>
export const providerCheckReasonSchema = z.enum([
  "models_listed",
  "key_accepted",
  "no_live_check",
  "member_sign_in",
  "endpoint_not_found", "network_error", "timeout", "configuration_error",
  "credential_missing", "sync_error", "managed_by_openwork", "not_checked_yet",
  "credential_rejected",
  "credential_expired",
  "unexpected_response",
])
export type ProviderCheckReason = z.infer<typeof providerCheckReasonSchema>

export const providerCheckSchema = z.strictObject({
  id: z.string().min(1).max(160),
  source: z.enum(["gateway", "legacy", "openwork"]),
  providerId: z.string().min(1).max(128),
  name: z.string().min(1).max(255),
  credentialName: z.string().max(255).nullable(),
  state: providerCheckStateSchema,
  reason: providerCheckReasonSchema,
  httpStatus: z.number().int().min(100).max(599).nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  checkedAt: z.string().datetime().nullable(),
  lastSuccessAt: z.string().datetime().nullable(),
  models: z.strictObject({
    configured: z.number().int().nonnegative(),
    served: z.number().int().nonnegative().nullable(),
    missing: z.array(z.string().max(255)).max(20),
  }),
  members: z.strictObject({
    connected: z.number().int().nonnegative(),
    needsAttention: z.number().int().nonnegative(),
  }).nullable(),
})
export type ProviderCheck = z.infer<typeof providerCheckSchema>

export const providersDiagnosticsSchema = z.strictObject({
  access: z.literal("granted"),
  checkedAt: z.string().datetime().nullable(),
  checking: z.boolean(),
  items: z.array(providerCheckSchema).max(100),
})
export type ProvidersDiagnostics = z.infer<typeof providersDiagnosticsSchema>

export const connectorCheckStateSchema = z.enum(["ready", "attention", "off", "not_checked"])
export type ConnectorCheckState = z.infer<typeof connectorCheckStateSchema>
export const connectorCheckReasonSchema = z.enum([
  "slack_token_accepted", "slack_token_rejected", "slack_not_installed",
  "slack_assistant_off", "slack_runner_missing",
  "google_apis_enabled", "google_api_disabled", "google_sign_in_required",
  "not_checked_yet",
])
export type ConnectorCheckReason = z.infer<typeof connectorCheckReasonSchema>

export const connectorCheckSchema = z.strictObject({
  id: z.string().min(1).max(160),
  kind: z.enum(["slack_assistant", "google_workspace"]),
  name: z.string().min(1).max(255),
  state: connectorCheckStateSchema,
  reason: connectorCheckReasonSchema,
  checkedAt: z.string().datetime().nullable(),
  lastEventAt: z.string().datetime().nullable(),
  completed24h: z.number().int().nonnegative().nullable(),
  apis: z.array(z.strictObject({
    id: z.string().max(64),
    name: z.string().max(128),
    status: z.enum(["enabled", "disabled", "unknown"]),
  })).max(12),
})
export type ConnectorCheck = z.infer<typeof connectorCheckSchema>

export const connectorsDiagnosticsSchema = z.strictObject({
  access: z.literal("granted"),
  checkedAt: z.string().datetime().nullable(),
  items: z.array(connectorCheckSchema).max(100),
})
export type ConnectorsDiagnostics = z.infer<typeof connectorsDiagnosticsSchema>

export const databaseCompatibilityReasonSchema = z.enum([
  "non_mysql_engine", "non_utc_session_timezone", "non_utf8mb4_encoding",
])

export const databaseCharsetSchema = z.enum([
  "armscii8", "ascii", "big5", "binary", "cp1250", "cp1251", "cp1256", "cp1257",
  "cp850", "cp852", "cp866", "cp932", "dec8", "eucjpms", "euckr", "gb18030", "gb2312", "gbk",
  "geostd8", "greek", "hebrew", "hp8", "keybcs2", "koi8r", "koi8u", "latin1", "latin2",
  "latin5", "latin7", "macce", "macroman", "sjis", "swe7", "tis620", "ucs2", "ujis",
  "utf16", "utf16le", "utf32", "utf8", "utf8mb3", "utf8mb4",
])
export const databaseCollationSchema = z.string().max(64).regex(/^(?:binary|[a-z0-9]+(?:_[a-z0-9]+)+)$/)
  .refine((value) => value === "binary" || value.startsWith("uca1400_") || databaseCharsetSchema.safeParse(value.split("_", 1)[0]).success)

export const databaseSessionTimeZoneSchema = z.string().max(40)
  .regex(/^(?:UTC|SYSTEM|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/)

export const DATABASE_COMPATIBILITY_NEXT_STEPS: Record<z.infer<typeof databaseCompatibilityReasonSchema>, string> = {
  non_mysql_engine: "Confirm that your database engine is compatible with MySQL 8.x.",
  non_utc_session_timezone: "Set the database session time zone to +00:00 (UTC).",
  non_utf8mb4_encoding: "Use utf8mb4 for the database and connection, and migrate legacy text columns before upgrading.",
}

export const databaseCompatibilitySchema = z.strictObject({
  engine: z.enum(["mysql", "mariadb", "other", "unknown"]),
  version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/).nullable(),
  sessionTimeZone: databaseSessionTimeZoneSchema.nullable().catch(null),
  isUtc: z.boolean().nullable(),
  databaseCharset: databaseCharsetSchema.nullable(),
  databaseCollation: databaseCollationSchema.nullable(),
  connectionCharset: databaseCharsetSchema.nullable(),
  nonUtf8mb4ColumnCount: z.number().int().nonnegative().nullable(),
  status: z.enum(["ok", "warning", "unknown"]),
  reasons: z.array(databaseCompatibilityReasonSchema).max(3),
  unavailableReason: z.literal("planetscale_http").optional(),
})
export type DatabaseCompatibility = z.infer<typeof databaseCompatibilitySchema>

export const installationDiagnosticsSchema = z.discriminatedUnion("access", [
  z.strictObject({
    access: z.literal("operator"), server: denServerFactsSchema, services: deploymentServiceReadinessSchema,
    databaseCompatibility: databaseCompatibilitySchema.optional(),
  }),
  z.strictObject({ access: z.literal("managed") }),
  z.strictObject({ access: z.literal("locked"), reason: z.literal("installation_admin_required") }),
])
export type InstallationDiagnostics = z.infer<typeof installationDiagnosticsSchema>

export const diagnosticsAttentionCodeSchema = z.enum([
  "provider_key_rejected", "provider_unreachable", "provider_model_missing", "provider_misconfigured",
  "desktop_startup_failures",
  "connector_slack_token_rejected", "connector_slack_not_installed", "connector_google_api_disabled",
  "service_misconfigured", "service_unreachable",
  ...databaseCompatibilityReasonSchema.options,
])
export type DiagnosticsAttentionCode = z.infer<typeof diagnosticsAttentionCodeSchema>

export const diagnosticsAttentionSchema = z.strictObject({
  section: diagnosticsSectionIdSchema,
  targetId: z.string().min(1).max(160),
  severity: z.enum(["warning", "error"]),
  code: diagnosticsAttentionCodeSchema,
  subject: z.string().min(1).max(255),
  count: z.number().int().nonnegative().nullable(),
  detail: z.string().max(255).nullable(),
})
export type DiagnosticsAttention = z.infer<typeof diagnosticsAttentionSchema>

export const orgDiagnosticsSchema = z.strictObject({
  version: z.literal(1),
  generatedAt: z.string().datetime(),
  deployment: z.enum(["cloud", "self_hosted"]),
  checking: z.boolean(),
  attention: z.array(diagnosticsAttentionSchema).max(200),
  desktop: z.discriminatedUnion("access", [desktopDiagnosticsSchema, lockedDiagnosticsSectionSchema]),
  providers: z.discriminatedUnion("access", [providersDiagnosticsSchema, lockedDiagnosticsSectionSchema]),
  connectors: z.discriminatedUnion("access", [connectorsDiagnosticsSchema, lockedDiagnosticsSectionSchema]),
  installation: installationDiagnosticsSchema,
}).meta({ ref: "OrgDiagnostics" })
export type OrgDiagnostics = z.infer<typeof orgDiagnosticsSchema>

/** Permission keys per section. Installation authority is never an organization permission. */
export const DIAGNOSTICS_SECTION_PERMISSIONS = {
  desktop: "desktop_policies.view",
  providers: "gateway_providers.view",
  connectors: "connections.view",
} as const
