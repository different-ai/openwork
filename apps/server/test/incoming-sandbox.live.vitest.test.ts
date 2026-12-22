import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { shellQuote } from "@openwork/sandbox";
import type { ComputerSharingSettings } from "@openwork/types/computer-sharing";
import { CLOUD_CHAT_SOURCE_ID, type ComputerToolCall } from "@openwork/types/den/computers";
import { runIncomingAssignment } from "../src/computers/incoming-runner.js";
import { createIncomingSandbox } from "../src/computers/incoming-sandbox.js";
import { incomingFolderGrant } from "../src/computers/sharing-settings.js";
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
    expect((await shell("git --version && test -s /etc/ssl/certs/ca-certificates.crt")).metadata.exitCode).toBe(0);
    expect((await shell("git clone --depth 1 https://github.com/different-ai/openwork.git openwork")).metadata.exitCode).toBe(0);
    expect((await shell("test -s openwork/README.md && git -C openwork rev-parse --verify HEAD")).metadata.exitCode).toBe(0);
    expect((await run({ tool: "read", input: { path } })).content[0]?.text).toContain("first turn");
    expect((await shell("wget -T 15 -q -O - https://example.org")).content[0]?.text).toContain("Example Domain");
  } finally { await sandbox.close(); await rm(root, { recursive: true, force: true }); }
}, 180_000);

test.skipIf(process.env.MICROSANDBOX_LIVE !== "1" || process.platform !== "darwin")("incoming Cloud assignments keep /shared private across folder changes, VM recreation, and account switches", async () => {
  const { reference, manifestDigest } = sandboxImagePin();
  const image = await (await loadSandboxImageSdk()).Image.get(reference).catch(() => null);
  expect(image?.manifestDigest, "Live test requires the pinned image to already be cached; it does not download it").toBe(manifestDigest);
  const root = await realpath(await mkdtemp(join(tmpdir(), "incoming-workspace-")));
  const sandbox = createIncomingSandbox(computersFixture(root), { admit: async () => true });
  const signal = new AbortController().signal;
  const cwd = "/shared";
  const filename = "draft.txt";
  const path = `${cwd}/${filename}`;
  const ro = { path: join(root, "reference"), access: "read" } as const;
  const rw = { path: join(root, "drafts"), access: "edit" } as const;
  const referenceFile = join(ro.path, filename);
  const personalDraft = join(rw.path, filename);
  const unsharedFile = join(root, "unshared.txt");
  const accountA = "a".repeat(64);
  const accountB = "b".repeat(64);
  let folders: ComputerSharingSettings["folders"] = [];
  let workspaceKey = accountA;
  const run = (call: ComputerToolCall) => {
    const settings = { enabled: true, folders, sources: [{ kind: "computer" as const, id: CLOUD_CHAT_SOURCE_ID }], workspaceKey };
    const grant = {
      folders: [cwd, ...folders.map(folder => folder.path)],
      writableFolders: [cwd, ...folders.filter(folder => folder.access === "edit").map(folder => folder.path)],
    };
    expect(incomingFolderGrant(folders, true)).toEqual(grant);
    const assignment = incomingAssignment(call, settings);
    return runIncomingAssignment({
      ...assignment,
      source: { ...assignment.source, id: CLOUD_CHAT_SOURCE_ID, kind: "cloud_sandbox", provider: "other", label: "Cloud chats" },
      scope: { surface: "sandbox", ...grant },
    }, settings, sandbox, signal);
  };
  const shell = (command: string, directory = cwd) => run({ tool: "shell", input: { cwd: directory, command } });
  const write = (path: string, content: string) => run({ tool: "write", input: { path, content } });
  const read = (path: string) => run({ tool: "read", input: { path } });
  async function expectWorkspace(stage: string, content: string) {
    expect(await read(path), `${stage}: absolute read`).toMatchObject({ status: "done", exitCode: 0, output: `1: ${content}` });
    expect(await shell(`pwd && cat ${filename} && printf '|' && cat ${path}`), `${stage}: relative and absolute shell reads`)
      .toMatchObject({ status: "done", exitCode: 0, output: `${cwd}\n${content}|${content}` });
  }

  try {
    await Promise.all([mkdir(ro.path), mkdir(rw.path)]);
    await Promise.all([
      writeFile(referenceFile, "reference copy"),
      writeFile(personalDraft, "personal copy"),
      writeFile(unsharedFile, "not granted"),
    ]);
    expect(await write(path, "account A"), "absolute write with no personal mounts").toMatchObject({ status: "done", exitCode: 0 });
    await expectWorkspace("no personal mounts", "account A");

    folders = [ro, rw];
    await expectWorkspace("personal mounts added", "account A");
    expect(await read(referenceFile)).toMatchObject({ status: "done", exitCode: 0, output: "1: reference copy" });
    expect(await write(referenceFile, "must not change")).toMatchObject({ status: "refused", code: "folder_read_only" });
    const readOnly = await shell(`printf changed > ${filename}`, ro.path);
    expect(readOnly).toMatchObject({ status: "done", output: expect.stringMatching(/read-only file system/i) });
    expect(readOnly).not.toMatchObject({ exitCode: 0 });
    expect(await write(join(rw.path, "explicit.txt"), "explicit personal write")).toMatchObject({ status: "done", exitCode: 0 });

    folders = [rw, ro];
    await expectWorkspace("writable personal mount reordered to the front", "account A");
    expect(await write(path, "account A updated"), "absolute write with writable personal mount first")
      .toMatchObject({ status: "done", exitCode: 0 });
    expect(await shell(`printf %s ' in the guest' >> ${filename}`), "relative write with writable personal mount first")
      .toMatchObject({ status: "done", exitCode: 0 });
    const edited = "account A updated in the guest";

    folders = [];
    await expectWorkspace("personal mounts removed", edited);
    const notMounted = [referenceFile, personalDraft, unsharedFile].map(file => `test ! -e ${shellQuote(file)}`).join(" && ");
    expect(await shell(notMounted)).toMatchObject({ status: "done", exitCode: 0 });

    await sandbox.stop();
    folders = [rw, ro];
    await expectWorkspace("VM recreated with personal mounts re-added", edited);
    expect(await read(personalDraft)).toMatchObject({ status: "done", exitCode: 0, output: "1: personal copy" });

    folders = [];
    workspaceKey = accountB;
    expect(await shell(`test ! -e ${filename} && ${notMounted}`), "second account starts with an empty private mount")
      .toMatchObject({ status: "done", exitCode: 0 });
    expect(await write(path, "account B")).toMatchObject({ status: "done", exitCode: 0 });
    await expectWorkspace("second account", "account B");
    workspaceKey = accountA;
    await expectWorkspace("first account restored", edited);

    expect(await readdir(ro.path)).toEqual([filename]);
    expect((await readdir(rw.path)).sort()).toEqual([filename, "explicit.txt"]);
    expect(await readFile(referenceFile, "utf8")).toBe("reference copy");
    expect(await readFile(personalDraft, "utf8")).toBe("personal copy");
    expect(await readFile(join(rw.path, "explicit.txt"), "utf8")).toBe("explicit personal write");
  } finally { await sandbox.close(); await rm(root, { recursive: true, force: true }); }
}, 180_000);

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
