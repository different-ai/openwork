import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { createBrowserSecrets } from "../../../packages/computer-use/browser-secrets.mjs";
import { createPrivateValueUse } from "../../../packages/computer-use/private-value-use.mjs";
import { createPrivateTextFilter } from "../../desktop/electron/private-text-filter.mjs";
import { createUiControlServer } from "../../desktop/electron/ui-control-server.mjs";
import { UNCHECKED } from "../src/opencode-plugins/private-values-filter.js";
import * as legacy from "../src/opencode-plugins/openwork-private-values.js";
import privateValuesV2, { type PrivateValuesContext } from "../src/opencode-plugins/openwork-private-values-v2.js";
import { usePrivateValues, usePrivateValuesArgs } from "../src/opencode-plugins/private-values-tool.js";
import { createV2PrivateValuesBridge } from "../src/opencode-v2-private-values-bridge.js";

const PASSWORD = "made-up-vault-password-91";

test("the older engine's plugin, through the app's own bridge: off, on, then held back once the app is gone", async () => {
  assert.deepEqual(Object.keys(legacy), ["OpenWorkPrivateValues"], "the engine loads every export of a plugin file as a plugin");
  const directory = await mkdtemp(join(tmpdir(), "openwork-private-bridge-"));
  const previous = process.env.OPENWORK_UI_CONTROL_DISCOVERY;
  const secrets = createBrowserSecrets();
  let enabled = false;
  const bridge = createUiControlServer({
    app: { getPath: () => directory }, appName: "Bridge test", appIdentifier: "test.openwork.bridge",
    getWindow: async () => { throw new Error("The app window takes no part in this."); },
    redactPrivate: createPrivateTextFilter({ secrets, enabled: async () => enabled }),
  });
  await bridge.start();
  let stopped = false;
  onTestFinished(async () => {
    if (!stopped) await bridge.stop();
    await rm(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.OPENWORK_UI_CONTROL_DISCOVERY;
    else process.env.OPENWORK_UI_CONTROL_DISCOVERY = previous;
  });

  const hooks = await legacy.OpenWorkPrivateValues();
  assert.deepEqual(Object.keys(hooks).sort(), ["experimental.chat.messages.transform", "experimental.chat.system.transform", "tool", "tool.execute.after", "tool.execute.before"]);
  const conversation = () => ({
    messages: [{
      info: { id: "msg_1", role: "assistant" },
      parts: [{ type: "tool", tool: "bash", callID: "call_1", state: { status: "completed", input: { command: `echo ${PASSWORD}` }, output: `${PASSWORD}\n` } }],
    }] as unknown[],
  });
  const send = async () => {
    const output = conversation();
    const system = { system: [`Never repeat ${PASSWORD}.`] };
    await hooks["experimental.chat.messages.transform"]({}, output);
    await hooks["experimental.chat.system.transform"]({}, system);
    return JSON.stringify([output, system]);
  };

  assert.ok((await send()).includes(PASSWORD), "nothing is held yet");
  secrets.remember(PASSWORD);
  assert.ok((await send()).includes(PASSWORD), "the feature is off");

  enabled = true;
  const sent = await send();
  assert.ok(!sent.includes(PASSWORD));
  assert.ok(sent.includes("echo [secret]") && sent.includes("Never repeat [secret]."));

  const result = { title: "bash", output: `${PASSWORD}\n`, metadata: { stdout: PASSWORD } };
  await hooks["tool.execute.after"]({ tool: "bash" }, result);
  assert.deepEqual(result, { title: "bash", output: "[secret]\n", metadata: { stdout: "[secret]" } });

  await bridge.stop();
  stopped = true;
  await assert.rejects(send(), { message: UNCHECKED });
  const late = { title: "bash", output: PASSWORD, metadata: {} };
  await hooks["tool.execute.after"]({ tool: "bash" }, late);
  assert.equal(late.output, PASSWORD, "a finished tool is not failed; the next call to the model is what is held back");
});

test("the newer engine's plugin reaches the app only through the relay its server hands it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openwork-private-relay-"));
  const previous = process.env.OPENWORK_UI_CONTROL_DISCOVERY;
  const secrets = createBrowserSecrets();
  const bridge = createUiControlServer({
    app: { getPath: () => directory }, appName: "Relay test", appIdentifier: "test.openwork.relay",
    getWindow: async () => { throw new Error("The app window takes no part in this."); },
    redactPrivate: createPrivateTextFilter({ secrets, enabled: async () => true }),
  });
  await bridge.start();
  const relay = await createV2PrivateValuesBridge();
  onTestFinished(async () => {
    await relay.close();
    await bridge.stop();
    await rm(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.OPENWORK_UI_CONTROL_DISCOVERY;
    else process.env.OPENWORK_UI_CONTROL_DISCOVERY = previous;
  });

  const post = (token: string, path: string, body: string) => fetch(new URL(path, relay.url), {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body,
  });
  assert.equal((await post("not-the-token", "/redact", "{}")).status, 401);
  assert.equal((await post(relay.token, "/elsewhere", "{}")).status, 404);
  assert.equal((await post(relay.token, "/redact", "not json")).status, 400);

  type Request = { system: unknown; messages: unknown };
  const plugin = async (options: PrivateValuesContext["options"]) => {
    const requests: ((event: Request) => Promise<void>)[] = [];
    await privateValuesV2.setup({
      options,
      session: { hook: async (_name, callback) => { requests.push(callback); return { dispose: async () => {} }; } },
      tool: { hook: async () => ({ dispose: async () => {} }) },
    });
    return async () => {
      const event = { system: [{ type: "text", text: `Never repeat ${PASSWORD}.` }], messages: [{ role: "tool", content: [{ type: "tool-result", result: { type: "text", value: `${PASSWORD}\n` } }] }] };
      for (const request of requests) await request(event);
      return JSON.stringify(event);
    };
  };

  const send = await plugin({ url: relay.url, token: relay.token });
  assert.ok((await send()).includes(PASSWORD), "nothing is held yet");
  secrets.remember(PASSWORD);
  const sent = await send();
  assert.ok(!sent.includes(PASSWORD));
  assert.ok(sent.includes("Never repeat [secret].") && sent.includes("[secret]\\n"));

  const refused = await plugin({ url: relay.url, token: "not-the-token" });
  assert.ok((await refused()).includes(PASSWORD), "a plugin that never reached the app has nothing to hold back");
  await relay.close();
  await assert.rejects(send(), { message: UNCHECKED });
});

