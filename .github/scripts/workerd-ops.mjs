import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

export const fleets = {
  runner: { script: "openwork-headless-runner", className: "HeadlessCell" },
  artifact: { script: "openwork-artifact-storage", className: "ArtifactDatabase" },
}
export function fleetBucket(fleet, uri) {
  const m = /^s3:\/\/([a-z0-9][a-z0-9.-]*)\/workerd\/(runner|artifact)$/.exec(uri)
  if (!m || m[2] !== fleet || !Object.hasOwn(fleets, fleet))
    throw Error("Expected a dedicated s3://bucket/workerd/<fleet> prefix")
  return m[1]
}
export function origin(value) {
  const u = new URL(value)
  if (value !== u.origin || !(u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1")))
    throw Error("Expected a trusted HTTPS origin without a path or credentials")
  return u.origin
}
export function required(key) {
  if (!process.env[key]) throw Error(`Set ${key}`)
  return process.env[key]
}
export function checkS3() {
  for (const key of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"]) required(key)
  origin(required("AWS_ENDPOINT_URL"))
}
export const cli = (name) => fileURLToPath(new URL(`../../ee/packages/cell-host/bin/${name}.mjs`, import.meta.url))
const exec = promisify(execFile)
// The child can print object keys, IDs, bindings or response bodies. Keep those out of public run logs.
export async function run(cmd, args) {
  try {
    return (await exec(cmd, args, { maxBuffer: 64 * 1024 ** 2 })).stdout.trim()
  } catch (err) {
    throw Error(
      `${cmd === process.execPath ? args[0].split("/").at(-1) + " " + args[1] : cmd + " " + args.slice(2, 4).join(" ")} failed (${err.code ?? err.signal})`,
    )
  }
}
export const host = (...args) => run(process.execPath, [cli("cell-host"), ...args])
export const transfer = (...args) => run(process.execPath, [cli("cell-transfer"), ...args])
export const aws = (...args) => run("aws", ["--endpoint-url", required("AWS_ENDPOINT_URL"), ...args])
export async function render(path, params = {}, optional = false) {
  const url = new URL(`https://api.render.com/v1/${path}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const r = await fetch(url, {
    headers: { authorization: `Bearer ${required("RENDER_API_KEY")}`, accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  })
  if (optional && r.status === 404) return null
  if (!r.ok) throw Error(`Render answered ${r.status}`)
  return r.json()
}
export function serviceId(key) {
  const id = required(key)
  if (!/^srv-[a-zA-Z0-9-]+$/.test(id)) throw Error(`Invalid ${key}`)
  return id
}
