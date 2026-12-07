import assert from "node:assert/strict";
import test from "node:test";
import { createMacAppIconResolver } from "./open-with-app-icons.mjs";

// Solid red and blue 32x32 PNGs.
const RED = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAK0lEQVR4nO3OIQEAAAwEoetfeovxBoGnq1tKQEBAQEBAQEBAQEBAQEBgHXhUDfhqRFDd3gAAAABJRU5ErkJggg==";
const BLUE = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAKklEQVR4nO3OIQEAAAACIP+f1hkWAp0k7ZeAgICAgICAgICAgICAgMA5MFuV+GrdUsdsAAAAAElFTkSuQmCC";
const URL_PREFIX = "data:image/png;base64,";
const ALPHA = "/Applications/Alpha.app";
const BETA = "/Applications/Beta.app";

function mockResolver(output, options = {}) {
  const calls = [];
  const resolve = createMacAppIconResolver({ ...options, run: async (file, argv, opts) => {
    assert.equal(file, "/usr/bin/osascript");
    assert.deepEqual(argv.slice(0, 3), ["-l", "JavaScript", "-e"]);
    assert.equal(argv[4], "--");
    const paths = argv.slice(5);
    calls.push(paths);
    const stdout = await output(paths, argv[3], opts);
    return { stdout };
  } });
  return { resolve, calls };
}

test("passes only safe absolute .app paths as literal argv and maps a partial batch by position", async () => {
  const literalPath = "/Applications/Not $(a command); 'quotes' \" or `code` — アプリ.app";
  const badPaths = ["-e", "Relative.app", "/Applications/readme.txt", "/Applications/../Beta.app", "/Applications/bad\0.app", `/Applications/${"x".repeat(1024)}.app`];
  const { resolve, calls } = mockResolver((paths, script, opts) => {
    assert.ok(!script.includes(literalPath));
    assert.equal(opts.shell, false);
    assert.equal(opts.killSignal, "SIGKILL");
    assert.ok(opts.timeout > 0 && opts.timeout <= 2_000);
    assert.ok(opts.maxBuffer > 0 && opts.maxBuffer < 2 * 1024 * 1024);
    return JSON.stringify([BLUE, null, RED]);
  });
  assert.deepEqual(await resolve([BETA, ...badPaths, literalPath, ALPHA, ALPHA]), new Map([
    [BETA, URL_PREFIX + BLUE], [literalPath, null], [ALPHA, URL_PREFIX + RED],
  ]));
  assert.deepEqual(calls, [[BETA, literalPath, ALPHA]]);
});

test("invalid or empty PNG output falls back to null without affecting other icons", async () => {
  const paths = Array.from({ length: 8 }, (_, i) => `/Applications/${i}.app`);
  const wrongSize = Buffer.from(RED, "base64");
  wrongSize.writeUInt32BE(16, 20);
  const { resolve } = mockResolver(() => JSON.stringify([
    "", "not a PNG", RED.slice(0, 44), RED + "\n", "A".repeat(8193), wrongSize.toString("base64"), {}, RED,
  ]));
  const icons = await resolve(paths);
  for (const path of paths.slice(0, -1)) assert.equal(icons.get(path), null);
  assert.equal(icons.get(paths.at(-1)), URL_PREFIX + RED);
});

test("bad stdout, wrong-length arrays and subprocess failures fall back to null", async () => {
  for (const output of [() => "not JSON", () => JSON.stringify([RED]), () => { throw new Error("timeout"); }]) {
    const { resolve } = mockResolver(output);
    assert.deepEqual(await resolve([ALPHA, BETA]), new Map([[ALPHA, null], [BETA, null]]));
  }
});

test("caches hits and briefly caches failures, then refreshes both after expiry", async () => {
  let now = 0;
  const { resolve, calls } = mockResolver((paths) => JSON.stringify(paths.map((path) => path === ALPHA ? RED : null)), { now: () => now });
  const first = await resolve([ALPHA, BETA]);
  assert.deepEqual(await resolve([ALPHA, BETA]), first);
  now += 5_001;
  assert.deepEqual(await resolve([ALPHA, BETA]), first);
  now += 5 * 60_000;
  assert.deepEqual(await resolve([ALPHA, BETA]), first);
  assert.deepEqual(calls, [[ALPHA, BETA], [BETA], [ALPHA, BETA]]);
});

test("splits large sets into bounded batches and evicts the least recently used cache entry", async () => {
  const paths = Array.from({ length: 256 }, (_, i) => `/Applications/${i}.app`);
  const { resolve, calls } = mockResolver((batch) => JSON.stringify(batch.map(() => RED)));
  assert.equal((await resolve(paths)).size, 256);
  await resolve([paths[0]]); // touch the oldest icon, making paths[1] next to evict
  await resolve([ALPHA]);
  await resolve([paths[0], paths[1]]);
  assert.deepEqual(calls, [paths.slice(0, 128), paths.slice(128), [ALPHA], [paths[1]]]);
});

test("later batches only get the remaining lookup budget", async () => {
  let now = 0;
  const paths = Array.from({ length: 257 }, (_, i) => `/Applications/${i}.app`);
  const timeouts = [];
  const { resolve } = mockResolver((batch, _script, opts) => {
    timeouts.push(opts.timeout);
    now += 1_000;
    return JSON.stringify(batch.map(() => RED));
  }, { now: () => now });
  const icons = await resolve(paths);
  assert.deepEqual(timeouts, [2_000, 1_000]);
  assert.equal(icons.size, 256);
  assert.equal(icons.get(paths[256]) ?? null, null);
});

test("overlapping concurrent requests reuse the first batch and load only new misses", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { resolve, calls } = mockResolver(async (paths) => {
    await gate;
    return JSON.stringify(paths.map((path) => path === ALPHA ? RED : BLUE));
  });
  const first = resolve([ALPHA]);
  const second = resolve([BETA, ALPHA]);
  release();
  assert.equal((await first).get(ALPHA), URL_PREFIX + RED);
  assert.deepEqual(await second, new Map([[ALPHA, URL_PREFIX + RED], [BETA, URL_PREFIX + BLUE]]));
  assert.deepEqual(calls, [[ALPHA], [BETA]]);
});

test("AppKit renders different 32x32 PNGs for real macOS bundles", { skip: process.platform !== "darwin" }, async () => {
  const paths = ["/System/Applications/TextEdit.app", "/System/Applications/Calculator.app"];
  const missing = "/System/Applications/OpenWork-Missing-Test-Bundle.app";
  const resolve = createMacAppIconResolver();
  const icons = await resolve([paths[0], missing, paths[1]]);
  const pngs = paths.map((path) => {
    const url = icons.get(path);
    assert.match(url, /^data:image\/png;base64,[\w+/]+=*$/);
    const png = Buffer.from(url.slice(URL_PREFIX.length), "base64");
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), 32);
    assert.equal(png.readUInt32BE(20), 32);
    return png;
  });
  assert.notDeepEqual(pngs[0], pngs[1]);
  assert.equal(icons.get(missing), null);
});