test("the newer engine's bridge passes the terminal question to the app and nothing else", async () => {
  const asked: unknown[] = [];
  const relay = await createV2PrivateValuesBridge({ redact: async () => ({ held: false }), terminal: async (body) => { asked.push(body); return { ok: true, blocked: true, source: "Everyone" }; } });
  onTestFinished(() => relay.close());
  const post = (token: string, path: string) => fetch(new URL(path, relay.url), {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ check: true }),
  });
  assert.equal((await post("not-the-token", "/terminal")).status, 401);
  assert.equal((await post(relay.token, "/other")).status, 404);
  const answered = await post(relay.token, "/terminal");
  assert.equal(answered.status, 200);
  assert.deepEqual(await answered.json(), { ok: true, blocked: true, source: "Everyone" });
  assert.deepEqual(asked, [{ check: true }]);
});

test("the private-values run schema allows long arguments within a 16384-character command", () => {
  const program = "synthetic-program";
  const maxArgLength = 16384 - program.length - 1;
  const run = (length: number) => ({ command: [program, "x".repeat(length)] });
  assert.deepEqual(usePrivateValuesArgs.run.parse(run(513)), run(513));
  assert.deepEqual(usePrivateValuesArgs.run.parse(run(maxArgLength)), run(maxArgLength));
  assert.equal(usePrivateValuesArgs.run.safeParse(run(maxArgLength + 1)).success, false);
});

