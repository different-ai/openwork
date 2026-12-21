import { boolean, index, int, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn, timestamps } from "../columns"

export const ORG_SECRET_TYPES = ["mcp_header", "http_header", "ssh_key", "cli_env", "web_login"] as const
export type OrgSecretType = (typeof ORG_SECRET_TYPES)[number]

export const ORG_SECRET_BOUNDARIES = ["cloud_only", "desktop_allowed"] as const
export type OrgSecretBoundary = (typeof ORG_SECRET_BOUNDARIES)[number]

export const ORG_SECRET_RULE_DECISIONS = ["allow", "ask", "block"] as const
export type OrgSecretRuleDecision = (typeof ORG_SECRET_RULE_DECISIONS)[number]

export const ORG_SECRET_USE_SURFACES = ["cli", "desktop", "cloud"] as const
export type OrgSecretUseSurface = (typeof ORG_SECRET_USE_SURFACES)[number]

export const ORG_SECRET_USE_OUTCOMES = [
  "released",
  "approval_required",
  "blocked",
  "not_allowed",
  "wrong_target",
  "wrong_boundary",
  "failed",
] as const
export type OrgSecretUseOutcome = (typeof ORG_SECRET_USE_OUTCOMES)[number]

export const ORG_SECRET_RULE_SUBJECT_KINDS = ["organization", "team", "member", "agent"] as const
export type OrgSecretRuleSubjectKind = (typeof ORG_SECRET_RULE_SUBJECT_KINDS)[number]

export const OrgSecretTable = mysqlTable(
  "org_secret",
  {
    id: denTypeIdColumn("orgSecret", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    description: varchar("description", { length: 280 }),
    secret_type: mysqlEnum("secret_type", ORG_SECRET_TYPES).notNull(),
    execution_boundary: mysqlEnum("execution_boundary", ORG_SECRET_BOUNDARIES).notNull(),
    target_connection_id: denTypeIdColumn("externalMcpConnection", "target_connection_id"),
    target_host: varchar("target_host", { length: 255 }),
    target_command: varchar("target_command", { length: 128 }),
    header_name: varchar("header_name", { length: 128 }),
    header_prefix: varchar("header_prefix", { length: 64 }),
    env_name: varchar("env_name", { length: 64 }),
    login_username: varchar("login_username", { length: 255 }),
    ssh_public_key: varchar("ssh_public_key", { length: 1024 }),
    ssh_fingerprint: varchar("ssh_fingerprint", { length: 128 }),
    key_provider: varchar("key_provider", { length: 32 }).notNull(),
    wrapped_dek: text("wrapped_dek").notNull(),
    iv: varchar("iv", { length: 64 }).notNull(),
    auth_tag: varchar("auth_tag", { length: 64 }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    secret_version: int("secret_version").notNull().default(1),
    created_by_member_id: denTypeIdColumn("member", "created_by_member_id").notNull(),
    updated_by_member_id: denTypeIdColumn("member", "updated_by_member_id").notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("org_secret_organization_name").on(table.organization_id, table.name),
    index("org_secret_organization_connection").on(table.organization_id, table.target_connection_id),
    index("org_secret_organization_host").on(table.organization_id, table.target_host),
  ],
)

export const OrgSecretGrantTable = mysqlTable(
  "org_secret_grant",
  {
    id: denTypeIdColumn("orgSecretGrant", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    secret_id: denTypeIdColumn("orgSecret", "secret_id").notNull(),
    org_wide: boolean("org_wide").notNull().default(false),
    team_id: denTypeIdColumn("team", "team_id"),
    member_id: denTypeIdColumn("member", "member_id"),
    source_key: varchar("source_key", { length: 32 }).notNull().default("direct"),
    created_by_member_id: denTypeIdColumn("member", "created_by_member_id").notNull(),
    ...timestamps,
  },
  (table) => [
    index("org_secret_grant_secret").on(table.organization_id, table.secret_id),
    index("org_secret_grant_team").on(table.organization_id, table.team_id),
    index("org_secret_grant_member").on(table.organization_id, table.member_id),
  ],
)

export const OrgSecretRuleTable = mysqlTable(
  "org_secret_rule",
  {
    id: denTypeIdColumn("orgSecretRule", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    secret_id: denTypeIdColumn("orgSecret", "secret_id").notNull(),
    subject_kind: mysqlEnum("subject_kind", ORG_SECRET_RULE_SUBJECT_KINDS).notNull(),
    subject_id: varchar("subject_id", { length: 64 }).notNull(),
    rule: mysqlEnum("rule", ORG_SECRET_RULE_DECISIONS).notNull(),
    updated_by_member_id: denTypeIdColumn("member", "updated_by_member_id").notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("org_secret_rule_unique").on(table.organization_id, table.secret_id, table.subject_kind, table.subject_id),
    index("org_secret_rule_subject").on(table.organization_id, table.subject_kind, table.subject_id),
  ],
)

export const OrgSecretUseTable = mysqlTable(
  "org_secret_use",
  {
    id: denTypeIdColumn("orgSecretUse", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    secret_id: denTypeIdColumn("orgSecret", "secret_id").notNull(),
    secret_name: varchar("secret_name", { length: 64 }).notNull(),
    secret_type: varchar("secret_type", { length: 32 }).notNull(),
    member_id: denTypeIdColumn("member", "member_id").notNull(),
    agent_id: denTypeIdColumn("personalAgent", "agent_id"),
    surface: mysqlEnum("surface", ORG_SECRET_USE_SURFACES).notNull(),
    target: varchar("target", { length: 255 }).notNull(),
    outcome: mysqlEnum("outcome", ORG_SECRET_USE_OUTCOMES).notNull(),
    approval: varchar("approval", { length: 16 }),
    created_at: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
  },
  (table) => [
    index("org_secret_use_secret").on(table.organization_id, table.secret_id, table.created_at),
    index("org_secret_use_member").on(table.organization_id, table.member_id, table.created_at),
  ],
)
