import assert from "node:assert/strict";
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
const computerId = "fixture-computer";

function runner({ audience = baseUrl, organization = "org", member = "member", signature = "fixture", expires = Date.now() + 60_000 } = {}) {
  const runnerId = "fixture-runner";
  const claims = { v: 2, a: audience, o: organization, m: member, r: runnerId, e: expires };
  const token = `${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
  return { baseUrl: audience, token, runnerId };
}

function relay({ body }) {
  return Response.json({
    computerId,
    attached: !body.stop,
    commands: body.ack === 0 && !body.stop ? [{ type: "open", seq: 1 }] : [],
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
  const ready = await ipc.call("start", ipc.event, { baseUrl: "https://wrong.example.test", token: "wrong" });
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

  const stopped = ipc.call("stop");
  assert.equal(ipc.call("status"), null);
  await stopped;
  assert.deepEqual(killed, [spawned[0].child]);
  assert.deepEqual(requests.at(-1).body, { code: ready.code, ack: 1, stop: true });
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

test("same-account runner rotation keeps the host; an account switch revokes with the old credential", async (t) => {
  const refreshed = Promise.withResolvers();
  const renewal = runner({ signature: "renewal" });
  const nextAccount = runner({ member: "other-member" });
  const nextRenewal = runner({ member: "other-member", signature: "renewal" });
  const { host, requests, spawned, killed } = setup({
    reply(request) {
      if (!request.body.stop && request.init.headers.Authorization === `Bearer ${renewal.token}`) refreshed.resolve();
      return relay(request);
    },
  });
  t.after(() => host.stop());
  host.configure(runner());
  const ready = await host.start(async () => true);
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
  assert.deepEqual((await readdir(join(resourcesPath, "computer-terminal"))).sort(), ["host.mjs", "pty.mjs"]);
  const { host, spawned } = setup({ resourcesPath });
  t.after(() => host.stop());
  host.configure(runner());
  await host.start(async () => true);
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