test("the private-values source command still limits arguments to 512 characters", () => {
  const source = (length: number) => [{ name: "EXAMPLE", command: ["synthetic-source", "x".repeat(length)] }];
  assert.deepEqual(usePrivateValuesArgs.values.parse(source(512)), source(512));
  assert.equal(usePrivateValuesArgs.values.safeParse(source(513)).success, false);
});

test("private input needs an actual consumer, not an environment dump or wrapper", async () => {
  for (const command of [["env"], ["/usr/bin/env", "node", "test.mjs"]]) {
    const result = await usePrivateValues({ values: [{ name: "EXAMPLE", command: ["vault-cli", "read", "example"] }], run: { command }, programFallback: "missing_input" }, { sessionId: "chat" }, async () => assert.fail("No approval or source lookup expected"));
    assert.equal(JSON.parse(result).code, "private_input_target_required");
  }
});

test("program lookups check before asking and only a specific fallback reaches normal approval", async () => {
  const input = { values: [{ name: "DEPLOY_TOKEN", command: ["/bin/sh", "-c", "vault-cli read deploy"] }], run: { command: ["node", "proof.mjs"] } };
  const requests: unknown[] = [];
  const call = (args: unknown) => usePrivateValues(args, { sessionId: "chat" }, async (path, body) => {
    assert.equal(path, "use");
    requests.push(JSON.parse(JSON.stringify(body)));
    return { ok: false, code: "credential_declined" };
  });
  await call({ ...input, checkExistingAuth: false });
  assert.deepEqual(requests[0], { sessionId: "chat", args: { ...input, checkExistingAuth: true } });
  await assert.rejects(call({ ...input, programFallback: "just_ask" }));
  assert.equal(requests.length, 1);
  const result = await call({ ...input, programFallback: "no_configured_route" });
  assert.equal(JSON.parse(result).code, "credential_declined");
  assert.deepEqual(requests[1], { sessionId: "chat", args: input });
  const paste = { ...input, values: [{ name: "DEPLOY_TOKEN", ask: "Deploy token" }] };
  const request = { values: input.values, request: { method: "GET", url: "https://example.test", headers: { Authorization: "{{DEPLOY_TOKEN}}" } } };
  await call(paste);
  await call(request);
  await call({ ...request, programFallback: "no_configured_route" });
  assert.deepEqual(requests.slice(2), [paste, { ...request, checkExistingAuth: true }, request].map(args => ({ sessionId: "chat", args })));
});

