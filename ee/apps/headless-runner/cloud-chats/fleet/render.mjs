import { memberHashes } from "./admission.mjs"
import { execFileSync } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { RENDER_OWNER_ID, REPOSITORY, TARGETS, assertRenderService, RENDER_ACTIVE } from "../../../../../.github/scripts/production-deploy.mjs"
import { createBucketClient } from "../../../../packages/cell-host/src/s3.mjs"
import { denOrigin, gatewayOrigin } from "./relay.mjs"

const serviceName = "chat-workerd"
const apiId = TARGETS["api-private"].id
const gatewayId = TARGETS["inference-private"].id
const privateChat = /^chat-workerd(?:-[a-z0-9]{4,12})?:10000$/
const startCommand = "exec node ee/apps/headless-runner/cloud-chats/fleet/node.mjs"
const buildCommand = "bash ee/apps/artifact-storage-cell/scripts/workerd-install-linux.sh .render-bin"

export function assertFleet(service, den, runnerId) {
  const shared = runnerId !== undefined
  const expectedName = shared ? "headless-workerd" : serviceName
  const expectedStart = shared ? "exec node ee/apps/headless-runner/scripts/workerd-render.mjs" : startCommand
  const expectedBuild = shared ? "bash ee/apps/headless-runner/scripts/workerd-install-linux.sh .render-bin" : buildCommand
  const expectedAddress = shared ? /^headless-workerd(?:-[a-z0-9]{4,12})?:10000$/ : privateChat
  const d = service?.serviceDetails
  if (!service?.id?.startsWith("srv-") || service.name !== expectedName || (shared && service.id !== runnerId) || service.ownerId !== RENDER_OWNER_ID || service.type !== "private_service" ||
    !den.environmentId || service.environmentId !== den.environmentId || service.repo !== REPOSITORY || service.branch !== "dev" ||
    service.suspended !== "not_suspended" || service.autoDeploy === "yes" || d?.region !== "virginia" || d.plan !== (shared ? "2c-4g" : "1c-2g") || d.numInstances !== 2 ||
    d.envSpecificDetails?.startCommand !== expectedStart || d.envSpecificDetails?.buildCommand !== expectedBuild || !expectedAddress.test(d.url)) {
    throw new Error("This isn't the expected two-node chat fleet. Check its Render settings before proceeding.")
  }
  return service
}

function variables(data) {
  return Object.entries(data).map(([key, value]) => ({ key, value }))
}

export function provisionSpec(den, env, gateway) {
  assertRenderService(den, "api-private")
  assertRenderService(gateway, "inference-private")
  const details = den.serviceDetails
  const gatewayDetails = gateway.serviceDetails
  if (den.type !== "private_service" || !den.environmentId || details.region !== "virginia") throw new Error("Unexpected Den environment")
  if (gateway.type !== "private_service" || gateway.environmentId !== den.environmentId || gatewayDetails.region !== "virginia") {
    throw new Error("Unexpected AI Gateway environment")
  }
  denOrigin(details.url)
  gatewayOrigin(gatewayDetails.url)
  const { CELL_HOST_BUCKET, AWS_ENDPOINT_URL, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, WORKERD_CLUSTER_KEY, OPENWORK_CHAT_DEN_TOKEN, OPENWORK_CHAT_ORG_ID } = env
  if (!/^s3:\/\/[a-z0-9.-]+\/(?:[a-zA-Z0-9_-]+\/)*cloud-chats$/.test(CELL_HOST_BUCKET ?? "") || !/^https:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com\/?$/.test(AWS_ENDPOINT_URL ?? "") ||
    !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY || !/^org_[0-9a-z]{26}$/.test(OPENWORK_CHAT_ORG_ID ?? "") ||
    ![WORKERD_CLUSTER_KEY, OPENWORK_CHAT_DEN_TOKEN].every(v => /^[a-f0-9]{64}$/.test(v ?? "")) || WORKERD_CLUSTER_KEY === OPENWORK_CHAT_DEN_TOKEN) throw new Error("Incomplete fleet settings")
  return {
    name: serviceName, type: "private_service", repo: REPOSITORY, ownerId: RENDER_OWNER_ID, environmentId: den.environmentId, branch: "dev", autoDeployTrigger: "off",
    serviceDetails: {
      region: "virginia", plan: "1c-2g", numInstances: 2, runtime: "node", maxShutdownDelaySeconds: 60,
      envSpecificDetails: { buildCommand, startCommand },
    },
    envVars: variables({ NODE_VERSION: "24.24.0", PORT: "10000", WORKERD_BIN: ".render-bin/workerd", CHAT_DEN_ADDRESS: details.url, CHAT_GATEWAY_ADDRESS: gatewayDetails.url,
      CELL_HOST_BUCKET, AWS_REGION: "auto", AWS_ENDPOINT_URL, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, WORKERD_CLUSTER_KEY, OPENWORK_CHAT_DEN_TOKEN, OPENWORK_CHAT_ORG_ID,
      OPENWORK_CHAT_MEMBER_HASHES: memberHashes(env.OPENWORK_CHAT_MEMBER_HASHES) || "none" }),
  }
}

