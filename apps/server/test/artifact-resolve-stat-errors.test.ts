import { afterAll, describe, expect, mock, test } from "bun:test";
import * as realFs from "node:fs/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const failing = new Set<string>();
const realStat = realFs.stat;
mock.module("node:fs/promises", () => ({
  ...realFs,
  stat: async (path: string, ...rest: unknown[]) => {
    if (failing.has(String(path))) {
      throw Object.assign(new Error(`EINVAL: invalid argument, stat '${path}'`), { code: "EINVAL" });
    }
    return (realStat as (...args: unknown[]) => unknown)(path, ...rest);
  },
}));

const { resolveWorkspaceArtifactTargets } = await import("../src/routes/files.ts");

const root = await mkdtemp(join(tmpdir(), "artifact-resolve-"));
afterAll(() => rm(root, { recursive: true, force: true }));

describe("resolveWorkspaceArtifactTargets stat failures", () => {
  test("a target whose stat fails with EINVAL is reported missing without failing the batch", async () => {
    await writeFile(join(root, "ok.md"), "hello");
    await writeFile(join(root, "flaky.md"), "hello");
    failing.add(join(root, "flaky.md"));
    const items = await resolveWorkspaceArtifactTargets(root, [
      { kind: "file", value: "ok.md" },
      { kind: "file", value: "flaky.md" },
      { kind: "file", value: "missing.md" },
    ]);
    const byValue = Object.fromEntries(items.map((item) => [item.value, item]));
    expect(byValue["ok.md"]?.exists).toBe(true);
    expect(byValue["ok.md"]?.size).toBe(5);
    expect(byValue["flaky.md"]?.exists).toBe(false);
    expect(byValue["missing.md"]?.exists).toBe(false);
  });
});
