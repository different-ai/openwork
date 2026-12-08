// Ledger outside the cluster prefix: a selected catalog version is not a serving version.
import { appendFile, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createBucketClient } from "../../ee/packages/cell-host/src/s3.mjs"
import { aws, checkS3, fleetBucket, fleets, host, origin, render, required, serviceId } from "./workerd-ops.mjs"

const digest = /^[0-9a-f]{64}$/
const sha = /^[0-9a-f]{40}$/
export function selected(catalog, script) {
  if (catalog === null) return null
  const version = catalog.deployments?.[script]?.version
  if (
    catalog.format !== 1 ||
    !Number.isSafeInteger(catalog.revision) ||
    catalog.revision < 1 ||
    !digest.test(version) ||
    Object.keys(catalog.deployments).length !== 1
  )
    throw Error("Unexpected catalog in dedicated fleet prefix")
  return { version, revision: catalog.revision }
}
export function baseFor(live, record) {
  if (!live && !record) return ""
  if (
    !live ||
    !record ||
    record.status !== "verified" ||
    record.version !== live.version ||
    record.revision !== live.revision ||
    !sha.test(record.commit)
  )
    throw Error("Catalog has no matching verified rollout. Finish or reconcile the previous rollout before publishing.")
  return record.commit
}
export function verifyRestart(live, record, expected, nodes, count) {
  if (
    !digest.test(expected) ||
    !live ||
    record?.status !== "pending" ||
    expected !== live.version ||
    record.version !== expected ||
    live.revision !== record.revision ||
    !sha.test(record.commit) ||
    !Array.isArray(record.nodes)
  )
    throw Error("No matching pending publication")
  const fresh = nodes.filter((n) => n.fresh)
  if (
    !Number.isSafeInteger(count) ||
    count < 2 ||
    fresh.length !== count ||
    fresh.some((n) => n.draining || record.nodes.includes(n.id))
  )
    throw Error("Not every expected node holds a fresh, non-draining, post-publication lease")
}
export async function checkServingLogs({ instances, service, ownerId, since, script, version }, query = render) {
  if (!ownerId || !Number.isFinite(Date.parse(since))) throw Error("Missing rollout log window or service owner")
  if (new Set(instances.map((i) => i.id)).size !== instances.length) throw Error("Duplicate Render instance")
  const text = `cluster: serving deployment \"${script}\" at version`
  for (const { id } of instances) {
    if (!id) throw Error("Invalid Render instance")
    const page = await query("logs", {
      ownerId,
      resource: service,
      instance: id,
      startTime: since,
      direction: "backward",
      text,
      limit: 1,
    })
    const last = page.logs?.[0]
    if (
      last?.message?.trim() !== `${text} ${version}` ||
      !last.labels?.some((label) => label.name === "instance" && label.value === id)
    )
      throw Error(
        "A current instance has no matching workerd startup log for this rollout. Check instance logs and retry verify; do not republish.",
      )
  }
}
export function pinnedBuild(command, version) {
  const pins = [...(command || "").matchAll(/cloudflare\/workerd\/releases\/download\/v([0-9.]+)\//g)].map((m) => m[1])
  if (!pins.length || pins.some((p) => p !== version))
    throw Error("Render build must download the same literal pinned workerd release as CI")
}
export function consistentToken(token, neutral, legacy) {
  if (
    typeof token !== "string" ||
    token.length < 24 ||
    (neutral && legacy && neutral !== legacy) ||
    token !== (neutral || legacy)
  )
    throw Error("Artifact service and Den must have the same storage bearer; check both Den token spellings")
  return token
}
export async function artifactFleetToken(token, readDenVariable) {
  const workerd = await readDenVariable("DEN_ARTIFACT_STORAGE_WORKERD_TOKEN")
  if (workerd) {
    if (typeof token !== "string" || token.length < 24 || token !== workerd)
      throw Error("Artifact service bearer does not match DEN_ARTIFACT_STORAGE_WORKERD_TOKEN")
    return token
  }
  return consistentToken(token, await readDenVariable("DEN_ARTIFACT_STORAGE_CELL_TOKEN"), await readDenVariable("DEN_ARTIFACT_STORAGE_CELLD_TOKEN"))
}
async function maybe(client, key) {
  try {
    return await client.getJson(key)
  } catch (e) {
    if (e.status === 404) return null
    throw e
  }
}
async function main(command) {
  const fleet = required("FLEET"),
    bucket = required("CELL_HOST_BUCKET"),
    name = fleetBucket(fleet, bucket),
    url = origin(required("FLEET_URL"))
  if (command === "paths") {
    const id = required("GITHUB_RUN_ID"),
      attempt = required("GITHUB_RUN_ATTEMPT")
    if (!/^\d+$/.test(id) || !/^\d+$/.test(attempt)) throw Error("Invalid GitHub run ID or attempt")
    await appendFile(required("GITHUB_ENV"), `PREFLIGHT_BUCKET=s3://${name}/workerd-ci/${fleet}/${id}-${attempt}\n`)
    return
  }
  if (command === "service") {
    const service = serviceId("RENDER_SERVICE_ID")
    const details = await render(`services/${service}`)
    pinnedBuild(details.serviceDetails?.envSpecificDetails?.buildCommand, required("WORKERD_VERSION"))
    const variable = async (id, key) => (await render(`services/${id}/env-vars/${key}`, {}, true))?.value
    if (
      (await variable(service, "CELL_HOST_BUCKET")) !== bucket ||
      (await variable(service, "CELL_HOST_PUBLIC_URL")) !== url
    )
      throw Error("Render service points at a different workerd bucket or app URL")
    if (fleet === "artifact") {
      const den = serviceId("DEN_RENDER_SERVICE_ID")
      const token = await artifactFleetToken(await variable(service, "ARTIFACT_STORAGE_TOKEN"), (key) => variable(den, key))
      await writeFile(join(required("RUNNER_TEMP"), "storage-token"), token, { flag: "wx", mode: 0o600 })
    }
    return
  }
  checkS3()
  const script = fleets[fleet].script,
    client = createBucketClient({ bucket }),
    ledger = `workerd-ci/${fleet}/rollout.json`
  const live = selected(await maybe(client, "v1/deploy/catalog.json"), script)
  const record = await maybe(createBucketClient({ bucket: `s3://${name}` }), ledger)
  const save = async (data) => {
    const file = join(required("RUNNER_TEMP"), "workerd-rollout.json")
    await writeFile(file, JSON.stringify(data), { mode: 0o600 })
    await aws("s3", "cp", file, `s3://${name}/${ledger}`, "--only-show-errors")
  }
  if (command === "base") {
    await appendFile(required("GITHUB_OUTPUT"), `base=${baseFor(live, record)}\n`)
  } else if (command === "published") {
    const { version, revision } = JSON.parse(await readFile(join(required("RUNNER_TEMP"), "publication.json"), "utf8"))
    if (!live || version !== live.version || revision !== live.revision)
      throw Error("Publication no longer selected by the catalog")
    const commit = required("GITHUB_SHA")
    if (!sha.test(commit)) throw Error("Invalid source commit")
    const nodes = JSON.parse(await host("nodes", "--bucket", bucket, "--json")).map((n) => n.id)
    await save({ ...live, commit, status: "pending", nodes, publishedAt: new Date().toISOString() })
    const message = `Published ${version} (revision ${revision}), NOT rolled out. Using individual instance supervision, SIGTERM and restart one node, then run cell-host ready --cluster-addr <its-private-IP:port> --url http://<its-app-IP:port> before restarting the next. Check the pinned binary on every node. If you cannot target individual instances, stop. After the last node, dispatch verify with this digest. See docs/operations/workerd-fleets.md.`
    await appendFile(required("GITHUB_STEP_SUMMARY"), message + "\n")
    throw Error(message)
  } else if (command === "verify" || command === "finish") {
    const instances = await render(`services/${serviceId("RENDER_SERVICE_ID")}/instances`)
    const nodes = JSON.parse(await host("nodes", "--bucket", bucket, "--json"))
    verifyRestart(live, record, required("ROLLED_VERSION"), nodes, instances?.length)
    const service = serviceId("RENDER_SERVICE_ID")
    const { ownerId } = await render(`services/${service}`)
    await checkServingLogs({ instances, service, ownerId, since: record.publishedAt, script, version: live.version })
    if (command === "finish") {
      await save({ ...live, commit: record.commit, status: "verified" })
      console.log(
        "Operator roll confirmed, leases replaced, each instance logged the selected version, application smoke passed. App responses do not attest the deployment digest.",
      )
    }
  } else throw Error("Unknown deployment operation")
}
if (import.meta.main) await main(process.argv[2])