test("both engines restore private value use after sign-in without re-registering the tool", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openwork-private-use-"));
  const previous = process.env.OPENWORK_UI_CONTROL_DISCOVERY;
  const secrets = createBrowserSecrets();
  const read = ["vault-cli", "read", "deploy/token"];
  const approved: unknown[] = [];
  let enabled = true;
  let sourceRuns = 0;
  const use = createPrivateValueUse({
    secrets,
    enabled: () => enabled,
    approveValues: async (_sessionId, request) => { approved.push(request); return { approved: true, values: request.fills.map(() => null), keep: request.fills.map(() => false) }; },
    runValueCommand: async (command) => {
      sourceRuns++;
      return command.join(" ") === read.join(" ") ? { ok: true, value: PASSWORD } : { ok: false, code: "command_not_found" };
    },
  });
  const desktop = createUiControlServer({
    app: { getPath: () => directory }, appName: "Use test", appIdentifier: "test.openwork.use",
    getWindow: async () => { throw new Error("The app window takes no part in this."); },
    privateValuesOn: async () => enabled,
    privateValueSources: async () => [{ label: "Deploy token", command: read }],
    terminalBlock: async () => ({ blocked: enabled, source: "Everyone", programs: ["vault-cli"] }),
    privateValueUse: (request: unknown, options: { signal?: AbortSignal }) => use.request(request, options),
  });
  await desktop.start();
  const relay = await createV2PrivateValuesBridge();
  onTestFinished(async () => {
    await relay.close();
    await desktop.stop();
    await rm(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.OPENWORK_UI_CONTROL_DISCOVERY;
    else process.env.OPENWORK_UI_CONTROL_DISCOVERY = previous;
  });

  type Added = { name: string; description: string; execute(input: unknown, call: { signal: AbortSignal; sessionID: string }): Promise<{ content: { type: "text"; text: string }[] }> };
  type Before = { tool: string; input: unknown; status: "error" };
  const newer = async (canRegister = true) => {
    const added: Added[] = [];
    const hooks = new Map<string, (event: Before) => Promise<void>>();
    const registration = { dispose: async () => {} };
    const context: PrivateValuesContext = {
      options: { url: relay.url, token: relay.token },
      location: { directory },
      session: { hook: async () => registration },
      tool: {
        hook: async (name: string, callback: (event: Before) => Promise<void>) => {
          hooks.set(name, callback);
          return registration;
        },
        transform: canRegister ? async (callback) => {
          callback({ add: tool => { added.push(tool); } });
          return registration;
        } : undefined,
      },
    };
    await privateValuesV2.setup(context);
    const before = hooks.get("execute.before");
    assert.ok(before);
    return { added, before: (command: string) => before({ tool: "shell", input: { command }, status: "error" }) };
  };

  const input = { values: [{ name: "DEPLOY_TOKEN", command: read }], run: { command: [process.execPath, "-e", "process.stdout.write('token ' + process.env.DEPLOY_TOKEN)"] } };
  const command = read.join(" ");
  const beforeLogout = await newer();
  assert.equal(beforeLogout.added[0]?.name, "use_private_values");
  const description = beforeLogout.added[0].description;
  assert.equal(description, (await legacy.OpenWorkPrivateValues()).tool.use_private_values.description);
  assert.match(description, /already signed-in CLI/);
  assert.match(description, /inherited environment/);
  assert.match(description, /only when OpenWork must supply/i);
  assert.match(description, /Optional sources for this tool only: .*vault-cli/);
  await beforeLogout.before("deploy status");
  await assert.rejects(beforeLogout.before(command), /use_private_values/);
  assert.equal(approved.length, 0);

  enabled = false;
  const older = await legacy.OpenWorkPrivateValues();
  const v2 = await newer();
  const [tool] = v2.added;
  assert.ok(tool);
  assert.equal(tool.name, "use_private_values");
  const useLegacy = () => older.tool.use_private_values.execute(input, { sessionID: "ses_older", directory });
  const useV2 = async () => (await tool.execute(input, { sessionID: "ses_newer", signal: new AbortController().signal })).content[0]?.text ?? "{}";
  const bash = () => older["tool.execute.before"]({ tool: "bash" }, { args: { command } });
  await bash();
  await v2.before(command);
  assert.equal(JSON.parse(await useLegacy()).code, "values_unavailable");
  assert.equal(JSON.parse(await useV2()).code, "values_unavailable");
  assert.equal(approved.length, 0);
  assert.equal(sourceRuns, 0);

  enabled = true;
  await assert.rejects(bash(), /use_private_values/);
  await assert.rejects(v2.before(command), /use_private_values/);
  const unregistered = await newer(false);
  assert.deepEqual(unregistered.added, []);
  await assert.rejects(unregistered.before(command), (error: Error) => error.message.includes("Nothing was run") && !error.message.includes("use_private_values"));
  for (const run of [useLegacy, useV2]) {
    const result = await run();
    const answer = JSON.parse(result);
    assert.deepEqual([answer.ok, answer.output], [true, "token [secret]"]);
    assert.ok(!result.includes(PASSWORD));
  }
  assert.equal(approved.length, 2, "each use asked the person");
  assert.equal(sourceRuns, 2);

  enabled = false;
  await bash();
  await v2.before(command);
  assert.equal(JSON.parse(await useLegacy()).code, "values_unavailable");
  assert.equal(JSON.parse(await useV2()).code, "values_unavailable");
  assert.equal(approved.length, 2);
  assert.equal(sourceRuns, 2);

  await desktop.stop();
  const gone = JSON.parse(await older.tool.use_private_values.execute(input, { sessionID: "ses_older", directory }));
  assert.equal(gone.ok, false);
  assert.ok(["values_unavailable", "values_interrupted"].includes(gone.code), gone.code);
});
