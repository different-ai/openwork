#!/usr/bin/env node
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"
import { cellId, celldNamespaceKey } from "../src/identity.mjs"
import { createBucketClient, parseBucket } from "../src/s3.mjs"
import { readBundle, renderConfig } from "../src/workerd-config.mjs"
import { binary, run, writeConfig } from "../src/workerd-process.mjs"

const commands = {
  version: [], config: ["kind", "out", "service", "outbound"],
  dev: ["host", "port", "data-dir", "clean", "logs", "outbound"],
  deploy: ["shared", "bucket", "endpoint", "region", "json", "dry-run"],
  node: ["artifact-listen", "chat-listen", "service", "bucket", "listen", "cluster-addr", "advertise", "data-dir", "outbound", "logs"],
  ready: ["cluster-addr", "url", "timeout-ms"], ids: ["script", "class", "names-file"],
  cells: ["bucket", "script", "class", "endpoint", "json"], nodes: ["bucket", "endpoint", "json"],
}
const bools = ["shared", "clean", "logs", "json", "dry-run"]
function required(o, flag) {
  if (!o[flag]) throw new Error(`missing --${flag}`)
  return o[flag]
}
function namespace(o) { return celldNamespaceKey(required(o, "script"), required(o, "class")) }
function render(path, kind, bundleDir, bundle, o) {
  return renderConfig({ kind, bundle, shared: o.shared, indexPath: relative(dirname(path), join(bundleDir, "index.js")), service: o.service, outbound: o.outbound })
}

async function ready(o) {
  const timeout = Number(o["timeout-ms"] ?? 30_000)
  if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error("--timeout-ms must be a positive integer")
  const urls = [new URL("/ready", `http://${required(o, "cluster-addr")}`)]
  if (o.url) urls.push(new URL(o.url.replace(/\/$/, "") + "/health"))
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const results = await Promise.all(urls.map(async url => {
      try {
        const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(Math.max(1, Math.min(1500, until - Date.now()))) })
        await response.body?.cancel()
        return response.ok
      } catch { return false }
    }))
    if (results.every(Boolean)) return console.log("ready")
    await sleep(Math.max(0, Math.min(200, until - Date.now())))
  }
  throw new Error(`not ready within ${timeout} ms`)
}

async function deploy(dir, o) {
  parseBucket(required(o, "bucket"))
  const bin = await binary()
  const bundle = await readBundle(dir)
  const temp = await mkdtemp(join(tmpdir(), "cell-host-deploy-"))
  try {
    const path = join(temp, "deploy.capnp")
    await writeConfig(path, render(path, "deployment", dir, bundle, o))
    let version = null, revision = null
    if (o["dry-run"]) {
      await run(bin, ["compile", "--config-only", path, "config"], { discard: true })
    } else {
      const args = ["deploy", "--experimental", path, "config", "--name", bundle.name, "--bucket", o.bucket]
      for (const key of ["endpoint", "region"]) if (o[key]) args.push(`--${key}`, o[key])
      const output = await run(bin, args)
      const match = /^catalog revision (\d+) selects deployment "([^"]+)" version ([a-f0-9]{64})$/m.exec(output)
      if (!match || match[2] !== bundle.name) throw new Error("publish returned success but its catalog result was not recognized; check the bucket before retrying")
      revision = Number(match[1]); version = match[3]
    }
    const status = revision === null ? "config compiled; no version computed or catalog accessed" : `version ${version}\ncatalog revision ${revision}`
    console.log(o.json ? JSON.stringify({ name: bundle.name, version, revision }) : status)
  } finally { await rm(temp, { recursive: true, force: true }) }
}

