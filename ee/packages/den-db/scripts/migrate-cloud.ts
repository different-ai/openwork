import "../src/load-env.ts"
import { fileURLToPath } from "node:url"
import { missingDrizzleDbCredentials, resolveDrizzleDbCredentials } from "../src/drizzle-db-credentials.ts"
import { runResumableMigrations } from "../src/resumable-migrate.ts"
import { createMysqlExecutor } from "./db-executor.ts"

async function main() {
  const config = resolveDrizzleDbCredentials()
  if (!config) throw new Error(missingDrizzleDbCredentials)
  const executor = await createMysqlExecutor(config).catch((cause: unknown) => {
    throw new Error("[den-db] Could not open the migration connection", { cause })
  })
  try {
    await runResumableMigrations(executor, fileURLToPath(new URL("../drizzle", import.meta.url)), { advisoryLock: false })
  } catch (error) {
    await executor.close().catch(() => {})
    throw error
  }
  await executor.close().catch((cause: unknown) => {
    throw new Error("[den-db] Could not close the migration connection", { cause })
  })
}

main().catch((error: unknown) => {
  const cause = error instanceof Error ? error.cause : undefined
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined
  const message = error instanceof Error ? error.message : "[den-db] Database migration failed"
  console.error(typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? `${message} (cause code: ${code})` : message)
  process.exitCode = 1
})
