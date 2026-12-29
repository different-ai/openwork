import { int, json, mysqlTable, primaryKey, timestamp, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

export const OrganizationExtensionsTable = mysqlTable("organization_extensions", {
  organizationId: denTypeIdColumn("organization", "organization_id").primaryKey(),
  revision: int("revision", { unsigned: true }).notNull(),
  extensions: json("extensions").notNull(),
  updatedBy: denTypeIdColumn("member", "updated_by").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
})

export const ExtensionInstallationsTable = mysqlTable("extension_installations", {
  organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
  extensionId: varchar("extension_id", { length: 64 }).notNull(),
  revision: int("revision", { unsigned: true }).notNull(),
  digest: varchar("digest", { length: 64 }),
  audience: json("audience"),
  audienceRevision: int("audience_revision", { unsigned: true }).notNull().default(1),
  manifest: json("manifest"),
  client: json("client"),
  updatedBy: denTypeIdColumn("member", "updated_by").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.extensionId] })])

export const ExtensionWriteReservationsTable = mysqlTable("extension_write_reservations", {
  organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
  extensionId: varchar("extension_id", { length: 64 }).notNull(),
  memberId: denTypeIdColumn("member", "member_id").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  revision: int("revision", { unsigned: true }).notNull(),
  digest: varchar("digest", { length: 64 }).notNull(),
  action: varchar("action", { length: 112 }).notNull(),
  reservedAt: timestamp("reserved_at").notNull().defaultNow(),
}, table => [primaryKey({ name: "extension_write_request_pk", columns: [table.organizationId, table.extensionId, table.memberId, table.requestHash] })])
