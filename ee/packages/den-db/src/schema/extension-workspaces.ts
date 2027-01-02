import { boolean, index, int, json, mysqlTable, primaryKey, timestamp, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

function scope() {
  return {
    organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
    extensionId: varchar("extension_id", { length: 64 }).notNull(),
    workspaceId: varchar("workspace_id", { length: 36 }).notNull(),
  }
}

export const ExtensionWorkspaceTable = mysqlTable("extension_workspace", {
  ...scope(),
  name: varchar("name", { length: 100 }).notNull(),
  revision: int("revision", { unsigned: true }).notNull(),
  state: json("state").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
}, table => [primaryKey({ name: "extension_workspace_pk", columns: [table.organizationId, table.extensionId, table.workspaceId] })])

export const ExtensionWorkspaceMemberTable = mysqlTable("extension_workspace_member", {
  ...scope(),
  memberId: denTypeIdColumn("member", "member_id").notNull(),
  role: varchar("role", { length: 16 }).notNull(),
  seenAt: timestamp("seen_at"),
  rules: json("rules"),
}, table => [
  primaryKey({ name: "extension_workspace_member_pk", columns: [table.organizationId, table.extensionId, table.workspaceId, table.memberId] }),
  index("extension_workspace_by_member").on(table.organizationId, table.extensionId, table.memberId),
])

export const ExtensionWorkspaceTeamTable = mysqlTable("extension_workspace_team", {
  ...scope(),
  teamId: denTypeIdColumn("team", "team_id").notNull(),
  rules: json("rules").notNull(),
}, table => [
  primaryKey({ name: "extension_workspace_team_pk", columns: [table.organizationId, table.extensionId, table.workspaceId, table.teamId] }),
  index("extension_workspace_by_team").on(table.organizationId, table.extensionId, table.teamId),
])

export const ExtensionWorkspaceGuestTable = mysqlTable("extension_workspace_guest", {
  ...scope(),
  id: varchar("id", { length: 36 }).primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  userId: denTypeIdColumn("user", "user_id"),
  collection: varchar("collection", { length: 48 }).notNull(),
  application: json("application"),
  releaseRevision: int("release_revision", { unsigned: true }).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
}, table => [index("extension_workspace_guests").on(table.organizationId, table.extensionId, table.workspaceId)])

export const ExtensionWorkspaceNoticeTable = mysqlTable("extension_workspace_notice", {
  ...scope(),
  version: varchar("version", { length: 36 }).notNull(),
  refreshIndex: boolean("refresh_index").notNull().default(false),
  queuedAt: timestamp("queued_at").notNull().defaultNow(),
}, table => [
  primaryKey({ name: "extension_workspace_notice_pk", columns: [table.organizationId, table.extensionId, table.workspaceId] }),
  index("extension_workspace_queued").on(table.queuedAt),
])
