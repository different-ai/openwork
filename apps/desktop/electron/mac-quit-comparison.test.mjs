import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createQuitSequencer } from "./quit-sequence.mjs";
import { registerUpdaterIpc } from "./updater.mjs";

const devCommit = "cd51d8030da1aaa88590783ca33d1530ecbe39cb";
const devSource = execFileSync("git", ["show", `${devCommit}:apps/desktop/electron/updater.mjs`], {
  cwd: new URL("../../../", import.meta.url), encoding: "utf8",
});
const devModule = new URL("./updater.mjs?mac-quit-dev", import.meta.url);
const hooks = registerHooks({ load: (url, context, nextLoad) => url === devModule.href
  ? { format: "module", source: devSource, shortCircuit: true } : nextLoad(url, context) });
const { registerUpdaterIpc: registerDev } = await import(devModule.href);
hooks.deregister();

const require = createRequire(import.meta.url);
const { MacUpdater } = require("electron-updater/out/MacUpdater.js");
const allowed = { managed: false, pending: false, policySource: null };
const managed = { managed: true, pending: false, policySource: "device" };

async function fixture(t, register, scenario, decision) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "openwork-mac-quit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const cache = path.join(home, "Library", "Caches", "com.differentai.openwork.ShipIt");
  const request = path.join(cache, "ShipItState.plist");
  const publish = async () => {
    await mkdir(cache, { recursive: true });
    await writeFile(request, "synthetic native request");
  };
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    getVersion: () => "0.17.0",
    getPath: key => path.join(dir, key),
    quit: () => app.emit("before-quit", { preventDefault() {} }),
  });
  const feed = "http://127.0.0.1:8123";
  const native = Object.assign(new EventEmitter(), {
    getFeedURL: () => feed,
    checkForUpdates: () => native.emit("checking-for-update"),
    quitAndInstall: () => {
      nativeInstalls++;
      assert.equal(existsSync(request), true);
      app.quit();
    },
  });
  let nativeInstalls = 0;
  const complete = async () => {
    await publish();
    native.emit("update-downloaded", {}, "", "", new Date(), `${feed}/update.zip`);
  };
  const updater = Object.assign(new EventEmitter(), {
    app,
    nativeUpdater: native,
    autoRunAppAfterInstall: true,
    quitAndInstall: MacUpdater.prototype.quitAndInstall,
    handleUpdateDownloaded: MacUpdater.prototype.handleUpdateDownloaded,
    setFeedURL() {},
    closeServerIfExists() {},
    async checkForUpdates() { return { updateInfo: { version: "0.18.0" } }; },
    async downloadUpdate() {},
  });
  native.on("update-downloaded", () => { updater.squirrelDownloadedUpdate = true; });
  const handlers = new Map();
  const timers = new Map();
  const readStarted = Promise.withResolvers();
  const quitPolicy = Promise.withResolvers();
  const stagePolicy = Promise.withResolvers();
  const stageReadStarted = Promise.withResolvers();
  let holdStageRead = false;
  let reads = 0;
  let quitReads = 0;
  let preparing;
  let atQuit;
  const result = decision === "allowed" ? allowed : decision === "pending" ? { ...allowed, pending: true }
    : decision === "managed" || register === registerDev ? managed : { ...allowed, policyReadError: decision };
  const controls = register({
    app, ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    platform: "darwin", arch: "x64", env: { HOME: home },
    readUpdatePolicy: async (refresh) => {
      reads++;
      if (quitReads !== 0) return result;
      if (!preparing && sequence.phase() === "idle") {
        if (!holdStageRead) return allowed;
        stageReadStarted.resolve();
        return stagePolicy.promise;
      }
      quitReads++;
      readStarted.resolve(refresh);
      return quitPolicy.promise;
    },
    loadAutoUpdater: async () => ({ autoUpdater: updater }),
    electronNet: { fetch: async () => ({ ok: true, text: async () =>
      "version: 0.18.0\nfiles:\n  - url: openwork-mac-x64-0.18.0.dmg\n    sha512: aaa" }) },
  });
  const sequence = createQuitSequencer({
    stop: () => (preparing = controls.prepareForQuit(() => sequence.phase() === "stopping")),
    schedule(fn, delay) { timers.set(delay, fn); return delay; },
    cancel(delay) { timers.delete(delay); },
    quit() { atQuit = { request: existsSync(request), armed: updater.autoInstallOnAppQuit, nativeInstalls }; },
    exit() {}, report() {},
  });
  app.on("before-quit", sequence.handleBeforeQuit);
  if (scenario === "inherited") await publish();
  assert.ok(await controls.ensureAutoUpdater());
  if (scenario === "recovery") await handlers.get("openwork:recovery:list")(null, { versions: ["0.18.0"] });
  let operation;
  if (["staged", "staging", "recovery", "stage-policy"].includes(scenario)) {
    const staging = once(native, "checking-for-update");
    operation = scenario === "recovery" ? handlers.get("openwork:recovery:use")(null, "0.18.0")
      : handlers.get("openwork:updater:download")();
    await staging;
    if (scenario !== "staging") {
      holdStageRead = scenario === "stage-policy";
      await complete();
      if (holdStageRead) await stageReadStarted.promise;
      else assert.equal((await operation).ok, true);
    }
  }
  if (scenario !== "recovery") app.quit();
  assert.ok(preparing, "before-quit started updater preparation");
  const refresh = await Promise.race([readStarted.promise, preparing.then(() => assert.fail("quit skipped policy verification"))]);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(existsSync(request), ["staged", "inherited", "recovery", "stage-policy"].includes(scenario));
  const beforeResult = reads;
  return { request, controls, updater, refresh, quitPolicy, stagePolicy, result, timers, preparing, complete, operation,
    observation: () => atQuit, extraReads: () => reads - beforeResult };
}

