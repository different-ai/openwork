import { sql } from "drizzle-orm"
import { bigint, index, int, mysqlEnum, mysqlTable, timestamp, varchar } from "drizzle-orm/mysql-core"
import { denTypeIdColumn } from "../columns"

/**
 * One row per artifact that has a database of saved data. The data itself is
 * in the storage backend named here, never in this table: the row records
 * that a database exists, so it can be listed for admins and removed when the
 * artifact or its organization is deleted, and how large it was after its
 * last write, for admins. `backend` is pinned by the first write: it changes only after a verified
 * migration, when the new binding and digest are recorded together. `deletedAt` is set
 * before a database is removed. Artifact deletion retains the binding for
 * restore; organization erasure releases it after the backend confirms deletion.
 */
export const McpAppStorageTable = mysqlTable(
  "mcp_app_storage",
  {
    configObjectId: denTypeIdColumn("configObject", "config_object_id").notNull().primaryKey(),
    organizationId: denTypeIdColumn("organization", "organization_id").notNull(),
    backend: varchar("backend", { length: 32 }).notNull(),
    // Keep migration history until workerdCellHost retirement. A workerd row with
    // zero attempts was created there. Only a verified cutover sets migratedAt.
    migrationState: mysqlEnum("migration_state", ["pending", "copying", "releasing", "activating", "failed", "migrated"]).notNull().default("pending"),
    migrationAttempts: int("migration_attempts").notNull().default(0),
    migrationNextAt: timestamp("migration_next_at", { fsp: 3 }),
    migrationDigest: varchar("migration_digest", { length: 64 }),
    migrationError: varchar("migration_error", { length: 64 }),
    migratedAt: timestamp("migrated_at", { fsp: 3 }),
    rowCount: int("row_count").notNull().default(0),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    deletedAt: timestamp("deleted_at", { fsp: 3 }),
    createdAt: timestamp("created_at", { fsp: 3 }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    index("mcp_storage_migration_queue").on(table.migrationState, table.migrationNextAt),
    index("mcp_app_storage_organization_id").on(table.organizationId),
  ],
)
