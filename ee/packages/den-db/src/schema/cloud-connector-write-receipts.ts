import { char, mysqlTable, primaryKey, uniqueIndex } from "drizzle-orm/mysql-core"
import { denTypeIdColumn, encryptedMediumTextColumn } from "../columns"

export const CloudConnectorWriteReceiptTable = mysqlTable("cloud_connector_write_receipt", {
  organization_id: denTypeIdColumn("organization", "organization_id").notNull(),
  member_id: denTypeIdColumn("member", "member_id").notNull(),
  key_digest: char("key_digest", { length: 64 }).notNull(),
  approval_digest: char("approval_digest", { length: 64 }).notNull(),
  action_digest: char("action_digest", { length: 64 }).notNull(),
  claim_id: char("claim_id", { length: 36 }).notNull(),
  outcome: encryptedMediumTextColumn("outcome"),
}, (table) => [
  primaryKey({ name: "cloud_connector_write_receipt_pk", columns: [table.organization_id, table.member_id, table.key_digest] }),
  uniqueIndex("cloud_connector_write_receipt_approval").on(table.organization_id, table.member_id, table.approval_digest),
])
