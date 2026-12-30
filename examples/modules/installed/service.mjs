import { timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { pathToFileURL } from "node:url"
import config from "./backend.json" with { type: "json" }

const { descriptor } = config
const [operation] = descriptor.functions
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/

function authorized(secret, header) {
  const expected = Buffer.from("Bearer " + secret)
  const received = Buffer.from(header ?? "")
  return expected.length === received.length && timingSafeEqual(expected, received)
}

async function requestBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw new Error("Request too large.")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

function allowed(call, organizationId) {
  const actor = call?.actor
  return call?.protocol === descriptor.protocol && call.id === descriptor.id &&
    call.revision === descriptor.revision && call.name === operation.name &&
    JSON.stringify(call.permissions) === JSON.stringify(operation.permissions) &&
    typeof call.requestId === "string" && identifier.test(call.requestId) &&
    actor?.kind === "person" && actor.organizationId === organizationId &&
    actor.installationId === descriptor.id && typeof actor.memberId === "string" &&
    identifier.test(actor.memberId) && actor.memberId === actor.actorId &&
    call.input && typeof call.input === "object" && !Array.isArray(call.input) &&
    Object.keys(call.input).length === 0
}

export function briefService({ token, organizationId, assignments }) {
  if (!token || !organizationId || !assignments) throw new Error("Set the service token, organization and assignments.")
  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      res.end(JSON.stringify(body))
    }
    if (!authorized(token, req.headers.authorization)) return send(401, {})
    if (req.method === "GET" && req.url === "/v1/describe") return send(200, descriptor)
    if (req.method !== "POST" || req.url !== "/v1/invoke") return send(404, {})
    try {
      const call = await requestBody(req)
      if (!allowed(call, organizationId)) return send(403, {})
      const result = await assignments(call.actor.memberId)
      send(200, { requestId: call.requestId, result })
    } catch {
      send(400, {})
    }
  })
}

export const sampleShift = {
  shift: "Morning rounds",
  assignments: [
    { time: "08:30", title: "Pick up the new samples", location: "North depot · Loading bay 2" },
    { time: "10:00", title: "Walk through the installation", location: "Harbor workshop · Main entrance" },
    { time: "11:30", title: "Review the floor plan", location: "Garden studio · First floor" },
  ],
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { BRIEF_TOKEN, BRIEF_ORG, BRIEF_MEMBER, PORT } = process.env
  if (!BRIEF_MEMBER) throw new Error("Set BRIEF_MEMBER to the member with sample assignments.")
  briefService({
    token: BRIEF_TOKEN, organizationId: BRIEF_ORG,
    assignments: id => id === BRIEF_MEMBER ? sampleShift : { shift: sampleShift.shift, assignments: [] },
  }).listen(Number(PORT ?? 8909), "127.0.0.1")
}
