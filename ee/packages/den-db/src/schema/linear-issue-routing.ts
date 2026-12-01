import { mysqlTable, timestamp, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

export const LinearIssueRoutingTable = mysqlTable("linear_issue_routing", {
  id: varchar("id", { length: 24, enum: ["harness_feedback", "support_triage"] }).primaryKey(),
  teamId: varchar("team_id", { length: 64 }).notNull(),
  updatedBy: denTypeIdColumn("user", "updated_by").notNull(),
  updatedAt: timestamp("updated_at", { fsp: 3 }).notNull().defaultNow(),
})
