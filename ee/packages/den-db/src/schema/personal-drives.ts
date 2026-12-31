import { bigint, boolean, index, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn, encryptedTextColumn } from "../columns"

export const DriveConnectionTable = mysqlTable("drive_connection", {
  organizationId: denTypeIdColumn("organization", "organization_id").primaryKey(),
  revision: varchar("revision", { length: 36 }).notNull(),
  enabled: boolean("enabled").notNull(),
  endpoint: varchar("endpoint", { length: 512 }).notNull(),
  region: varchar("region", { length: 64 }).notNull(),
  bucket: varchar("bucket", { length: 63 }).notNull(),
  prefix: varchar("prefix", { length: 160 }).notNull(),
  pathStyle: boolean("path_style").notNull(),
  directUploads: boolean("direct_uploads").notNull(),
  quotaBytes: bigint("quota_bytes", { mode: "number" }).notNull(),
  accessKeyId: encryptedTextColumn("access_key_id").notNull(),
  secretAccessKey: encryptedTextColumn("secret_access_key").notNull(),
  updatedAt: timestamp("updated_at", { fsp: 3 }).notNull(),
})

const owner = () => ({
  organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
  memberId: denTypeIdColumn("member", "member_id").notNull(),
})

export const DriveEntryTable = mysqlTable("drive_entry", {
  id: varchar("id", { length: 36 }).primaryKey(),
  ...owner(),
  path: text("path").notNull(),
  pathHash: varchar("path_hash", { length: 64 }).notNull(),
  kind: varchar("kind", { length: 16, enum: ["file", "folder", "artifact", "workbot", "agent", "workspace", "data"] }).notNull(),
  state: varchar("state", { length: 12, enum: ["pending", "ready", "retired"] }).notNull(),
  syncToken: varchar("sync_token", { length: 36 }),
  syncAt: timestamp("sync_at", { fsp: 3 }),
  objectKey: text("object_key"),
  previousId: varchar("previous_id", { length: 36 }),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  sha256: varchar("sha256", { length: 64 }),
  title: varchar("title", { length: 255 }),
  preview: text("preview"),
  resourceId: varchar("resource_id", { length: 160 }),
  expiresAt: timestamp("expires_at", { fsp: 3 }),
  updatedAt: timestamp("updated_at", { fsp: 3 }).notNull(),
}, t => [
  index("drive_entry_owner").on(t.organizationId, t.memberId, t.state, t.pathHash),
  index("drive_entry_resource").on(t.organizationId, t.kind, t.resourceId),
  index("drive_entry_sync").on(t.syncAt),
  index("drive_entry_cleanup").on(t.state, t.expiresAt),
])

export const DriveApprovalTable = mysqlTable("drive_approval", {
  id: varchar("id", { length: 36 }).primaryKey(),
  ...owner(),
  callerHash: varchar("caller_hash", { length: 64 }).notNull(),
  path: text("path").notNull(),
  action: varchar("action", { length: 16, enum: ["list", "download", "upload", "mkdir"] }).notNull(),
  replacing: boolean("replacing").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  state: varchar("state", { length: 12, enum: ["pending", "allowed", "denied", "used"] }).notNull(),
  expiresAt: timestamp("expires_at", { fsp: 3 }).notNull(),
}, t => [index("drive_approval_owner").on(t.organizationId, t.memberId, t.expiresAt)])
