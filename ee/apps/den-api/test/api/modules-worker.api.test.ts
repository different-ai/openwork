import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { serve } from "@hono/node-server"
import { Hono } from "hono"
import { buildCliTarGz } from "../../../../../packages/cli/scripts/pack-cli.js"
import { bootDen, field, strings, summary, text } from "./harness.js"
import { moduleWorker } from "./module-worker-fixture.js"
import { grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const root = fileURLToPath(new URL("../../../../../", import.meta.url))

test("the packaged CLI and remote worker use the calling member's self-hosted Gateway grants and usage ledger", async t => {
  t.after(stubPublicModelCatalog({ "gpt-6-luna": {
    id: "gpt-6-luna", name: "Fixture Luna", limit: { context: 100000, output: 1000 }, cost: { input: 1, output: 2 },
  } }))
  let completions = 0
  let responses = 0
  const gateway = new Hono()
  const listening = Promise.withResolvers<string>()
  const proxy = serve({ fetch: gateway.fetch, hostname: "127.0.0.1", port: 0 }, info => listening.resolve(`http://127.0.0.1:${info.port}`))
  t.after(() => { proxy.close() })
  const baseUrl = await listening.promise
  const den = await bootDen({ env: {
    DEN_DEPLOYMENT: "self_hosted", GATEWAY_ENABLED: "true",
    GATEWAY_PROXY_BASE_URL: baseUrl, GATEWAY_PUBLIC_BASE_URL: baseUrl,
  } })
  t.after(() => den.close())
  const [{ registerProxyRoutes }, gatewayDb, { updateRequestLogInDb }] = await Promise.all([
    import("../../../gateway/src/proxy.js"), import("../../../gateway/src/db.js"), import("../../../gateway/src/request-log.js"),
  ])
  t.after(async () => {
    await gatewayDb.closeUsageWriteDatabase()
    if ("end" in gatewayDb.client) await gatewayDb.client.end()
  })
  const recorded = Promise.withResolvers<boolean>()
  registerProxyRoutes(gateway, {
    findActiveInferenceKey: async () => null,
    assertOrganizationManagedModelsAllowed: async () => {}, getOpenRouterProviderKey: async () => null,
    ensureUsableBuckets: async () => { throw new Error("Unexpected managed allowance") },
    reporter: { request: () => {}, handledError: () => {} },
    fetch: async (url, init) => {
      const upstream = new Request(url, init)
      assert.ok(upstream.headers.get("authorization") === "Bearer fixture-openai-private-key")
      const body = await upstream.json()
      assert.equal(body.model, "gpt-6-luna")
      if (upstream.url.endsWith("/responses")) {
        assert.equal(body.input, "A short note.")
        assert.equal(body.max_output_tokens, 80)
        responses++
        return Response.json({
          model: body.model, object: "response", status: "completed",
          output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Edited note" }] }],
          usage: { input_tokens: 11, output_tokens: 3, total_tokens: 14 },
        })
      }
      assert.ok(upstream.url.endsWith("/chat/completions"))
      assert.equal(body.messages[1].content, "A short note.")
      completions++
      return Response.json({
        model: "gpt-6-luna", choices: [{ message: { role: "assistant", content: "Short summary" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 31, completion_tokens: 7, total_tokens: 38 },
      })
    },
    updateRequestLog: async row => {
      const persisted = await updateRequestLogInDb(row)
      recorded.resolve(persisted)
      return persisted
    },
  })
  const { owner, orgId } = await den.createOrg(await den.signUp("Module Publisher"), "Private module test")
  const member = await den.newMember(owner, orgId, "Module Reader")
  const admin = den.as(owner, orgId)
  const user = den.as(member, orgId)
  const aliases = await grantGatewayModels(den, owner, orgId, [member], ["gpt-6-luna", "gpt-fixture-other"])
  const model = aliases["gpt-6-luna"]
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const worker = await moduleWorker(t, admin, model)
  const { connectionId } = worker
  const tmp = await mkdtemp(join(tmpdir(), "openwork-modules-test-"))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const install = join(tmp, "installed")
  const archive = join(tmp, "openwork-cli.tar.gz")
  await mkdir(install)
  await writeFile(archive, buildCliTarGz(join(root, "packages/cli")))
  await promisify(execFile)("tar", ["-xzf", archive, "-C", install])
  const source = await readFile(join(root, "examples/modules/remote-worker/openwork.json"), "utf8")
  await writeFile(join(tmp, "openwork.json"), source.replaceAll("REPLACE_CONNECTION_ID", connectionId).replaceAll("gwm_REPLACE_ME", model))
  const address = Promise.withResolvers<string>()
  const http = serve({ fetch: den.app.fetch, hostname: "127.0.0.1", port: 0 }, info => address.resolve(`http://127.0.0.1:${info.port}`))
  t.after(() => { http.close() })
  const origin = await address.promise
  const cli = async (as: typeof member, ...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [join(install, "bin/openwork.mjs"), ...args, "--json"], {
      cwd: install,
      env: { HOME: tmp, OPENWORK_API_URL: origin, OPENWORK_API_TOKEN: as.token, OPENWORK_ORG_ID: orgId },
    })
    return JSON.parse(stdout)
  }
  assert.equal((await cli(owner, "dev", tmp, "--once")).valid, true)
  assert.equal((await cli(owner, "publish", tmp, "--force")).revision, 1)
  assert.equal((await cli(owner, "modules", "source", "remote-summary")).remote.connectionId, connectionId)
  assert.equal((await cli(member, "modules", "list")).modules[0].hosting, "remote")
  const path = "/v1/org/modules/run"
  const run = { moduleId: "remote-summary", action: "summarize", text: "A short note.", revision: 1 }
  const result = await user("POST", path, run)
  assert.equal(result.status, 200, summary(result))
  assert.deepEqual(result.body, { text: "Short summary" })
  assert.equal(worker.steps(), 2)
  assert.equal(completions, 1)
  assert.equal(await recorded.promise, true)
  const { client } = await import("../../src/db.js")
  const [rows] = await client.execute(
    "SELECT org_membership_id, input_tokens, output_tokens, total_tokens, outcome FROM gateway_request_logs WHERE organization_id = ?",
    [orgId],
  )
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{
    org_membership_id: member.memberId, input_tokens: 31, output_tokens: 7, total_tokens: 38, outcome: "ok",
  }])
  assert.equal((await admin("POST", path, run)).status, 403, "publisher cannot borrow a member model")
  assert.equal(completions, 1)
  const studio = await readFile(join(root, "examples/modules/studio/openwork.json"), "utf8")
  const alias = text(strings(field(JSON.parse(studio), "models"))[0], "Studio alias")
  await writeFile(join(tmp, "openwork.json"), studio.replaceAll(alias, model))
  const sync = () => cli(owner, "dev", tmp, "--sync", "--once", "--org", orgId)
  assert.deepEqual(await sync(), { moduleId: "studio", organizationId: orgId, revision: 2, changed: true })
  assert.deepEqual(await sync(), { moduleId: "studio", organizationId: orgId, revision: 2, changed: false })
  assert.deepEqual(await cli(owner, "modules", "run", "studio", "polish-draft", run.text), { text: "No approved editing model is available to you." })
  assert.equal(completions, 1)
  assert.deepEqual(await cli(member, "modules", "run", "studio", "polish-draft", run.text), { text: "Short summary" })
  assert.equal(completions, 2)
  const inventory = await cli(member, "modules", "run", "studio", "check-access")
  assert.match(inventory.text, /^Current member: verified\nAgents listed: unavailable\nComputers listed: \d+$/)
  assert.equal(completions, 2, "inventory does not call a model")
  assert.equal((await cli(owner, "modules", "remove", "studio", "--force")).revision, 3)
  assert.equal((await cli(owner, "modules", "remove", "remote-summary", "--force")).revision, 4)
  assert.deepEqual(await cli(member, "modules", "list"), { revision: 4, modules: [] })

  const catalog = await cli(member, "models", "check")
  const usable = catalog.providers.flatMap((provider: { models: { alias: string }[] }) => provider.models)
  assert.ok(usable.some((item: { alias: string }) => item.alias === aliases["gpt-fixture-other"]))
  const editor = {
    id: "editor", name: "Editor", version: "1", reason: "Use one approved model for editing.",
    permissions: ["models.list", "models.request"], models: [alias, model],
    actions: [{ id: "catalog", kind: "run", title: "Check models" }, { id: "edit", kind: "run", title: "Edit", input: "text" }],
    server: {
      catalog: "return JSON.stringify(await tools.models.list({}))",
      edit: `const { models } = await tools.models.list({});
        const result = await tools.models.request({ model: models[0].id, operation: "responses", body: { input: input.text, max_output_tokens: 80 } });
        return result.output[0].content[0].text`,
    },
  }
  assert.equal((await admin("PUT", "/v1/org/modules", { expectedRevision: 4, moduleId: editor.id, manifest: editor })).status, 200)
  const listed = JSON.parse((await cli(member, "modules", "run", "editor", "catalog")).text)
  assert.equal(listed.models.length, 1)
  assert.equal(listed.models[0].id, model)
  assert.deepEqual(Object.keys(listed.models[0]).sort(), ["id", "name", "protocol"])
  assert.equal(responses, 0)
  assert.deepEqual(await cli(member, "modules", "run", "editor", "edit", run.text), { text: "Edited note" })
  assert.equal(responses, 1)
  assert.equal(completions, 2)
  assert.equal((await cli(owner, "modules", "remove", "editor", "--force")).revision, 6)
})
