import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createComputerTerminalHost, loadComputerTerminalHost, registerComputerTerminalIpc } from "./computer-terminal-host.mjs";

const portal = "https://portal.example.test";
const baseUrl = `${portal}/api/den`;
const hostRoute = `${baseUrl}/v1/computer-terminals/host`;
const sourcesRoute = `${baseUrl}/v1/computer-sources/computers`;
const computerId = "rdv_00000000000000000000000001";
const sourceId = "rdv_00000000000000000000000002";
const otherSourceId = "rdv_00000000000000000000000003";

function desktop(id, fields = {}) {
  return {
    id, kind: "member_machine", provider: "openwork_desktop", label: "Source laptop", ownerMemberId: "member",
    availability: "online", state: "online", lastSeenAt: null, access: null,
    reach: { outcome: "refuse", code: "nothing_shared", layer: "computer", changeableBy: "computer_owner", message: "No folders shared." },
    ...fields,
  };
}

function inventory(computers = [desktop(sourceId)]) {
  return Response.json({ self: desktop(computerId, { label: "Host" }), computers });
}

function runner({ audience = baseUrl, organization = "org", member = "member", signature = "fixture", expires = Date.now() + 60_000 } = {}) {
  const runnerId = "fixture-runner";
  const claims = { v: 2, a: audience, o: organization, m: member, r: runnerId, e: expires };
  const token = `${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
  return { baseUrl: audience, token, runnerId };
}

function relay({ url, body }) {
  if (url === sourcesRoute) return inventory();
  return Response.json({
    computerId,
    attached: !body.stop,
    commands: body.ack === 0 && !body.stop ? [{ type: "open", seq: 1 }] : [],
    ...(body.chat && { chatJob: null }),
  });
}

function setup({ reply = relay, bootstrap = { baseUrl: portal }, resourcesPath } = {}) {
  const requests = [], spawned = [], killed = [];
  let loads = 0;
  const host = createComputerTerminalHost({
    readBootstrap: () => bootstrap,
    loadHost: () => { loads++; return loadComputerTerminalHost(resourcesPath); },
    fetcher: async (url, init) => {
      const request = { url, init, body: init.body ? JSON.parse(init.body) : null };
      requests.push(request);
      return reply(request);
    },
    spawn: (file, args, options) => {
      const child = {
        onData: () => ({ dispose() {} }),
        onExit: () => ({ dispose() {} }),
        write() {},
        resize() {},
        kill() { killed.push(child); },
      };
      spawned.push({ file, args, options, child });
      return child;
    },
    cwd: () => tmpdir(),
  });
  return { host, requests, spawned, killed, loads: () => loads };
}

function desktopIpc(host, showMessageBox) {
  const handlers = new Map();
  const document = new URL("file:///app-dist/index.html");
  const senderFrame = { url: `${document.href}#/settings/devices` };
  const sender = { mainFrame: senderFrame };
  const event = { sender, senderFrame };
  const window = { webContents: sender, isDestroyed: () => false, isFocused: () => true };
  registerComputerTerminalIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: (name, handler) => handlers.set(name, handler) },
    dialog: { showMessageBox },
    host,
    getWindow: () => window,
    document,
    assertActivation() {},
    isQuitting: () => false,
  });
  return {
    event, window,
    call: (name, caller = event, ...args) => handlers.get(`openwork:computer-terminal:${name}`)(caller, ...args),
  };
}

test("only the trusted app document can share, and only after native confirmation", async (t) => {
  const { host, requests, spawned, killed, loads } = setup();
  t.after(() => host.stop());
  const credential = runner();
  host.configure(credential);
  let answer = 0;
  const prompts = [];
  const ipc = desktopIpc(host, (window, options) => {
    prompts.push({ window, options });
    return Promise.resolve({ response: answer });
  });
  assert.throws(() => ipc.call("start", { ...ipc.event, sender: {} }), /main OpenWork window/);
  assert.throws(() => ipc.call("start", { ...ipc.event, senderFrame: { ...ipc.event.senderFrame } }), /main OpenWork window/);
  const appPage = ipc.event.senderFrame.url;
  ipc.event.senderFrame.url = "file:///another-page.html";
  assert.throws(() => ipc.call("status"), /main OpenWork window/);
  ipc.event.senderFrame.url = appPage;

  await assert.rejects(ipc.call("start"), /cancelled/);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].window, ipc.window);
  assert.equal(prompts[0].options.defaultId, 0);
  assert.equal(prompts[0].options.cancelId, 0);
  assert.match(prompts[0].options.detail, /outside the sandbox/);
  assert.equal(loads(), 0);
  assert.equal(requests.length, 0);

  answer = 1;
  await assert.rejects(ipc.call("start", ipc.event, { baseUrl: "https://wrong.example.test", token: "wrong" }), /Choose one of your other/);
  const ready = await ipc.call("start");
  assert.match(ready.code, /^[0-9a-f]{32}$/);
  assert.deepEqual(Object.keys(ready).sort(), ["code", "computerId"]);
  assert.deepEqual(ipc.call("status"), ready);
  assert.deepEqual(await ipc.call("start"), ready);
  assert.equal(prompts.length, 2);
  assert.equal(loads(), 1);
  assert.equal(spawned.length, 1);
  assert.equal(requests[0].url, hostRoute);
  assert.equal(requests[0].init.headers.Authorization, `Bearer ${credential.token}`);
  assert.equal(requests[0].init.credentials, "omit");
  assert.equal(requests[0].init.redirect, "manual");
  assert.deepEqual(requests[0].body, { code: ready.code, ack: 0 });

  await assert.rejects(ipc.call("start", ipc.event, sourceId), /Stop sharing before changing chat access/);
  const stopped = ipc.call("stop");
  assert.equal(ipc.call("status"), null);
  await stopped;
  assert.deepEqual(killed, [spawned[0].child]);
  assert.deepEqual(requests.at(-1).body, { code: ready.code, ack: 1, stop: true });
});

