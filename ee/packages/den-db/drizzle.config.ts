import "./src/load-env.ts"
import { defineConfig } from "drizzle-kit"
import { missingDrizzleDbCredentials, resolveDrizzleDbCredentials } from "./src/drizzle-db-credentials.ts"

function credentials() {
  const configured = resolveDrizzleDbCredentials()
  if (configured) return configured
  if (process.argv.some((arg) => arg === "generate" || arg === "export")) {
    return { host: "127.0.0.1", user: "root", password: "" }
  }
  throw new Error(missingDrizzleDbCredentials)
}

export default defineConfig({
  dialect: "mysql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  dbCredentials: credentials(),
})
