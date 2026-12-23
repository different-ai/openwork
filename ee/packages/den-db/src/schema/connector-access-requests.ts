import { index, mysqlEnum, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

export const connectorAccessRequestStatuses = ["pending", "approved", "declined"] as const

export const ConnectorAccessRequestTable = mysqlTable(
  "connector_access_request",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
    requesterMemberId: denTypeIdColumn("member", "requester_member_id").notNull(),
    requesterName: varchar("requester_name", { length: 255 }).notNull(),
    presetId: varchar("preset_id", { length: 128 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    requestKey: varchar("request_key", { length: 64 }).notNull(),
    status: mysqlEnum("status", connectorAccessRequestStatuses).notNull().default("pending"),
    createdAt: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { fsp: 3 }),
    decidedByMemberId: denTypeIdColumn("member", "decided_by_member_id"),
  },
  (table) => [
    uniqueIndex("connector_access_request_member_key").on(table.organizationId, table.requesterMemberId, table.requestKey),
    index("connector_access_request_admin_queue").on(table.organizationId, table.status, table.createdAt),
  ],
)
