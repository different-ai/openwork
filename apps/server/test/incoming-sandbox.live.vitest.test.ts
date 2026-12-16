import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { shellQuote } from "@openwork/sandbox";
import type { ComputerSharingSettings } from "@openwork/types/computer-sharing";
import type { ComputerToolCall } from "@openwork/types/den/computers";
import { createIncomingSandbox } from "../src/computers/incoming-sandbox.js";
import { loadSandboxImageSdk, sandboxImagePin } from "../src/packaged-sandbox-assets.js";
import { computersFixture } from "./fixtures/computers.js";
import { fakeIncomingDen, incomingAssignment, incomingCredential } from "./fixtures/incoming-computers.js";

test.skipIf(process.env.MICROSANDBOX_LIVE !== "1" || process.env.OPENWORK_LIVE_GITHUB !== "1")("create a file, then download the public repo in the same Cloud chat sandbox", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "incoming-repository-")));
  const sandbox = createIncomingSandbox(computersFixture(root), { admit: async () => true });
  const run = (call: ComputerToolCall) => sandbox.run(call, [], new AbortController().signal, "a".repeat(64));
  const shell = (command: string) => run({ tool: "shell", input: { cwd: "/shared", command, timeoutMs: 120_000 } });
  try {
    const path = "/shared/untitled.md";
    await run({ tool: "write", input: { path, content: "first turn" } });
    expect((await shell("command -v git || apk add --no-cache git ca-certificates")).metadata.exitCode).toBe(0);
    expect((await shell("git clone --depth 1 https://github.com/different-ai/openwork.git openwork")).metadata.exitCode).toBe(0);
    expect((await shell("test -s openwork/README.md && git -C openwork rev-parse --verify HEAD")).metadata.exitCode).toBe(0);
    expect((await run({ tool: "read", input: { path } })).content[0]?.text).toContain("first turn");
    expect((await shell("wget -T 15 -q -O - https://example.org")).content[0]?.text).toContain("Example Domain");
  } finally { await sandbox.close(); await rm(root, { recursive: true, force: true }); }
}, 180_000);

test.skipIf(process.env.MICROSANDBOX_LIVE !== "1")("Cloud workspace survives sandbox replacement without mounting personal folders or another account's files", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "incoming-workspace-")));
  const sandbox = createIncomingSandbox(computersFixture(root), { admit: async () => true });
  const key = "a".repeat(64);
  const signal = new AbortController().signal;
  const path = "/shared/draft.txt";
  try {
    await writeFile(join(root, "private.txt"), "private");
    await sandbox.run({ tool: "write", input: { path, content: "saved draft" } }, [], signal, key);
    await sandbox.stop();
    const isolated = await sandbox.run({ tool: "shell", input: { cwd: "/shared", command: `test ! -e draft.txt && test ! -e ${shellQuote(join(root, "private.txt"))}` } }, [], signal, "b".repeat(64));
    expect(isolated.metadata.exitCode).toBe(0);
    const saved = await sandbox.run({ tool: "read", input: { path } }, [], signal, key);
    expect(saved.content[0]?.text).toContain("saved draft");
  } finally { await sandbox.close(); await rm(root, { recursive: true, force: true }); }
}, 90_000);

test.skipIf(process.env.MICROSANDBOX_LIVE !== "1")("incoming work stays within the real microVM's read-only and editable mounts", async () => {
  const { reference, manifestDigest } = sandboxImagePin();
  const image = await (await loadSandboxImageSdk()).Image.get(reference).catch(() => null);
  expect(image?.manifestDigest, "Live test requires the pinned image to already be cached; it does not download it").toBe(manifestDigest);
  const root = await realpath(await mkdtemp(join(tmpdir(), "incoming-sandbox-live-")));
  const ro = join(root, "reference");
  const rw = join(root, "drafts");
  const privateFolder = join(root, "private");
  const sandbox = createIncomingSandbox(computersFixture(root), { admit: async () => true });
  try {
    await Promise.all([ro, rw, privateFolder].map(dir => mkdir(dir)));
    await writeFile(join(ro, "notes.txt"), "shared reference\n");
    await writeFile(join(privateFolder, "notes.txt"), "unshared text\n");
    await symlink(privateFolder, join(rw, "outside"));
    const settings: ComputerSharingSettings = { enabled: true, folders: [{ path: ro, access: "read" }, { path: rw, access: "edit" }], sources: [{ kind: "computer", id: "source-computer" }] };
    const calls: ComputerToolCall[] = [
      { tool: "read", input: { path: join(ro, "notes.txt") } },
      { tool: "shell", input: { command: "ls && cat notes.txt", cwd: ro } },
      { tool: "write", input: { path: join(rw, "draft.txt"), content: "editable draft" } },
      { tool: "write", input: { path: join(ro, "notes.txt"), content: "must not change" } },
      { tool: "shell", input: { command: "printf changed > notes.txt", cwd: ro } },
      { tool: "shell", input: { command: `cat ${shellQuote(join(privateFolder, "notes.txt"))}`, cwd: rw } },
      { tool: "shell", input: { command: "cat outside/notes.txt", cwd: rw } },
    ];
    const commands = calls.map((call, index) => incomingAssignment(call, settings, `command-${index}`));
    const f = fakeIncomingDen(commands, () => settings, sandbox);
    f.runner.update(incomingCredential);
    try {
      await vi.waitFor(() => expect(f.results.size).toBe(calls.length), { timeout: 60_000 });
      expect(f.results.get("command-0")).toMatchObject({ status: "done", exitCode: 0, output: expect.stringContaining("shared reference") });
      expect(f.results.get("command-1")).toMatchObject({ status: "done", exitCode: 0, output: expect.stringContaining("notes.txt\nshared reference") });
      expect(f.results.get("command-2")).toMatchObject({ status: "done", exitCode: 0 });
      expect(await readFile(join(rw, "draft.txt"), "utf8")).toBe("editable draft");
      expect(f.results.get("command-3")).toEqual({ status: "refused", layer: "source", code: "folder_read_only" });
      expect(f.results.get("command-4")).toMatchObject({ status: "done", exitCode: expect.not.stringMatching(/^0$/), output: expect.stringMatching(/read-only file system/i) });
      expect(await readFile(join(ro, "notes.txt"), "utf8")).toBe("shared reference\n");
      for (const id of ["command-5", "command-6"]) {
        expect(f.results.get(id)).toMatchObject({ status: "done", output: expect.stringContaining("No such file") });
        expect(f.results.get(id)).not.toMatchObject({ exitCode: 0 });
      }
    } finally { f.runner.close(); }
  } finally { await sandbox.close(); await rm(root, { recursive: true, force: true }); }
}, 75_000);
