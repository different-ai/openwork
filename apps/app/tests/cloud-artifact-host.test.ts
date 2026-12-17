import { expect, test } from "bun:test"
import { mcpAppResourceUri } from "@openwork/types/mcp-app"
import { cloudArtifactHost } from "../src/react-app/kernel/cloud-artifact-host"
import { createMcpAppActions } from "../src/components/chat/mcp-app-origin"

test("Cloud artifact actions stay with the resolved viewer, document and live launch", async () => {
  const calls: unknown[] = []
  const first = `cob_${"0".repeat(26)}`
  const second = `cob_${"1".repeat(26)}`
  const revision = `cov_${"0".repeat(26)}`
  const resourceUri = mcpAppResourceUri(first, revision)
  const launch = { connectionId: first, resourceUri, toolName: "open_app", arguments: {} }
  const context = { sessionId: null, readOnly: false }
  const host = () => cloudArtifactHost({
    async resolveCloudArtifact() {
      return { serverName: "fixture", html: "Notes", csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] } }
    },
    async callCloudArtifact(...args) { calls.push(args.slice(0, 4)); return { content: [] } },
  }, "org", "https://web.example")
  const endpoint = host()
  const { client, workspaceId } = endpoint
  for (const invalid of [{ ...launch, connectionId: second }, { ...launch, toolName: "storage_write" }]) {
    expect((await client.resolveMcpApp(workspaceId, "fixture_open_app", invalid, context)).app).toBeNull()
  }
  const { app: preview } = await client.resolveMcpApp(workspaceId, "fixture_open_app", launch, { ...context, readOnly: true })
  expect(preview?.resourceUri).toBe(resourceUri)
  expect(preview?.launchId).toBeUndefined()
  const { app } = await client.resolveMcpApp(workspaceId, "fixture_open_app", launch, context)
  if (!app?.launchId) throw new Error("Missing interactive launch")
  const actions = createMcpAppActions({ ...endpoint, ...context }, app)
  const anotherViewer = createMcpAppActions({ ...host(), ...context }, app)
  await expect(anotherViewer.callTool("storage_write", {}, true)).rejects.toThrow()
  const swapped = createMcpAppActions({ ...endpoint, ...context }, { ...app, resourceUri: mcpAppResourceUri(second, revision) })
  await expect(swapped.callTool("storage_write", {}, true)).rejects.toThrow()
  await actions.callTool("storage_write", { title: "Review" }, true)
  await client.releaseMcpApp(workspaceId, app.launchId)
  await expect(actions.callTool("storage_write", {}, true)).rejects.toThrow()
  expect(calls).toEqual([["org", first, revision, { name: "storage_write", arguments: { title: "Review" }, approved: true }]])
})
