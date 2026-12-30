#!/usr/bin/env node
// Conformance test for a developer-owned service with the synthetic meetings fixture.
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { generateClient, remoteBackend } from "../index.mjs"
import { openOffice } from "./office.mjs"
import meetings from "./meetings.json" with { type: "json" }

function expect(value) {
  if (!value) throw new Error("The fixture contract did not match.")
}

export function mcp(tools) {
  let id = 0
  return async (method, params = {}) => {
    const response = await fetch(new URL("/mcp", tools.origin), {
      method: "POST", headers: {
        authorization: "Bearer " + tools.token, accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    })
    expect(response.status === 200)
    const value = await response.json()
    expect(value.id === id)
    return value
  }
}

// Generate only from this local, reviewed fixture. Never run remote source.
async function loadClient() {
  const dir = await mkdtemp(join(tmpdir(), "openwork-client-"))
  try {
    const file = join(dir, "meetings.mts")
    await writeFile(file, generateClient(meetings), { flag: "wx" })
    return (await import(pathToFileURL(file).href)).createClient
  } finally { await rm(dir, { recursive: true, force: true }) }
}

export async function checkMeetings(backend, approvedDigest) {
  const office = await openOffice(backend, approvedDigest)
  try {
    const createClient = await loadClient()
    const client = createClient(office.client)
    const matches = await client.searchMeetings({ query: "planning" })
    expect(matches.some(row => row.id === "m1" && row.title === "Planning"))
    const saved = await client.getMeeting({ id: "m1" })
    expect(saved?.id === "m1" && saved.title === "Planning")
    const request = mcp(office.tools)
    const tools = (await request("tools/list")).result.tools
    const tool = { name: "meetings_getMeeting", arguments: { id: "m1" } }
    expect(tools.length === 1 && tools[0].name === tool.name && tools[0].annotations.readOnlyHint)
    const response = await request("tools/call", tool)
    const result = JSON.parse(response.result.content[0].text)
    expect(result.id === saved.id && result.notes === saved.notes)
    expect(office.revokeAgent() && (await request("tools/call", tool)).error)
    return { functions: ["searchMeetings", "getMeeting"], tools: [tool.name], revoked: true }
  } finally { await office.close() }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [origin, approved, ...rest] = process.argv.slice(2)
  if (!origin || !approved || rest.length) {
    console.error("Use node examples/check.mjs <origin> <approved-installation-digest>.")
    process.exitCode = 1
  } else {
    try {
      const backend = remoteBackend({ origin, token: process.env.OPENWORK_BACKEND_TOKEN })
      console.log(JSON.stringify(await checkMeetings(backend, approved)))
    } catch {
      console.error("Check the approved Office plan, backend credential, descriptor and synthetic meeting fixture.")
      process.exitCode = 1
    }
  }
}
