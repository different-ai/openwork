import { char, index, mysqlTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core"
import { compatJsonColumn, denTypeIdColumn, encryptedTextColumn } from "../columns"

export type MemberNotificationDelivery = {
  destination: "desktop" | "slack" | "email"
  status: "sent" | "queued" | "skipped"
  reason: string | null
}

/** One message to one member, from a run, the CLI or Den. The desktop app reads these; Slack and email are sent once. */
export const MemberNotificationTable = mysqlTable(
  "member_notification",
  {
    id: denTypeIdColumn("memberNotification", "id").notNull().primaryKey(),
    organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
    member_id: denTypeIdColumn("member", "member_id").notNull(),
    title: encryptedTextColumn("title").notNull(),
    message: encryptedTextColumn("message").notNull(),
    link: encryptedTextColumn("link"),
    level: varchar("level", { length: 16 }).notNull(),
    source: varchar("source", { length: 16 }).notNull(),
    dedupe_key: char("dedupe_key", { length: 64 }).notNull(),
    deliveries: compatJsonColumn<MemberNotificationDelivery[]>("deliveries").notNull(),
    desktop_claimed_at: timestamp("desktop_claimed_at", { fsp: 3 }),
    created_at: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
  },
  (table) => [
    index("member_notification_inbox").on(table.organization_id, table.member_id, table.created_at),
    uniqueIndex("member_notification_dedupe").on(table.organization_id, table.member_id, table.dedupe_key),
  ],
)