test("chat access requires a second native consent naming the verified source", async (t) => {
  const { host, requests, spawned, killed, loads } = setup({
    reply: (request) => request.url === sourcesRoute ? inventory([desktop(sourceId), desktop(otherSourceId)]) : relay(request),
  });
  t.after(() => host.stop());
  const credential = runner();
  host.configure(credential);
  let allowChat = false;
  const prompts = [];
  const ipc = desktopIpc(host, (window, options) => {
    assert.equal(window, ipc.window);
    assert.ok(requests.every(({ url }) => url === sourcesRoute), "no host write before either approval");
    assert.equal(host.status(), null);
    prompts.push(options);
    return Promise.resolve({ response: options.buttons[1] === "Share Terminal" || allowChat ? 1 : 0 });
  });
  await assert.rejects(ipc.call("start", ipc.event, sourceId), /Terminal sharing was cancelled/);
  assert.equal(loads(), 0);
  assert.equal(spawned.length, 0);
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[1].buttons, ["Cancel", "Allow Chat Commands"]);
  assert.equal(prompts[1].defaultId, 0);
  assert.equal(prompts[1].cancelId, 0);
  assert.ok(prompts[1].message.includes(`Source laptop (${sourceId})`));
  assert.match(prompts[1].detail, /outside the sandbox/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.headers.Authorization, `Bearer ${credential.token}`);
  assert.equal(requests[0].init.credentials, "omit");
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[0].body, null);

  allowChat = true;
  const ready = await ipc.call("start", ipc.event, sourceId);
  assert.deepEqual(ready, { code: requests[2].body.code, computerId, chatSourceId: sourceId });
  assert.deepEqual(ipc.call("status"), ready);
  assert.equal(requests[2].url, hostRoute);
  assert.deepEqual(requests[2].body.chat, { sourceId, grantId: requests[2].body.chat.grantId });
  assert.match(requests[2].body.chat.grantId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await ipc.call("start", ipc.event, sourceId), ready);
  await assert.rejects(ipc.call("start", ipc.event, otherSourceId), /Stop sharing before changing chat access/);
  await assert.rejects(ipc.call("start"), /Stop sharing before changing chat access/);
  assert.equal(prompts.length, 4);
  assert.equal(loads(), 1);

  const stopped = ipc.call("stop");
  assert.equal(ipc.call("status"), null);
  await stopped;
  assert.deepEqual(killed, [spawned[0].child]);
  assert.deepEqual(requests.at(-1).body, { code: ready.code, ack: 1, stop: true });
});

test("unverified sources fail before a prompt or terminal write", async (t) => {
  const cases = [
    ["reserved cloud source", "rdv_00000000000000000000000000", inventory(), 0],
    ["malformed source", `${sourceId}\n`, inventory(), 0],
    ["self", computerId, inventory([desktop(computerId)]), 1],
    ["unknown", sourceId, inventory([desktop(otherSourceId)]), 1],
    ["another owner", sourceId, inventory([desktop(sourceId, { ownerMemberId: "another-member" })]), 1],
    ["registered VM", sourceId, inventory([desktop(sourceId, { kind: "registered_vm", provider: "daytona" })]), 1],
    ["unsafe display name", sourceId, inventory([desktop(sourceId, { label: "Source laptop\nOther text" })]), 1],
    ["missing host identity", sourceId, Response.json({ self: null, computers: [desktop(sourceId)] }), 1],
    ["redirect", sourceId, Response.redirect("https://other.example.test"), 1],
  ];
  for (const [label, id, response, reads] of cases) {
    await t.test(label, async () => {
      const { host, requests, loads } = setup({ reply: () => response });
      host.configure(runner());
      await assert.rejects(host.start(() => assert.fail("unverified source reached confirmation"), id),
        /Choose one of your other|couldn’t verify the selected computer/);
      assert.equal(requests.length, reads);
      assert.ok(requests.every(({ url, body }) => url === sourcesRoute && body === null));
      assert.equal(host.status(), null);
      assert.equal(loads(), 0);
    });
  }
});