for (const scenario of ["empty", "staged", "inherited", "recovery", "staging"]) {
  for (const decision of ["allowed", "managed", "unreadable", "timeout"]) {
    test(`macOS quit parity: ${scenario}, ${decision}`, { timeout: 3000 }, async t => {
      const outcomes = [];
      for (const register of [registerDev, registerUpdaterIpc]) {
        const f = await fixture(t, register, scenario, decision);
        assert.equal(f.refresh, scenario === "staged");
        f.quitPolicy.resolve(f.result);
        await f.preparing;
        assert.equal(f.extraReads(), 0);
        f.timers.get(0)();
        const observed = f.observation();
        assert.deepEqual(observed, {
          request: decision === "allowed" && ["staged", "inherited", "recovery"].includes(scenario),
          armed: decision === "allowed" && scenario === "staged",
          nativeInstalls: scenario === "recovery" ? 1 : 0,
        });
        if (scenario === "staging") {
          await f.complete();
          const after = await f.operation;
          assert.equal(existsSync(f.request), decision === "allowed");
          assert.equal(after.ok, register === registerDev && decision === "allowed");
          assert.equal(f.updater.autoInstallOnAppQuit, register === registerDev && decision === "allowed");
        }
        outcomes.push(observed);
      }
      assert.deepEqual(outcomes[0], outcomes[1]);
    });
  }
}

for (const decision of ["managed", "unreadable", "timeout", "pending", "allowed"]) {
  test(`macOS post-stage read settles during teardown: ${decision}`, { timeout: 3000 }, async t => {
    for (const register of [registerDev, registerUpdaterIpc]) {
      const f = await fixture(t, register, "stage-policy", decision);
      f.quitPolicy.resolve(allowed);
      await f.preparing;
      assert.equal(existsSync(f.request), true);
      assert.equal(f.updater.autoInstallOnAppQuit, false);
      f.stagePolicy.resolve(f.result);
      const operation = await f.operation;
      const devLateAllow = register === registerDev && decision === "allowed";
      assert.equal(operation.ok, devLateAllow);
      assert.equal(f.updater.autoInstallOnAppQuit, devLateAllow);
      f.timers.get(0)();
      assert.equal(f.observation().request, decision === "allowed");
    }
  });
}

for (const scenario of ["staged", "inherited"]) {
  test(`macOS quit deadline still matches dev: ${scenario}`, { timeout: 3000 }, async t => {
    for (const register of [registerDev, registerUpdaterIpc]) {
      const f = await fixture(t, register, scenario, "managed");
      f.timers.get(10_000)();
      f.timers.get(0)();
      assert.deepEqual(f.observation(), { request: true, armed: false, nativeInstalls: 0 });
      f.quitPolicy.resolve(f.result);
      await f.preparing;
      assert.equal(existsSync(f.request), false);
    }
  });
}

test("macOS blocked cleanup respects an isolated HOME even after staging", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "openwork-mac-quit-isolation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, "isolated");
  const requestPath = root => path.join(root, "Library", "Caches", "com.differentai.openwork.ShipIt", "ShipItState.plist");
  const outside = requestPath(dir);
  const inside = requestPath(home);
  const publish = async () => {
    for (const request of [outside, inside]) {
      await mkdir(path.dirname(request), { recursive: true });
      await writeFile(request, "synthetic native request");
    }
  };
  let policy = allowed;
  let wrote;
  const native = Object.assign(new EventEmitter(), {
    getFeedURL: () => "http://127.0.0.1:8123",
    checkForUpdates() {
      wrote = publish().then(() => native.emit("update-downloaded", {}, "", "", new Date(), "http://127.0.0.1:8123/update.zip"));
    },
  });
  const updater = Object.assign(new EventEmitter(), {
    nativeUpdater: native, setFeedURL() {}, async downloadUpdate() {},
    async checkForUpdates() { return { updateInfo: { version: "0.18.0" } }; },
  });
  const handlers = new Map();
  const controls = registerUpdaterIpc({
    app: { isPackaged: true, getVersion: () => "0.17.0", getPath: () => dir },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    platform: "darwin", env: { HOME: home }, readUpdatePolicy: async () => policy,
    loadAutoUpdater: async () => ({ autoUpdater: updater }),
  });
  assert.equal((await handlers.get("openwork:updater:download")()).ok, true);
  await wrote;
  policy = managed;
  await controls.prepareForQuit();
  assert.equal(existsSync(inside), false);
  assert.equal(existsSync(outside), true);
});
