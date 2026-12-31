import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import constants from "../../../constants.json" with { type: "json" };
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";

const binary = process.env.OPENWORK_TEST_OPENCODE2;
test("bundled OpenCode accepts Persistent on native OpenAI Astra without an extension", {
  skip: binary ? false : "Set OPENWORK_TEST_OPENCODE2 to the pinned CLI", timeout: 30_000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "native-codex-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "workspace");
  await mkdir(directory);
  const auth = join(root, "data", "opencode");
  await mkdir(auth, { recursive: true });
  await writeFile(join(auth, "auth.json"), JSON.stringify({
    openai: { type: "oauth", refresh: "fixture", access: "fixture", expires: Date.now() + 3_600_000, accountId: "fixture" },
  }));
  // Codex rewrites the catalog URL in model.request. Observe the resolved route,
  // then send only to a closed loopback port, even if the proxy is unavailable.
  const probe = join(root, "probe");
  const observed = join(root, "observed.json");
  await mkdir(probe);
  await writeFile(join(probe, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(probe, "server.js"), `
    import { writeFile } from "node:fs/promises";
    export default {
      id: "fixture.codex-route",
      async setup(ctx) {
        await ctx.session.hook("model.request", async event => {
          const baseURL = event.baseURL;
          event.baseURL = "http://127.0.0.1:1/v1";
          if (event.kind !== "primary") return;
          const entries = await ctx.session.instructions.entry.list({ sessionID: event.sessionID });
          await writeFile(ctx.options.observed, JSON.stringify({
            baseURL, variant: event.model.variant, active: entries.some(entry => entry.key === "openai.persistent-mode"),
          }));
        });
      },
    };
  `);
  const engine = await createManagedOpencodeV2Server({
    bin: binary, rootDir: join(root, "engine"), historyDatabase: join(root, "fixture.db"),
    agentPermissions: async () => ({ rules: [], organizationMcp: {}, managedConfig: {
      hash: "fixture", config: { plugins: [{ package: pathToFileURL(probe).href, options: { observed } }] },
    } }),
    env: {
      HOME: root, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
      XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
      OPENCODE_DISABLE_MODELS_FETCH: "true", HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost",
    },
    isolateProjectConfig: async () => true,
  });
  t.after(() => engine.close());
  assert.equal((await engine.health()).version, constants.opencodeV2Version);
  const model = { providerID: "openai", id: "gpt-6.3-astra", variant: "persistent" };
  type Entry = { enabled: boolean; providerID: string; id: string; variants: { id: string; settings?: { reasoningEffort?: string } }[] };
  let astra: Entry | undefined;
  for (let attempt = 0; attempt < 100 && !astra; attempt++) {
    const { json } = await engine.fetchJson("/api/model", { directory });
    astra = (json as { data: Entry[] }).data.find(item => item.providerID === model.providerID && item.id === model.id);
    if (!astra) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(astra);
  assert.equal(astra.enabled, true);
  assert.equal(astra.variants.find(item => item.id === model.variant)?.settings?.reasoningEffort, "disabled");
  const created = await engine.fetchJson("/api/session", { method: "POST", body: { title: "Fixture", location: { directory }, model } });
  assert.equal(created.status, 200);
  const session = (created.json as { data: { id: string; model: unknown } }).data;
  assert.deepEqual(session.model, model);
  const select = async (variant: string) => {
    const result = await engine.fetchJson(`/api/session/${session.id}/model`, {
      method: "POST", body: { model: { ...model, variant } },
    });
    assert.ok(result.status === 200 || result.status === 204);
    const updated = await engine.fetchJson(`/api/session/${session.id}`, { directory });
    assert.equal((updated.json as { data: { model: { variant: string } } }).data.model.variant, variant);
  };
  await select("high");
  await select("persistent");
  const prompt = await engine.fetchJson(`/api/session/${session.id}/prompt`, {
    method: "POST", body: { text: "Review the fixture." },
  });
  assert.ok(prompt.status >= 200 && prompt.status < 300);
  for (let n = 0; n < 100; n++) {
    const body = await readFile(observed, "utf8").catch(() => "");
    if (body) {
      assert.deepEqual(JSON.parse(body), {
        baseURL: "https://chatgpt.com/backend-api/codex", variant: "persistent", active: true,
      });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail("Codex did not construct a model request");
});