test("a source refused by the relay after consent does not fall back to PTY-only sharing", async (t) => {
  const { host, requests, spawned } = setup({
    reply: (request) => request.url === sourcesRoute ? inventory() : new Response(null, { status: 403 }),
  });
  t.after(() => host.stop());
  host.configure(runner());
  const ipc = desktopIpc(host, () => Promise.resolve({ response: 1 }));
  await assert.rejects(ipc.call("start", ipc.event, sourceId), /does not allow terminal sharing/);
  assert.deepEqual(requests.map(({ url }) => url), [sourcesRoute, hostRoute]);
  assert.equal(requests[1].body.chat.sourceId, sourceId);
  assert.equal(host.status(), null);
  assert.equal(spawned.length, 0);
});

test("sign-out closes a pending native prompt and discards its late approval", async (t) => {
  const { host, requests, loads } = setup();
  t.after(() => host.stop());
  host.configure(runner());
  const prompt = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const ipc = desktopIpc(host, (_window, options) => {
    prompt.resolve(options);
    return answer.promise;
  });
  const starting = ipc.call("start");
  const options = await prompt.promise;
  ipc.call("session-changed");
  assert.equal(options.signal.aborted, true);
  answer.resolve({ response: 1 });
  await assert.rejects(starting, /cancelled/);
  await host.stop();
  assert.equal(ipc.call("status"), null);
  assert.equal(loads(), 0);
  assert.equal(requests.length, 0);
  await assert.rejects(ipc.call("start"), /Connect this computer/);
});

test("sign-out while the chat consent is open prevents a late grant", async (t) => {
  const { host, requests, loads } = setup();
  t.after(() => host.stop());
  host.configure(runner());
  const prompt = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const ipc = desktopIpc(host, (_window, options) => {
    if (options.buttons[1] === "Share Terminal") return Promise.resolve({ response: 1 });
    prompt.resolve(options);
    return answer.promise;
  });
  const starting = ipc.call("start", ipc.event, sourceId);
  const options = await prompt.promise;
  ipc.call("session-changed");
  assert.equal(options.signal.aborted, true);
  answer.resolve({ response: 1 });
  await assert.rejects(starting, /cancelled/);
  await host.stop();
  assert.equal(ipc.call("status"), null);
  assert.equal(loads(), 0);
  assert.deepEqual(requests.map(({ url }) => url), [sourcesRoute]);
});

test("same-account runner rotation keeps the host; an account switch revokes with the old credential", async (t) => {
  const refreshed = Promise.withResolvers();
  const renewal = runner({ signature: "renewal" });
  const nextAccount = runner({ member: "other-member" });
  const nextRenewal = runner({ member: "other-member", signature: "renewal" });
  const { host, requests, spawned, killed } = setup({
    reply(request) {
      if (request.url === hostRoute && !request.body.stop && request.init.headers.Authorization === `Bearer ${renewal.token}`) refreshed.resolve();
      return relay(request);
    },
  });
  t.after(() => host.stop());
  host.configure(runner());
  const ready = await host.start(async () => true, sourceId);
  host.configure(renewal);
  await refreshed.promise;
  assert.deepEqual(host.status(), ready);

  host.configure(nextAccount);
  host.configure(nextRenewal);
  assert.equal(host.status(), null);
  await host.stop();
  assert.deepEqual(killed, [spawned[0].child]);
  assert.equal(requests.at(-1).init.headers.Authorization, `Bearer ${renewal.token}`);
  assert.deepEqual(requests.at(-1).body, { code: ready.code, ack: 1, stop: true });
  assert.ok(!requests.some(({ init }) => [nextAccount, nextRenewal].some(({ token }) => init.headers.Authorization === `Bearer ${token}`)));
});

