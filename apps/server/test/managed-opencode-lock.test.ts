import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { managedOpencodeLock } from "../src/managed-opencode-lock.js";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "openwork-managed-lock-"));
  const target = join(directory, "opencode.json");
  return { target, lock: managedOpencodeLock(target) };
}

test("a file nobody recorded is never reported as changed", async () => {
  const { target, lock } = await fixture();
  assert.equal(await lock.changed(), false);
  await writeFile(target, "{}\n");
  assert.equal(await lock.changed(), false);
});

test("an edit or a deletion after the managed file was written is noticed", async () => {
  const { target, lock } = await fixture();
  const managed = `${JSON.stringify({ permissions: [{ action: "shell", resource: "rm *", effect: "deny" }] })}\n`;
  await writeFile(target, managed);
  await lock.record(managed);
  assert.equal(await lock.changed(), false);

  await writeFile(target, `${JSON.stringify({ permissions: [] })}\n`);
  assert.equal(await lock.changed(), true);

  await writeFile(target, managed);
  assert.equal(await lock.changed(), false);

  await rm(target);
  assert.equal(await lock.changed(), true);
});

test("a new managed version replaces the record, and clearing stops the check", async () => {
  const { target, lock } = await fixture();
  await writeFile(target, "one\n");
  await lock.record("one\n");
  await writeFile(target, "two\n");
  await lock.record("two\n");
  assert.equal(await lock.changed(), false);
  assert.equal((await readFile(`${target}.managed`, "utf8")).length, 64);

  await lock.clear();
  await writeFile(target, "edited\n");
  assert.equal(await lock.changed(), false);
  await lock.clear();
});