async function serve(kind, dir, o) {
  const bin = await binary()
  const cluster = kind === "node"
  const args = [bin, "serve"]
  let config, listen
  const data = resolve(cluster ? required(o, "data-dir") : o["data-dir"] ?? join(dir, ".cell-host", "dev"))
  const path = join(data, `${kind}.capnp`)
  const disk = join(data, "do-storage")
  const env = { ...process.env }
  const entries = await readdir(data).catch(e => { if (e.code !== "ENOENT") throw e; return [] })
  if (entries.includes(cluster ? "standalone.capnp" : "node.capnp")) throw new Error("cluster and standalone hosts need separate data directories")
  if (cluster) {
    parseBucket(required(o, "bucket"))
    if (env.WORKERD_CLUSTER_KEY && env.WORKERD_CLUSTER_KEY_FILE) throw new Error("set only one of WORKERD_CLUSTER_KEY and WORKERD_CLUSTER_KEY_FILE")
    const key = env.WORKERD_CLUSTER_KEY ?? (env.WORKERD_CLUSTER_KEY_FILE && await readFile(env.WORKERD_CLUSTER_KEY_FILE, "utf8"))
    if (Buffer.byteLength(key?.trimEnd() ?? "") < 32) throw new Error("set a cluster key of at least 32 bytes in WORKERD_CLUSTER_KEY or WORKERD_CLUSTER_KEY_FILE")
    config = renderConfig({ kind, service: required(o, "service"), outbound: o.outbound,
      artifacts: Boolean(o["artifact-listen"]), chat: Boolean(o["chat-listen"]) })
    if (o["artifact-listen"]) args.push("-s", `artifacts=${o["artifact-listen"]}`)
    if (o["chat-listen"]) args.push("-s", `chat=${o["chat-listen"]}`)
    listen = required(o, "listen")
    args.push("--experimental", "--cluster-addr", required(o, "cluster-addr"))
    if (o.advertise) args.push("--cluster-advertise", o.advertise)
    env.WORKERD_CLUSTER_BUCKET = o.bucket
  } else {
    config = render(path, kind, dir, await readBundle(dir, { devVars: true }), o)
    const host = o.host ?? "127.0.0.1"
    listen = `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${o.port ?? "8787"}`
    if (o.clean) {
      if (entries.length && (!entries.includes("standalone.capnp") || entries.some(e => !["standalone.capnp", "do-storage"].includes(e)))) {
        throw new Error("refusing --clean on a directory not dedicated to cell-host dev")
      }
      await rm(disk, { recursive: true, force: true })
    }
  }
  await mkdir(disk, { recursive: true, mode: 0o700 })
  await writeConfig(path, config)
  if (o.logs) args.push("--verbose")
  args.push(path, "config", "-s", `http=${listen}`, "-d", `do-storage=${disk}`)
  // One PID: signals (including SIGKILL) and the supervisor's exit status belong to workerd.
  process.execve(bin, args, env)
}

async function main([command, ...args]) {
  if (!Object.hasOwn(commands, command)) throw new Error(`usage: cell-host <${Object.keys(commands).join("|")}> ...`)
  const options = Object.fromEntries(commands[command].map(key => [key, { type: bools.includes(key) ? "boolean" : "string" }]))
  const { values: o, positionals } = parseArgs({ args, options, allowPositionals: true })
  if (command === "ids") {
    if (o["names-file"] && positionals.length) throw new Error("use --names-file or positional names, not both")
    const key = namespace(o)
    const names = o["names-file"] ? (await readFile(o["names-file"], "utf8")).split(/\r?\n/).filter(Boolean) : positionals
    if (!names.length) throw new Error("provide one or more names")
    for (const name of names) console.log(`${cellId(key, name)}\t${name}`)
    return
  }
  const needsBundle = ["config", "deploy", "dev"].includes(command)
  if (positionals.length !== Number(needsBundle)) throw new Error(needsBundle ? `expected ${command} <bundle dir>` : `unexpected positional argument for ${command}`)
  const dir = needsBundle && resolve(positionals[0])
  switch (command) {
    case "version": {
      const bin = await binary()
      if (!(await run(bin, ["serve", "--help"])).includes("--cluster-addr")) throw new Error("workerd lacks cluster mode; set WORKERD_BIN to workerd 1.20261205.1")
      return console.log(await run(bin, ["--version"]))
    }
    case "config": {
      const path = resolve(required(o, "out")); const kind = required(o, "kind")
      const bundle = await readBundle(dir, { devVars: kind === "standalone" })
      return writeConfig(path, render(path, kind, dir, bundle, o))
    }
    case "dev": return serve("standalone", dir, o)
    case "deploy": return deploy(dir, o)
    case "node": return serve("node", null, o)
    case "ready": return ready(o)
    case "nodes": case "cells": {
      const client = createBucketClient({ bucket: required(o, "bucket"), endpoint: o.endpoint })
      const result = command === "cells" ? await client.cells(namespace(o)) : await client.nodes()
      if (o.json) return console.log(JSON.stringify(result))
      for (const row of result) console.log(typeof row === "string" ? row : [row.id, row.address, new Date(row.expires).toISOString(), row.draining ? "draining" : "not-draining", row.fresh ? "fresh" : "expired"].join("\t"))
    }
  }
}
main(process.argv.slice(2)).catch(e => { console.error(`cell-host: ${e.message}`); process.exitCode = e.exitCode ?? 1 })
