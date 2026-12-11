import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createManagedOpencodeServer, engineStartupBudgetMs } from "../src/managed-opencode.js";

test("a silent cold start gets a minute, late output earns up to 15 seconds of quiet, and the total wait is bounded", () => {
  expect(engineStartupBudgetMs(0)).toBe(60_000);
  expect(engineStartupBudgetMs(15_000)).toBe(60_000);
  expect(engineStartupBudgetMs(45_000)).toBe(60_000);
  expect(engineStartupBudgetMs(54_000)).toBe(69_000);
  expect(engineStartupBudgetMs(75_000)).toBe(90_000);
  expect(engineStartupBudgetMs(89_999)).toBe(90_000);
});

async function startFixture(script: string, timeoutMs?: number) {
  const cwd = await mkdtemp(join(tmpdir(), "openwork-engine-start-"));
  try {
    await writeFile(join(cwd, "serve"), script);
    const engine = await createManagedOpencodeServer({ bin: process.execPath, cwd, timeoutMs });
    await engine.close();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

test("an engine that exits before listening fails immediately instead of getting more time", async () => {
  await expect(startFixture("process.exit(7)")).rejects.toMatchObject({ exitCode: 7 });
});

test("an explicit short deadline still stops a noisy engine and identifies a startup timeout", async () => {
  await expect(startFixture('setInterval(() => console.error("starting"), 20)', 500)).rejects.toMatchObject({
    code: "ENGINE_START_TIMEOUT",
    message: expect.stringContaining("after 500ms"),
  });
});
