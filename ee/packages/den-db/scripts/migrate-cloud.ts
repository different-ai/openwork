import "../src/load-env.ts"
import { fileURLToPath } from "node:url"
import { missingDrizzleDbCredentials, resolveDrizzleDbCredentials } from "../src/drizzle-db-credentials.ts"
import { runResumableMigrations } from "../src/resumable-migrate.ts"
import { createMysqlExecutor } from "./db-executor.ts"

async function main() {
  const config = resolveDrizzleDbCredentials()
  if (!config) throw new Error(missingDrizzleDbCredentials)
  const executor = await createMysqlExecutor(config)
  try {
    await runResumableMigrations(executor, fileURLToPath(new URL("../drizzle", import.meta.url)))
  } finally {
    await executor.close()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "[den-db] Database migration failed")
  process.exitCode = 1
})
