import { sql } from "drizzle-orm"
import { mysqlTable, timestamp, varchar } from "drizzle-orm/mysql-core"
import type { WorkbotDifferentlyPortMode } from "@openwork/types/den/workbot-differently"
import { denTypeIdColumn, encryptedTextColumn } from "../columns"

export const WorkbotDifferentlyConnectionTable = mysqlTable("workbot_differently_connection", {
  organizationId: denTypeIdColumn("organization", "organization_id").notNull().primaryKey(),
  url: varchar("url", { length: 512 }).notNull(),
  projectId: varchar("project_id", { length: 128 }).notNull(),
  template: varchar("template", { length: 128 }).notNull(),
  portMode: varchar("port_mode", { length: 16 }).$type<WorkbotDifferentlyPortMode>().notNull().default("native"),
  contractCommit: varchar("contract_commit", { length: 40 }),
  encryptedApiKey: encryptedTextColumn("encrypted_api_key").notNull(),
  updatedByOrgMemberId: denTypeIdColumn("member", "updated_by_org_member_id"),
  createdAt: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
})
