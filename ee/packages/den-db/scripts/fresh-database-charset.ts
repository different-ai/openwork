import type { Executor } from "../src/schema-repairs.ts"

export async function readDatabaseCharacterDefaults(executor: Executor) {
  const [defaults] = await executor.query("SELECT default_character_set_name AS charset, default_collation_name AS collation FROM information_schema.SCHEMATA WHERE schema_name = DATABASE()")
  if (typeof defaults?.charset !== "string" || typeof defaults.collation !== "string") {
    throw new Error("[den-db] could not read database character defaults; check access to the selected database before initializing it.")
  }
  return { charset: defaults.charset, collation: defaults.collation }
}

export async function ensureFreshDatabaseUsesUtf8mb4(executor: Executor) {
  if ((await readDatabaseCharacterDefaults(executor)).charset === "utf8mb4") return
  const guidance = "[den-db] fresh database initialization requires a utf8mb4 database default. Ask the database administrator to run ALTER DATABASE CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci in the selected empty database, then retry. No application tables were created."
  try {
    await executor.query("ALTER DATABASE CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci")
  } catch {
    throw new Error(guidance)
  }
  if ((await readDatabaseCharacterDefaults(executor)).charset !== "utf8mb4") throw new Error(guidance)
}
