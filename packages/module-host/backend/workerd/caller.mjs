import { describeBackend, validated } from "../contract.mjs"
import { workerdBackend } from "../transports.mjs"

// Exercise the actual service boundary without the adapter's preflight checks.
async function checkEnvelope(service, token, call) {
  const send = async (body, expected, type = "application/json") => {
    const response = await service.fetch("https://backend.invalid/v1/invoke", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": type }, body,
    })
    if (response.status !== expected || response.headers.get("content-type") !== "application/json") {
      throw new Error("Expected JSON HTTP " + expected + ", received HTTP " + response.status)
    }
    const value = await response.json()
    if (expected !== 200 && Object.keys(value).length) throw new Error("Unexpected denial details")
    return value
  }
  for (const requestId of ["", 1, "bad id", "-start", "a".repeat(97), "line\n", "a.b"]) {
    await send(JSON.stringify({ ...call, requestId }), 400)
  }
  for (const change of [
    { protocol: "v2" }, { revision: call.revision + "-changed" }, { id: "other" }, { name: "unknown" }, { extra: true },
    { input: { text: "ok", actor: call.actor } }, { input: null },
  ]) await send(JSON.stringify({ ...call, ...change }), 400)
  for (const change of [
    { actor: null }, { actor: { ...call.actor, extra: true } }, { actor: { ...call.actor, memberId: "other" } },
    { actor: { ...call.actor, actorId: "member" } }, { actor: { ...call.actor, kind: "person" } },
    { actor: { ...call.actor, installationId: "other" } }, { permissions: ["storage.read"] },
  ]) await send(JSON.stringify({ ...call, ...change }), 403)
  const raw = JSON.stringify(call)
  for (const type of ["text/plain", "application/json; charset=utf-16", "application/json, application/json"]) {
    await send(raw, 415, type)
  }
  await send("not json", 400)
  await send(raw.replace('"actorId":', '"actorId":"other","actorId":'), 400)
  await send(raw.replace('"protocol":', '"protocol":"other","protocol":'), 400)
  const broken = new TextEncoder().encode(raw)
  broken[raw.indexOf("Hello")] = 255
  await send(broken, 400)

  const requestId = "1:_-" + "x".repeat(92)
  const text = 'Label: "é" \\ path'
  const payload = JSON.stringify({ ...call, requestId, input: { text } })
  const boundary = payload + " ".repeat(1_048_576 - new TextEncoder().encode(payload).length)
  const reply = await send(boundary, 200, 'application/json; charset="utf-8"')
  if (reply.requestId !== requestId || reply.result !== text) throw new Error("Boundary echo mismatch")
  await send(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(boundary))
      controller.enqueue(new Uint8Array([32]))
      controller.close()
    },
  }), 413)
  console.log("Strict envelope, actor, request ID, UTF-8 and byte limit checks passed")
}

export default {
  async test(_controller, env) {
    const service = env.BACKEND
    const backend = workerdBackend({ service, token: env.TOKEN })
    const review = await describeBackend(backend)
    if (review.digest !== env.APPROVED_DIGEST) throw new Error("Unreviewed descriptor")
    const { protocol, id, revision, functions } = review.descriptor
    if (protocol !== "openwork.backend.v1" || id !== "echo" || functions[0].name !== "echo" || functions[0].tool !== true) {
      throw new Error("Discovery failed")
    }
    const call = {
      protocol, id, revision, name: functions[0].name, input: validated(functions[0].input, { text: "Hello from workerd" }), requestId: "run1",
      actor: { organizationId: "org", installationId: "install", memberId: "member", actorId: "agent", kind: "agent" },
      permissions: [],
    }
    const result = validated(functions[0].output, await backend.invoke(call), true)
    if (result !== call.input.text) throw new Error("Unexpected echo result")
    for (const attempt of [
      () => workerdBackend({ service, token: "wrong" }).describe(),
      () => backend.invoke({ ...call, actor: { ...call.actor, organizationId: "other" } }),
    ]) {
      try { await attempt() }
      catch (error) {
        if (error.code === "backend_failed" && !error.message.includes("private diagnostic")) continue
        throw error
      }
      throw new Error("Expected the service to deny the request")
    }
    await checkEnvelope(service, env.TOKEN, call)
    console.log("Service binding passed discovery, invocation and denial checks")
  },
}
