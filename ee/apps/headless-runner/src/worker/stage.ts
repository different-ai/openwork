import { timingSafeEqual } from "node:crypto"
import { cellTransfer } from "@openwork-ee/cell-host/transfer"
import { STAGE_MAX_BYTES } from "./stage-limit.js"

type Stage = {
  CELL_TRANSFER_TOKEN: string
  HEADLESS_STAGE_FLEET: string
  HEADLESS_S3_BUCKET: string
  HEADLESS_S3_ENDPOINT: string
  HEADLESS_S3_REGION: string
  HEADLESS_CELL: DurableObjectNamespace
}

const statusPath = /^\/cell-transfer\/v1\/cells\/([a-f0-9]{64})\/status$/
const denied = () => Response.json({ error: "unauthorized" }, { status: 401 })
const unavailable = () => Response.json({ error: "migration_staging" }, { status: 503 })

function authorized(req: Request, env: Stage) {
  if (!env.HEADLESS_STAGE_FLEET || !env.CELL_TRANSFER_TOKEN || env.CELL_TRANSFER_TOKEN.length < 32) return false
  const token = Buffer.from("Bearer " + env.CELL_TRANSFER_TOKEN)
  const actual = Buffer.from(req.headers.get("authorization") ?? "")
  return token.length === actual.length && timingSafeEqual(token, actual)
}

export class HeadlessCell {
  constructor(private readonly ctx: DurableObjectState, private readonly env: Stage) {}

  async fetch(req: Request) {
    if (!authorized(req, this.env)) return denied()
    const url = new URL(req.url)
    if (url.search) return unavailable()
    const match = statusPath.exec(url.pathname)
    if (match && req.method === "GET" && match[1] === this.ctx.id.toString()) {
      const { sql, kv } = this.ctx.storage
      const tables = sql.exec<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table'").toArray()
      const pristine = !tables.some(t => !/^(?:_cf_|_litestream_|sqlite_)/i.test(t.name)) && !Array.from(kv.list()).length && await this.ctx.storage.getAlarm() === null
      return Response.json({ marker: kv.get("cell-move-v1") ?? null, pristine })
    }
    return cellTransfer.handle(req, this.ctx, { token: this.env.CELL_TRANSFER_TOKEN, maxBytes: STAGE_MAX_BYTES })
  }
}

export default {
  fetch(req: Request, env: Stage) {
    const url = new URL(req.url)
    if (url.pathname === "/health") return Response.json({ ok: true })
    if (!url.pathname.startsWith("/cell-transfer/") || url.search) return unavailable()
    if (!authorized(req, env)) return denied()
    if (url.pathname === "/cell-transfer/v1/stage" && req.method === "GET") {
      return Response.json({ fleet: env.HEADLESS_STAGE_FLEET, bucket: env.HEADLESS_S3_BUCKET, endpoint: env.HEADLESS_S3_ENDPOINT, region: env.HEADLESS_S3_REGION })
    }
    const match = statusPath.exec(url.pathname)
    if (match && req.method === "GET") {
      const ns = env.HEADLESS_CELL
      return ns.get(ns.idFromString(match[1])).fetch(req)
    }
    return cellTransfer.route(req, { token: env.CELL_TRANSFER_TOKEN, namespace: env.HEADLESS_CELL }) ?? unavailable()
  },
}
