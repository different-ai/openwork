import { char, index, int, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core"
import { compatJsonColumn, denTypeIdColumn, encryptedMediumTextColumn, encryptedTextColumn, timestamps } from "../columns"

export type ListenerFilterClause = { path: string; operator: "==" | "!="; value: string | number | boolean | null }

export const ListenerTable = mysqlTable(
  "listener",
  {
    id: denTypeIdColumn("listener", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    owner_member_id: denTypeIdColumn("member", "owner_member_id").notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    provider: varchar("provider", { length: 16 }).notNull(),
    event_name: varchar("event_name", { length: 128 }).notNull(),
    filter: compatJsonColumn<ListenerFilterClause[]>("filter"),
    automation_id: denTypeIdColumn("automation", "automation_id").notNull(),
    secret: encryptedTextColumn("secret"),
    last_event_at: timestamp("last_event_at", { fsp: 3 }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("listener_owner_name").on(table.organization_id, table.owner_member_id, table.name),
    index("listener_automation").on(table.automation_id),
  ],
)

export const ListenerDeliveryTable = mysqlTable(
  "listener_delivery",
  {
    id: denTypeIdColumn("listenerDelivery", "id").notNull().primaryKey(),
    listener_id: denTypeIdColumn("listener", "listener_id").notNull(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    dedupe_key: char("dedupe_key", { length: 64 }).notNull(),
    event_name: varchar("event_name", { length: 160 }).notNull(),
    payload: encryptedMediumTextColumn("payload"),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    attempts: int("attempts").notNull().default(0),
    available_at: timestamp("available_at", { fsp: 3 }).notNull().defaultNow(),
    run_key: varchar("run_key", { length: 255 }).notNull(),
    run_id: denTypeIdColumn("automationRun", "run_id"),
    error: varchar("error", { length: 255 }),
    created_at: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("listener_delivery_dedupe").on(table.listener_id, table.dedupe_key),
    uniqueIndex("listener_delivery_run_key").on(table.run_key),
    index("listener_delivery_queue").on(table.status, table.available_at),
  ],
)
