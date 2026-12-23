import { sql } from "drizzle-orm"
import { mysqlTable, timestamp, varchar } from "drizzle-orm/mysql-core"
import type { SandboxLinkManager, SandboxLinkPortMode } from "@openwork/types/den/sandbox-link"
import { denTypeIdColumn, encryptedTextColumn } from "../columns"

export const OrganizationSandboxLinkTable = mysqlTable("organization_sandbox_link", {
  organizationId: denTypeIdColumn("organization", "organization_id").notNull().primaryKey(),
  url: varchar("url", { length: 512 }).notNull(),
  projectId: varchar("project_id", { length: 128 }).notNull(),
  template: varchar("template", { length: 128 }).notNull(),
  portMode: varchar("port_mode", { length: 16 }).$type<SandboxLinkPortMode>().notNull().default("native"),
  contractCommit: varchar("contract_commit", { length: 40 }),
  encryptedApiKey: encryptedTextColumn("encrypted_api_key").notNull(),
  managedBy: varchar("managed_by", { length: 16 }).$type<SandboxLinkManager>().notNull().default("admin"),
  updatedByOrgMemberId: denTypeIdColumn("member", "updated_by_org_member_id"),
  createdAt: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
})