test("terminal host checks the runner audience and the desktop's configured Den", async () => {
  const foreign = "https://wrong.example.test";
  const { host, requests, loads } = setup({
    bootstrap: { baseUrl: portal, enterpriseActivation: { denBaseUrl: portal, denApiBaseUrl: baseUrl } },
  });
  const unexpectedPrompt = () => assert.fail("untrusted runner reached native confirmation");
  host.configure({ ...runner(), baseUrl: foreign });
  await assert.rejects(host.start(unexpectedPrompt), /Connect this computer/);
  host.configure(runner({ expires: Date.now() - 10_000 }));
  await assert.rejects(host.start(unexpectedPrompt), /Connect this computer/);
  host.configure(runner({ audience: foreign }));
  await assert.rejects(host.start(unexpectedPrompt), /trusted OpenWork server/);
  assert.equal(loads(), 0);
  assert.equal(requests.length, 0);
});

test("a split self-hosted API can be verified through its configured portal without sending credentials", async (t) => {
  const api = "https://api.example.test";
  const { host, requests } = setup({
    reply(request) {
      if (request.url === `${portal}/api/runtime-config`) return Response.json({ denApiUrl: api });
      return relay(request);
    },
  });
  t.after(() => host.stop());
  host.configure(runner({ audience: api }));
  const ready = await host.start(async (origin) => {
    assert.equal(origin, api);
    return true;
  });
  assert.equal(ready.computerId, computerId);
  assert.equal(requests[0].init.headers.Authorization, undefined);
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[1].url, `${api}/v1/computer-terminals/host`);
});

for (const status of [302, 403, 500]) {
  test(`HTTP ${status} is a definitive refusal before readiness`, async (t) => {
    const { host, requests, spawned } = setup({
      reply: () => new Response("private fixture", { status, headers: { Location: "https://wrong.example.test" } }),
    });
    t.after(() => host.stop());
    host.configure(runner());
    await assert.rejects(host.start(async () => true), (error) => {
      assert.doesNotMatch(error.message, /private fixture|wrong\.example/);
      return true;
    });
    await host.stop();
    assert.equal(requests.length, 1);
    assert.equal(spawned.length, 0);
    assert.equal(host.status(), null);
  });
}

test("packaged desktop loads the shared modules from actual electron-builder resources", async (t) => {
  const resourcesPath = await mkdtemp(join(tmpdir(), "OpenWork #terminal resources-"));
  t.after(() => rm(resourcesPath, { recursive: true, force: true }));
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve("electron-builder"));
  const { getFileMatchers, copyFiles } = builderRequire("app-builder-lib/out/fileMatcher");
  const desktopRoot = fileURLToPath(new URL("../", import.meta.url));
  const config = require("yaml").parse(await readFile(join(desktopRoot, "electron-builder.base.yml"), "utf8"));
  const matchers = getFileMatchers(config, "extraResources", resourcesPath, {
    defaultSrc: desktopRoot, globalOutDir: resourcesPath, macroExpander: (value) => value, customBuildOptions: {},
  });
  await copyFiles(matchers.filter(({ to }) => to === join(resourcesPath, "computer-terminal")), null, false);
  assert.deepEqual((await readdir(join(resourcesPath, "computer-terminal"))).sort(), ["chat.mjs", "host.mjs", "pty.mjs"]);
  const result = Promise.withResolvers();
  const id = randomUUID();
  const { host, spawned } = setup({
    resourcesPath,
    reply(request) {
      const response = relay(request);
      if (!request.body?.chat) return response;
      return response.json().then((payload) => {
        const { sourceId, grantId, result: reported } = request.body.chat;
        if (reported) {
          result.resolve(reported);
          return Response.json(payload);
        }
        return Response.json({
          ...payload,
          chatJob: { id, sourceId, grantId, command: "echo packaged-chat", timeoutMs: 5_000, expiresAt },
        });
      });
    },
  });
  const expiresAt = Date.now() + 5_000;
  t.after(() => host.stop());
  host.configure(runner());
  await host.start(async () => true, sourceId);
  const reported = await Promise.race([result.promise, new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error("The packaged terminal didn't report the chat command result.")), 5_000);
    t.after(() => clearTimeout(timer));
  })]);
  assert.equal(reported.id, id);
  assert.equal(reported.exitCode, 0);
  assert.equal(reported.truncated, false);
  assert.equal(reported.output.trim(), "packaged-chat");
  await host.stop();
  assert.equal(spawned.length, 1);

  const [unpack] = getFileMatchers(config, "asarUnpack", resourcesPath, {
    defaultSrc: resourcesPath, globalOutDir: resourcesPath, macroExpander: (value) => value, customBuildOptions: {},
  });
  const helper = join(resourcesPath, "node_modules", "@lydell", "node-pty-darwin-arm64", "prebuilds", "darwin-arm64", "spawn-helper");
  await mkdir(dirname(helper), { recursive: true });
  await writeFile(helper, "fixture");
  assert.ok(unpack.createFilter()(helper, await stat(helper)), "the flattened native package's helper must unpack with its binding");
});
