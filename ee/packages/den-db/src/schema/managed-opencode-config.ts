import { boolean, char, index, int, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core"
import { compatJsonColumn, denTypeIdColumn, timestamps } from "../columns"

export const ManagedOpencodeConfigTable = mysqlTable(
  "managed_opencode_config",
  {
    id: denTypeIdColumn("managedOpencodeConfig", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    content: compatJsonColumn<Record<string, unknown>>("content").notNull(),
    content_hash: char("content_hash", { length: 64 }).notNull(),
    size_bytes: int("size_bytes").notNull(),
    version: int("version").notNull(),
    created_by_member_id: denTypeIdColumn("member", "created_by_member_id").notNull(),
    updated_by_member_id: denTypeIdColumn("member", "updated_by_member_id").notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("managed_opencode_config_organization_name").on(table.organization_id, table.name),
  ],
)

export const ManagedOpencodeConfigAssignmentTable = mysqlTable(
  "managed_opencode_config_assignment",
  {
    id: denTypeIdColumn("managedOpencodeConfigAssignment", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    config_id: denTypeIdColumn("managedOpencodeConfig", "config_id").notNull(),
    scope_key: varchar("scope_key", { length: 64 }).notNull(),
    team_id: denTypeIdColumn("team", "team_id"),
    member_id: denTypeIdColumn("member", "member_id"),
    created_by_member_id: denTypeIdColumn("member", "created_by_member_id").notNull(),
    locked: boolean("locked").notNull().default(false),
    created_at: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("managed_opencode_config_assignment_scope").on(table.organization_id, table.scope_key),
    index("managed_opencode_config_assignment_config").on(table.config_id),
  ],
)

export const ManagedOpencodeConfigDeliveryTable = mysqlTable(
  "managed_opencode_config_delivery",
  {
    id: denTypeIdColumn("managedOpencodeConfigDelivery", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    member_id: denTypeIdColumn("member", "member_id").notNull(),
    config_id: denTypeIdColumn("managedOpencodeConfig", "config_id").notNull(),
    delivered_hash: char("delivered_hash", { length: 64 }).notNull(),
    delivered_version: int("delivered_version").notNull(),
    delivered_at: timestamp("delivered_at", { fsp: 3 }).notNull(),
    applied_hash: char("applied_hash", { length: 64 }),
    applied_at: timestamp("applied_at", { fsp: 3 }),
    restored_at: timestamp("restored_at", { fsp: 3 }),
    restored_count: int("restored_count").notNull().default(0),
  },
  (table) => [
    uniqueIndex("managed_opencode_config_delivery_member").on(table.organization_id, table.member_id),
    index("managed_opencode_config_delivery_config").on(table.config_id),
  ],
)
