import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readJsoncFile, updateJsoncPath, updateJsoncTopLevel } from "../src/jsonc.js";

test("readJsoncFile parses UTF-8 BOM-prefixed JSONC files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-jsonc-bom-"));
  const filePath = join(dir, "opencode.jsonc");
  try {
    await writeFile(
      filePath,
      "\uFEFF// comment\n{\n  \"provider\": { \"llmstudio\": { \"options\": { \"baseURL\": \"http://localhost:1234/v1\" } } },\n}\n",
      "utf8",
    );

    const strict = await readJsoncFile<Record<string, unknown>>(filePath, {});
    assert.equal(strict.invalid, undefined);
    assert.deepEqual(strict.data, {
      provider: { llmstudio: { options: { baseURL: "http://localhost:1234/v1" } } },
    });

    const regular = await readJsoncFile<Record<string, unknown>>(filePath, {}, {
      allowInvalid: true,
      regularFileOnly: true,
    });
    assert.equal(regular.invalid, undefined);
    assert.deepEqual(regular.data, {
      provider: { llmstudio: { options: { baseURL: "http://localhost:1234/v1" } } },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("updateJsoncTopLevel and updateJsoncPath preserve valid JSONC on UTF-8 BOM-prefixed files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-jsonc-bom-edit-"));
  const filePath = join(dir, "opencode.jsonc");
  try {
    await writeFile(filePath, "\uFEFF{\n  \"existing\": true\n}\n", "utf8");

    await updateJsoncTopLevel(filePath, { topLevel: 1 });
    await updateJsoncPath(filePath, ["nested", "key"], "value");

    const result = await readJsoncFile<Record<string, unknown>>(filePath, {});
    assert.deepEqual(result.data, {
      existing: true,
      topLevel: 1,
      nested: { key: "value" },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
