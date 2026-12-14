import { DurableObject } from "cloudflare:workers"

export class Ledger extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec("CREATE TABLE IF NOT EXISTS entries(seq INTEGER PRIMARY KEY, value TEXT NOT NULL)")
  }
  write(value) {
    return this.sql.exec("INSERT INTO entries(value) VALUES (?) RETURNING seq,value", value).one()
  }
  alarm() { this.write("alarm") }
  webSocketMessage(socket, message) { socket.send(message) }
  webSocketClose(socket, code) { socket.close(code === 1006 ? 1000 : code) }
  async fetch(request) {
    const url = new URL(request.url)
    switch (url.pathname) {
      case "/write": return Response.json(this.write(url.searchParams.get("value")))
      case "/rows": return Response.json(this.sql.exec("SELECT seq,value FROM entries ORDER BY seq").toArray())
      case "/alarm":
        await this.ctx.storage.setAlarm(Date.now() + Number(url.searchParams.get("delay")))
        return new Response("scheduled")
      case "/ws": {
        const [client, server] = Object.values(new WebSocketPair())
        this.ctx.acceptWebSocket(server)
        return new Response(null, { status: 101, webSocket: client })
      }
      default: return new Response(null, { status: 404 })
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const id = env.NS.idFromName(url.searchParams.get("name") ?? "first")
    if (url.pathname === "/id") return new Response(id.toString())
    if (url.pathname === "/version") return new Response(env.VERSION)
    if (url.pathname === "/health") return new Response("ok")
    if (url.pathname === "/require") return new Response(typeof globalThis.require("node:net").connect)
    if (url.pathname === "/outbound") {
      try { return await fetch("http://127.0.0.1:18914/health") }
      catch { return new Response("refused", { status: 502 }) }
    }
    return env.NS.get(id).fetch(request)
  },
}
