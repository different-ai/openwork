import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { Server } from "node:http"
import test from "node:test"
import { serveDenHttp } from "../src/http-server.js"

test("Den keeps idle HTTP connections open longer than the managed AWS load balancer", async (t) => {
  const terraform = readFileSync(new URL("../../../../infra/terraform/modules/openwork-aws-ecs/alb.tf", import.meta.url), "utf8")
  const alb = terraform.match(/^resource\s+"aws_lb"\s+"this"\s*\{.*?^\}/ms)?.[0]
  const idleSeconds = alb?.match(/^\s*idle_timeout\s*=\s*(\d+)\s*(?:#.*)?$/m)?.[1]
  assert.ok(idleSeconds, "Expected a numeric idle_timeout on the managed AWS ALB")

  const server = serveDenHttp({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") })
  t.after(() => server.close())
  await once(server, "listening")
  assert.ok(server instanceof Server)
  assert.ok(server.keepAliveTimeout > Number(idleSeconds) * 1000,
    `Den keep-alive (${server.keepAliveTimeout} ms) must outlast the ALB idle timeout (${idleSeconds} s)`)
})

test("Den HTTP keeps idle connections open past GCP and AWS load balancer timeouts without extending headersTimeout", async (t) => {
  const server = serveDenHttp({ hostname: "127.0.0.1", fetch: () => new Response(), port: 0 })
  await once(server, "listening")
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))
  assert.ok(server instanceof Server)
  assert.equal(server.keepAliveTimeout, 620_000)
  assert.equal(server.headersTimeout, 60_000)
})