async function render(path, method = "GET", data) {
  const response = await fetch(`https://api.render.com/v1/${path}`, {
    headers: { authorization: `Bearer ${process.env.RENDER_API_KEY}`, "content-type": "application/json", accept: "application/json" },
    method, body: data && JSON.stringify(data), redirect: "error", signal: AbortSignal.timeout(45000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Render ${method} ${path.split("?")[0]} failed (${response.status}). Check the dashboard before retrying.`)
  }
  if (method === "PUT" || response.status === 204) { await response.body?.cancel(); return }
  return response.json()
}

async function deployments(id) {
  return (await render(`services/${id}/deploys?limit=20`)).map(row => row.deploy ?? row)
}

async function awaitLive(id, deployment) {
  if (!/^dep-[a-z0-9]+$/.test(deployment ?? "")) throw new Error("Missing Render deployment ID")
  const end = Date.now() + 15 * 60_000
  let previous
  while (Date.now() < end) {
    const { status } = await render(`services/${id}/deploys/${deployment}`)
    if (status !== previous) console.log(`Render ${deployment}: ${status}`)
    if (status === "live") return
    if (!RENDER_ACTIVE.has(status)) throw new Error("Deployment did not go live")
    previous = status
    await delay(10_000)
  }
  throw new Error("Deployment did not become ready in time")
}

async function verifyPeers() {
  const client = createBucketClient({ bucket: process.env.CELL_HOST_BUCKET })
  const deadline = Date.now() + 150_000
  while (Date.now() < deadline) {
    const addresses = new Set((await client.nodes()).filter(n => n.fresh && !n.draining).map(n => n.address))
    if (addresses.size === 2) return console.log("Two distinct serving chat peers hold current R2 leases.")
    await delay(5000)
  }
  throw new Error("Missing chat peers. Leave the organization disabled.")
}

async function main(mode) {
  const sha = process.env.GITHUB_SHA
  if (!process.env.RENDER_API_KEY || process.env.GITHUB_REPOSITORY !== "different-ai/openwork" || process.env.GITHUB_REF !== "refs/heads/dev" || !/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("Only a protected dev deployment can run this job")
  const den = await render(`services/${apiId}`)
  const gateway = await render(`services/${gatewayId}`)
  const shared = process.env.SHARED_FLEET === "all"
  let service
  if (shared) {
    assertRenderService(den, "api-private")
    assertRenderService(gateway, "inference-private")
    const id = process.env.RUNNER_SERVICE
    if (mode === "provision" || !/^srv-[a-z0-9]+$/.test(id ?? "") || !process.env.CELL_HOST_BUCKET?.endsWith("/headless-runner") ||
      gateway.environmentId !== den.environmentId) throw new Error("Expected an existing shared runner fleet")
    gatewayOrigin(gateway.serviceDetails.url)
    service = assertFleet(await render(`services/${id}`), den, id)
    const setting = await render(`services/${id}/env-vars/WORKERD_SHARED_FLEET`)
    if (setting.value !== "all") throw new Error("Enable the shared chat listener before rolling or connecting")
  } else {
    const spec = provisionSpec(den, process.env, gateway)
    const listed = await render(`services?ownerId=${RENDER_OWNER_ID}&name=${serviceName}&includePreviews=false&limit=100`)
    const matches = listed.map(row => row.service ?? row).filter(s => s.name === serviceName)
    if (matches.length > 1) throw new Error("Ambiguous chat services")
    let target = matches[0]
    if (!target) {
      if (mode !== "provision") throw new Error("Provision the private chat fleet first")
      const result = await render("services", "POST", spec)
      if (!result.service?.id?.startsWith("srv-")) throw new Error("Check the Render service creation result before retrying")
      console.log(`Created private service ${result.service.id}`)
      await awaitLive(result.service.id, result.deployId)
      target = await render(`services/${result.service.id}`)
    }
    service = assertFleet(target, den)
  }
  if (mode === "roll") {
    if ((await deployments(service.id)).some(d => RENDER_ACTIVE.has(d.status))) throw new Error("A fleet deployment is already in progress")
    const members = memberHashes(process.env.OPENWORK_CHAT_MEMBER_HASHES)
    await render(`services/${service.id}/env-vars/OPENWORK_CHAT_MEMBER_HASHES`, "PUT", { value: members || "none" })
    await render(`services/${service.id}/env-vars/CHAT_GATEWAY_ADDRESS`, "PUT", { value: gateway.serviceDetails.url })
    const next = await render(`services/${service.id}/deploys`, "POST", { commitId: sha })
    await awaitLive(service.id, next.id)
    await delay(25000)
  }
  const chatDeploys = await deployments(service.id)
  if (chatDeploys.some(d => RENDER_ACTIVE.has(d.status)) || !chatDeploys.some(d => d.status === "live")) throw new Error("Wait for a stable chat deployment")
  await verifyPeers()
  if (mode !== "connect") return
  const live = await deployments(apiId)
  const commitId = live.find(d => d.status === "live")?.commit?.id
  if (!/^[a-f0-9]{40}$/.test(commitId ?? "") || live.some(d => RENDER_ACTIVE.has(d.status))) throw new Error("Wait for the current Den deploy to finish")
  execFileSync("git", ["merge-base", "--is-ancestor", commitId, sha], { stdio: "ignore" })
  execFileSync("git", ["diff", "--exit-code", "--quiet", commitId, sha, "--", "ee/apps/den-api/src/remote-sessions", "ee/apps/den-api/src/routes/remote-sessions"], { stdio: "ignore" })
  const { OPENWORK_CHAT_CELL_TOKEN, OPENWORK_CHAT_DEN_TOKEN, OPENWORK_CHAT_MODEL_ID } = process.env
  if (!/^[0-9a-f]{64}$/.test(OPENWORK_CHAT_CELL_TOKEN ?? "") || OPENWORK_CHAT_CELL_TOKEN === OPENWORK_CHAT_DEN_TOKEN || !/^gwm_[a-z0-9_]{20,180}$/.test(OPENWORK_CHAT_MODEL_ID ?? "")) throw new Error("Invalid Den chat configuration")
  const settings = { OPENWORK_CHAT_CELL_TOKEN, OPENWORK_CHAT_DEN_TOKEN, OPENWORK_CHAT_MODEL_ID, OPENWORK_CHAT_CELL_URL: `http://${service.serviceDetails.url}` }
  for (const [key, value] of Object.entries(settings)) await render(`services/${apiId}/env-vars/${key}`, "PUT", { value })
  const deploy = await render(`services/${apiId}/deploys`, "POST", { commitId })
  await awaitLive(apiId, deploy.id)
  console.log("Connected Den to the fleet without modifying feature access.")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2])
