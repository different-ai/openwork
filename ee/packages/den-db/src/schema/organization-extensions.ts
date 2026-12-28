import { int, json, mysqlTable, timestamp } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

export const OrganizationExtensionsTable = mysqlTable("organization_extensions", {
  organizationId: denTypeIdColumn("organization", "organization_id").primaryKey(),
  revision: int("revision", { unsigned: true }).notNull(),
  extensions: json("extensions").notNull(),
  updatedBy: denTypeIdColumn("member", "updated_by").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
})
