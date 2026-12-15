import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readEvents } from "./events.ts";
import { readScriptWorldSnapshot } from "./script-world.ts";

const outputMeta = { url: { secret: false, group: "App", note: "Local preview" } };
const malformedMetadata = [null, { url: [] }, { url: { secret: "false" } }, { url: { extra: true } }];
const outputs = { url: "http://localhost:3000" };
const timestamp = "2026-01-01T00:00:00.000Z";

test("readEvents drops ready events with malformed output metadata and keeps valid events", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "world-events-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "events.jsonl");
  const ready = { type: "ready", t: timestamp, outputs };
  const withMetadata = { ...ready, outputMeta };
  const lines = [ready, ...malformedMetadata.map((meta) => ({ ...ready, outputMeta: meta })), withMetadata];
  await writeFile(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);

  assert.deepEqual(await readEvents(path), [ready, withMetadata]);
});

test("readScriptWorldSnapshot rejects malformed output metadata rather than dropping it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "world-receipt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "receipt.json");
  const receipt = { kind: "script", name: "preview", createdAt: timestamp, pid: 1, sourcePath: "preview.ts", outputs };
  const v1 = { ...receipt, version: 1 };
  const v2 = { ...receipt, version: 2 };
  for (const value of [v1, v2, { ...v2, outputMeta }]) {
    await writeFile(path, JSON.stringify(value));
    assert.deepEqual(await readScriptWorldSnapshot(path), value);
  }
  for (const value of [{ ...v1, outputMeta }, ...malformedMetadata.map((meta) => ({ ...v2, outputMeta: meta }))]) {
    await writeFile(path, JSON.stringify(value));
    await assert.rejects(readScriptWorldSnapshot(path), /not a valid script world snapshot/);
  }
});
