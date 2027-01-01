import { sql } from "drizzle-orm"
import { boolean, index, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

/**
 * The model new chats start with, chosen by an organization's admins
 * for everyone or for one team (packages/types/src/den/default-model.ts). An
 * organization has at most one row per scope: `scope_key` is "everyone" or the
 * team's id. No row means no organization default, or a team that uses it.
 */
export const OrgDefaultModelTable = mysqlTable(
  "org_default_model",
  {
    id: denTypeIdColumn("orgDefaultModel", "id").notNull().primaryKey(),
    organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
    teamId: denTypeIdColumn("team", "team_id"),
    scopeKey: varchar("scope_key", { length: 64 }).notNull(),
    providerId: varchar("provider_id", { length: 128 }).notNull(),
    modelId: varchar("model_id", { length: 255 }).notNull(),
    locked: boolean("locked").notNull().default(false),
    updatedByOrgMemberId: denTypeIdColumn("member", "updated_by_org_member_id"),
    createdAt: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex("org_default_model_scope").on(table.organizationId, table.scopeKey),
    index("org_default_model_team_id").on(table.teamId),
  ],
)

export const orgDefaultModel = OrgDefaultModelTable

/** A personal preference belongs to one membership and is never exported as team policy. */
export const MemberChatModelTable = mysqlTable(
  "member_chat_model",
  {
    memberId: denTypeIdColumn("member", "member_id").notNull().primaryKey(),
    organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
    providerId: varchar("provider_id", { length: 128 }).notNull(),
    modelId: varchar("model_id", { length: 255 }).notNull(),
    updatedAt: timestamp("updated_at", { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
  },
  (table) => [index("member_chat_model_org").on(table.organizationId)],
)
