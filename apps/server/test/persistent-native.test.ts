import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import constants from "../../../constants.json" with { type: "json" };
import { events } from "./fixtures/persistent-responses.js";

type Item = Record<string, unknown>;
const astra = "gpt-6.3-astra";
const variant = "ow_persist_" + "a".repeat(24);
const pin = "persistent:1:" + "b".repeat(64);
const binary = process.env.OPENWORK_TEST_OPENCODE2;

async function waitFor<T>(fn: () => Promise<T> | T, label: string) {
  for (let n = 0; n < 200; n++) {
    const result = await fn();
    if (result) return result;
    await delay(50);
  }
  throw new Error("Did not observe " + label);
}

for (const gateway of [false, true]) {
  const providerID = gateway ? "openwork-responses" : "openai";
  const id = gateway ? "gwm_fixture" : astra;
  test("pinned OpenCode runs Persistent with a native read, queue, Stop and restore via " + providerID,
    { skip: binary ? false : "Set OPENWORK_TEST_OPENCODE2 to the pinned CLI", timeout: 60_000 }, async t => {
    assert.ok(binary);
    const root = await realpath(await mkdtemp(join(tmpdir(), "ow-native-turn-")));
    const home = join(root, "home");
    const project = join(root, "project");
    const plugin = join(root, "plugin");
    const config = join(root, "config");
    for (const directory of [home, project, plugin, config]) await mkdir(directory);
    const path = join(project, "brief.txt");
    await writeFile(path, "Local observation");
    const first = [
      { type: "reasoning_deadline", id: "rd_1", reason: "activated", deadline: new Date(Date.now() + 86_400_000).toISOString() },
      { type: "clock_call", id: "clk_1", call_id: "clock_1" },
      { type: "clock_call_output", id: "out_1", call_id: "clock_1", output: new Date().toISOString() },
      { type: "current_time_reminder", id: "rem_1", current_time: new Date().toISOString() },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "synthetic-encrypted-content" },
      { type: "function_call", id: "fc_1", call_id: "call_read", name: "read", arguments: JSON.stringify({ path }), status: "completed" },
    ];
    const calls: Array<{ url?: string; headers: IncomingHttpHeaders; body: Item & { input: Item[]; tools: Item[] } }> = [];
    let disconnected = false;
    let hold = false;
    let restSeconds = 0;
    let release = () => {};
    const pending = new Promise<void>(resolve => { release = resolve });
    let granted = true;
    const checks: Item[] = [];
    const model = createServer(async (req, res) => {
      if (req.method !== "POST") return res.end("{}");
      let text = "";
      for await (const chunk of req) text += String(chunk);
      if (req.url === "/v1/authorize") {
        checks.push(JSON.parse(text));
        res.writeHead(granted ? 204 : 403);
        return res.end();
      }
      calls.push({ url: req.url, headers: req.headers, body: JSON.parse(text) });
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (calls.length === 1) {
        res.write(": wait for queued prompt\n\n");
        await pending;
      }
      if (hold) {
        res.once("close", () => { disconnected = true });
        res.write(": waiting\n\n");
        return;
      }
      if (restSeconds) {
        const args = JSON.stringify({ seconds: restSeconds });
        restSeconds = 0;
        return res.end(events(calls.length, [first[0], {
          type: "function_call", id: "fc_rest", call_id: "call_rest", name: "openwork_rest", arguments: args, status: "completed",
        }]));
      }
      res.end(events(calls.length, calls.length === 1 ? first : [
        { type: "message", id: "msg_answer_" + calls.length, role: "assistant", status: "completed", phase: "final_answer",
          content: [{ type: "output_text", annotations: [], text: "All done." }] },
      ]));
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const address = model.address();
    assert.ok(address && typeof address !== "string");
    const baseURL = "http://127.0.0.1:" + address.port + "/v1";
    const route = { providerID, modelID: id, variant, endpoint: baseURL + "/responses", pin, gateway };
    const source = new URL("./fixtures/persistent-native-plugin.mjs", import.meta.url);
    await writeFile(join(plugin, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(join(plugin, "server.js"), "export { default } from " + JSON.stringify(source.href));
    await writeFile(join(config, "opencode.json"), JSON.stringify({
      providers: { [providerID]: {
        name: "Fixture", package: "@opencode/ai/providers/openai", settings: { apiKey: randomUUID(), baseURL, transport: "http" },
        models: { [id]: { modelID: id, name: "Astra", variants: gateway ? [{ id: variant, settings: {} }] : [{ id: "high", settings: { reasoningEffort: "high" } }], limit: { context: 131072, output: 8192 },
          capabilities: { tools: true, input: ["text"], output: ["text", "reasoning"] } } },
      } },
      plugins: [{ package: pathToFileURL(plugin).href, options: { route, authorizationURL: baseURL + "/authorize" } }],
      permissions: ["read", "openwork_rest"].map(action => ({ action, resource: "*", effect: "allow" })),
    }));
    const password = randomUUID();
    const child = spawn(resolve(binary), ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: project, stdio: ["ignore", "pipe", "pipe"], env: {
        HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_CONFIG_DIR: config,
        OPENCODE_PASSWORD: password, OPENCODE_DB: join(home, "db.sqlite"), OPENCODE_DISABLE_AUTOUPDATE: "true",
        OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_MODELS_URL: baseURL + "/models", OPENCODE_DISABLE_SHARE: "true",
        OPENCODE_DISABLE_DEFAULT_PLUGINS: "1", OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
        NO_PROXY: "127.0.0.1,localhost",
        HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
      },
    });
    const ended = once(child, "exit").catch(() => true);
    t.after(async () => {
      child.kill("SIGTERM");
      if (!await Promise.race([ended, delay(2000, null, { ref: false })])) { child.kill("SIGKILL"); await ended; }
      model.closeAllConnections();
      model.close();
      await rm(root, { recursive: true, force: true });
    });
    let stdout = "";
    child.stderr.resume();
    child.stdout.on("data", chunk => { stdout += chunk });
    const origin = await waitFor(() => stdout.match(/server listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1], "engine address");
    async function api(url: string, data?: Item) {
      const response = await fetch(origin + "/api/" + url, {
        method: data ? "POST" : "GET", signal: AbortSignal.timeout(10_000),
        headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64"), "content-type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      });
      if (url.endsWith("/model")) {
        assert.equal(response.status, 204);
        return {};
      }
      assert.equal(response.status, 200, url);
      return response.json();
    }
    assert.equal((await api("info")).version, constants.opencodeV2Version);
    await waitFor(async () => {
      const catalog = await api("model?location%5Bdirectory%5D=" + encodeURIComponent(project));
      return catalog.data.some((model: Item) => model.providerID === providerID && model.id === id &&
        Array.isArray(model.variants) && model.variants.filter(item => item.id === variant).length === 1 &&
        (gateway || model.variants.some(item => item.id === "high")));
    }, "transformed model variant");
    const create = async (parentID?: string) => (await api("session", {
      location: { directory: project }, title: "Fixture", model: { providerID, id, variant }, parentID,
    })).data.id;
    const session = await create();
    const send = async (sessionID: string) => (await api("session/" + sessionID + "/prompt", { text: "Read the brief" })).data.id;
    const idle = (sessionID: string, expected: string, count = 1) => waitFor(async () => {
      const { data } = await api("session/" + sessionID + "/message");
      const finished = data.filter((row: Item) => row.type === "idle");
      return finished.length >= count && finished[0].outcome === expected && data;
    }, "native " + expected);
    await send(session);
    await waitFor(() => calls.length === 1, "first request");
    const queued = await api("session/" + session + "/prompt", { text: "New instructions", delivery: "steer" });
    assert.equal(queued.data.delivery, "queue");
    release();
    const results = await idle(session, "succeeded");
    assert.match(JSON.stringify(results), /All done/);
    assert.equal(calls.length, 3);
    assert.deepEqual(checks, Array(3).fill({ sessionID: session, pin }));
    for (const { body, headers, url } of calls) {
      assert.equal(url, "/v1/responses");
      assert.equal(headers["x-opencode-session-id"], session);
      assert.equal(headers["x-openwork-persistent"], gateway ? pin : undefined);
      assert.doesNotMatch(JSON.stringify(body), /openworkPersistent|ow_persist_/);
      assert.equal(body.model, id);
      assert.equal(body.store, false);
      assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
      assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: "24h" } } });
      assert.deepEqual(body.tools.filter(tool => tool.type === "clock"), [{ type: "clock" }]);
      assert.ok(body.tools.some(tool => tool.name === "read"));
      assert.ok(body.tools.some(tool => tool.name === "openwork_rest"));
    }
    const follow = calls[1].body.input;
    assert.deepEqual(follow.slice(0, -1), [...calls[0].body.input, ...first]);
    assert.equal(follow.at(-1)?.call_id, "call_read");
    assert.equal(follow.at(-1)?.type, "function_call_output");
    assert.match(String(follow.at(-1)?.output), /Local observation/);
    assert.doesNotMatch(JSON.stringify(follow), /New instructions/);
    assert.match(JSON.stringify(calls[2].body.input), /New instructions/);
    assert.doesNotMatch(JSON.stringify(calls[2].body.input), /reasoning_deadline/);
    await api("session/" + session + "/model", { model: { providerID, id } });
    await send(session);
    await idle(session, "succeeded", 2);
    assert.equal(calls.length, 4);
    assert.equal(calls[3].headers["x-openwork-persistent"], undefined);
    assert.equal(checks.length, 3);
    assert.doesNotMatch(JSON.stringify(calls[3].body.reasoning ?? {}), /persistent/);
    assert.equal(calls[3].body.tools.some(tool => tool.type === "clock"), false);
    assert.equal(calls[3].body.tools.some(tool => tool.name === "openwork_rest"), false);
    hold = true;
    const stopping = await create();
    await send(stopping);
    await waitFor(() => calls.length === 5, "streaming request");
    assert.equal((await api("session/" + stopping + "/interrupt", {})).interrupted, true);
    await idle(stopping, "interrupted");
    await waitFor(() => disconnected, "cancelled HTTP stream");
    const childSession = await create(await create());
    await send(childSession);
    await idle(childSession, "failed");
    assert.equal(calls.length, 5);
    granted = false;
    const forbidden = await create();
    await send(forbidden);
    await idle(forbidden, "failed");
    assert.equal(calls.length, 5);
    assert.deepEqual(checks.at(-1), { sessionID: forbidden, pin });
    if (gateway) {
      granted = true;
      disconnected = false;
      const revoked = await create();
      await send(revoked);
      await waitFor(() => calls.length === 6, "authorized stream");
      granted = false;
      await waitFor(() => disconnected, "revoked HTTP stream");
      await idle(revoked, "interrupted");
      assert.equal(checks.filter(entry => entry.sessionID === revoked).length, 2);
      return;
    }
    hold = false;
    granted = true;
    async function resting(seconds: number) {
      const sessionID = await create();
      restSeconds = seconds;
      await send(sessionID);
      await waitFor(async () => {
        const result = await api("session/" + sessionID + "/message");
        return result.data.some((entry: Item) => Array.isArray(entry.content) &&
          entry.content.some(part => part.name === "openwork_rest" && part.state?.status === "running"));
      }, "running host rest tool");
      return sessionID;
    }
    const sleeping = await resting(30);
    const count = calls.length;
    await delay(200);
    assert.equal(calls.length, count);
    const accepted = await api("session/" + sleeping + "/prompt", { text: "Follow up", delivery: "steer" });
    assert.equal(accepted.data.delivery, "queue");
    await idle(sleeping, "succeeded");
    assert.equal(calls.length, count + 2);
    assert.match(String(calls[count].body.input.at(-1)?.output), /queued for the next turn/);
    assert.doesNotMatch(JSON.stringify(calls[count].body.input), /Follow up/);
    assert.match(JSON.stringify(calls[count + 1].body.input), /Follow up/);
    const stop = await resting(1);
    assert.equal((await api("session/" + stop + "/interrupt", {})).interrupted, true);
    await idle(stop, "interrupted");
    await delay(1100);
    assert.equal(calls.length, count + 3);
  });
}
