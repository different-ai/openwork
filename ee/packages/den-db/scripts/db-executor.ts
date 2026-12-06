import type { ConnectionOptions } from "mysql2/promise"
import { parseMySqlConnectionConfig } from "../src/mysql-config.ts"

export type Executor = {
  query: (sql: string, args?: (string | number)[]) => Promise<Record<string, unknown>[]>
  close: () => Promise<void>
}

function toRecordRows(rows: unknown): Record<string, unknown>[] {
  if (!Array.isArray(rows)) return []
  const out: Record<string, unknown>[] = []
  for (const row of rows) {
    if (typeof row === "object" && row !== null) out.push(row as Record<string, unknown>)
  }
  return out
}

export async function createMysqlExecutor(config: ConnectionOptions): Promise<Executor> {
  const mysql = await import("mysql2/promise")
  const connection = await mysql.createConnection(config)
  return {
    async query(statement, args = []) {
      const [rows] = await connection.query(statement, args)
      return toRecordRows(rows)
    },
    close: () => connection.end(),
  }
}

async function planetscaleExecutor(host: string, username: string, password: string): Promise<Executor> {
  const { Client } = await import("@planetscale/database")
  const client = new Client({ host, username, password })
  return {
    async query(statement, args = []) {
      const result = await client.execute(statement, args)
      return toRecordRows(result.rows)
    },
    async close() {},
  }
}

export async function createExecutor(): Promise<Executor> {
  const databaseUrl = process.env.DATABASE_URL?.trim()
  if (databaseUrl) return createMysqlExecutor(parseMySqlConnectionConfig(databaseUrl))

  const host = process.env.DATABASE_HOST?.trim()
  const username = process.env.DATABASE_USERNAME?.trim()
  const password = process.env.DATABASE_PASSWORD ?? ""
  if (!host || !username) {
    throw new Error("Provide DATABASE_URL, or DATABASE_HOST/DATABASE_USERNAME/DATABASE_PASSWORD.")
  }
  return planetscaleExecutor(host, username, password)
}
