import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineSpawnTimeoutMs } from "../src/engine-spawn-timeout.js";
import { createManagedOpencodeServer, engineStartupBudgetMs } from "../src/managed-opencode.js";
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";

const parse = (value: string) => engineSpawnTimeoutMs({ OPENWORK_ENGINE_SPAWN_TIMEOUT_MS: value });

test("missing, malformed and short waits preserve the normal startup window", () => {
  expect(engineSpawnTimeoutMs({})).toBe(60_000);
  for (const raw of ["", " ", "-1", "0", "60", "59999", "1e5", "0x20000", "90000.5", "Infinity", "9007199254740992"]) {
    expect(parse(raw)).toBe(60_000);
  }
});

test("operator waits are bounded and never replace v1's late-output grace with a shorter wait", () => {
  expect(parse(" 120000 ")).toBe(120_000);
  expect(parse("300000")).toBe(300_000);
  expect(parse("2147483647")).toBe(300_000);
  expect(engineStartupBudgetMs(54_000, parse("65000"))).toBe(69_000);
  expect(engineStartupBudgetMs(1, parse("120000"))).toBe(120_000);
  expect(engineStartupBudgetMs(299_999, parse("999999"))).toBe(300_000);
});

test("both engines ignore a tiny env value, but honor explicit deadlines on noisy starts", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "openwork-spawn-timeout-"));
  const previousCwd = process.cwd();
  const previous = process.env.OPENWORK_ENGINE_SPAWN_TIMEOUT_MS;
  try {
    await writeFile(join(cwd, "serve"), `
      const arg = name => process.argv[process.argv.indexOf(name) + 1];
      setInterval(() => console.error('starting'), 20);
      setTimeout(() => {
        const server = require('node:http').createServer((req, res) => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ version: 'test', pid: process.pid }));
        });
        server.listen(Number(arg('--port')), arg('--hostname'), () => {
          console.log('opencode server listening on http://' + arg('--hostname') + ':' + server.address().port);
        });
      }, 600);
    `);
    process.chdir(cwd);
    const bin = process.execPath;
    const rootDir = join(cwd, "v2");
    process.env.OPENWORK_ENGINE_SPAWN_TIMEOUT_MS = "120000";
    await expect(createManagedOpencodeServer({ bin, cwd, timeoutMs: 250 })).rejects.toMatchObject({
      code: "ENGINE_START_TIMEOUT", message: expect.stringContaining("after 250ms"),
      configuredTimeoutMs: 250, effectiveTimeoutMs: 250, engineWaitMs: expect.any(Number),
    });
    await expect(createManagedOpencodeV2Server({ bin, rootDir, bootTimeoutMs: 250 })).rejects.toMatchObject({
      code: "ENGINE_HEALTH_TIMEOUT", message: expect.stringContaining("Timed out waiting 250ms"),
      configuredTimeoutMs: 250, effectiveTimeoutMs: 250, engineWaitMs: expect.any(Number),
    });
    process.env.OPENWORK_ENGINE_SPAWN_TIMEOUT_MS = "1";
    const v1 = await createManagedOpencodeServer({ bin, cwd });
    try {
      expect(v1.isAlive()).toBe(true);
    } finally {
      await v1.close();
    }
    const v2 = await createManagedOpencodeV2Server({ bin, rootDir });
    try {
      expect((await v2.health()).healthy).toBe(true);
    } finally {
      await v2.close();
    }
  } finally {
    process.chdir(previousCwd);
    if (previous === undefined) delete process.env.OPENWORK_ENGINE_SPAWN_TIMEOUT_MS;
    else process.env.OPENWORK_ENGINE_SPAWN_TIMEOUT_MS = previous;
    await rm(cwd, { recursive: true, force: true });
  }
}, 20_000);
