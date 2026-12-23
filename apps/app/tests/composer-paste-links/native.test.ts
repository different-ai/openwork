import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { test } from "@openwork/testkit";

const run = promisify(execFile);

test("Electron native Paste and Match Style exposes only plain text to the shared paste handler", async () => {
  const moduleRoot = new URL("../../../desktop/node_modules/electron/", import.meta.url);
  const binary = (await readFile(new URL("path.txt", moduleRoot), "utf8")).trim();
  const executable = fileURLToPath(new URL(`dist/${binary}`, moduleRoot));
  const tmp = new URL("../../../../tmp/", import.meta.url);
  await mkdir(tmp, { recursive: true });
  const profile = await mkdtemp(fileURLToPath(new URL("composer-native-", tmp)));
  let stdout: string;
  try {
    ({ stdout } = await run(executable, [fileURLToPath(new URL("native-clipboard-probe.cjs", import.meta.url)), `--user-data-dir=${profile}`], { timeout: 15_000 }));
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
  const result = JSON.parse(stdout.trim());
  expect(result.rich.text).toBe("OpenWork paste link verification fixture");
  expect(result.rich.html).toContain('href="https://example.com/guide"');
  expect(result.plain.text).toBe(result.rich.text);
  expect(result.plain.html).toBe("");
  expect(result.plain.types).toEqual(["text/plain"]);
  const menu = await readFile(new URL("../../../desktop/electron/app-menu.mjs", import.meta.url), "utf8");
  expect(menu).toContain('{ role: "pasteAndMatchStyle" }');
});
