import { boolean, index, mysqlEnum, mysqlTable, timestamp, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

export const recordPermissionSubjectKindValues = ["member", "team", "agent"] as const
export type RecordPermissionSubjectKind = (typeof recordPermissionSubjectKindValues)[number]

export const recordPermissionAccessValues = ["read", "write"] as const
export type RecordPermissionAccess = (typeof recordPermissionAccessValues)[number]

export const recordPermissionRecordKindValues = ["agent", "agent_brief", "agent_routines", "agent_memory", "agent_history"] as const
export type RecordPermissionRecordKind = (typeof recordPermissionRecordKindValues)[number]

export const recordPermissionSourceValues = ["starter", "person", "approval"] as const
export type RecordPermissionSource = (typeof recordPermissionSourceValues)[number]

export const RecordPermissionTable = mysqlTable(
  "record_permission",
  {
    id: denTypeIdColumn("recordPermission", "id").notNull().primaryKey(),
    organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
    subjectKind: mysqlEnum("subject_kind", recordPermissionSubjectKindValues).notNull(),
    subjectId: varchar("subject_id", { length: 64 }).notNull(),
    access: mysqlEnum("access", recordPermissionAccessValues).notNull(),
    recordKind: mysqlEnum("record_kind", recordPermissionRecordKindValues).notNull(),
    recordId: varchar("record_id", { length: 64 }).notNull(),
    asksFirst: boolean("asks_first").notNull().default(false),
    once: boolean("once").notNull().default(false),
    expiresAt: timestamp("expires_at", { fsp: 3 }),
    usedAt: timestamp("used_at", { fsp: 3 }),
    source: mysqlEnum("source", recordPermissionSourceValues).notNull(),
    createdByOrgMembershipId: denTypeIdColumn("member", "created_by_org_membership_id"),
    createdAt: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { fsp: 3 }),
    removedByOrgMembershipId: denTypeIdColumn("member", "removed_by_org_membership_id"),
  },
  (table) => [
    index("record_permission_record").on(table.organizationId, table.recordId, table.recordKind),
    index("record_permission_subject").on(table.organizationId, table.subjectKind, table.subjectId),
  ],
)
