import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMicrosandboxProvider } from "@openwork/sandbox-microsandbox";
import { computerToolCallSchema, type ComputerToolCall } from "@openwork/types/den/computers";
import { beforeAll, describe, expect, test } from "vitest";
import { createIncomingSandbox } from "../src/computers/incoming-sandbox.js";
import { loadSandboxImageSdk, sandboxImagePin } from "../src/packaged-sandbox-assets.js";
import { createSandboxToolHost, SANDBOX_OUTPUT_BYTES, SandboxToolError, type SandboxToolResult } from "../src/sandbox-tool-host.js";
import { computersFixture } from "./fixtures/computers.js";

type Run = (tool: ComputerToolCall["tool"], input: ComputerToolCall["input"]) => Promise<SandboxToolResult>;
const workspace = "/shared";
const output = (result: SandboxToolResult) => result.content.map(item => item.text).join("");
const lines = (result: SandboxToolResult) => output(result).replace(/\n$/, "").split("\n").filter(Boolean);

async function verifyToolContract(run: Run, root: string) {
  const setup = await run("shell", { cwd: root, command: String.raw`set -eu
mkdir -p sub .private listing/empty
printf 'abc\n' > sub/b.md
printf 'shadow\n' > .hidden.md
printf 'private\n' > .private/c.md
printf 'hi\n' > notes.txt
: > listing/.dot
: > 'listing/café'
: > "listing/$(printf 'line\nbreak')"
: > 'listing/line\nbreak'
` });
  expect(setup.metadata).toMatchObject({ sandbox: true, truncated: false, exitCode: 0 });

  const draft = `${root}/a.md`;
  expect((await run("write", { path: draft, content: "hello\n[bracket\ncafé" })).metadata.truncated).toBe(false);
  await run("edit", { path: draft, oldString: "hello", newString: "hi" });
  const read = await run("read", { path: draft });
  expect(lines(read)).toEqual(["1: hi", "2: [bracket", "3: café"]);
  expect(read.metadata).toMatchObject({ sandbox: true, truncated: false });
  const filePage = await run("read", { path: draft, offset: 2, limit: 1 });
  expect(lines(filePage)[0]).toBe("2: [bracket");
  expect(output(filePage)).not.toContain("café");

  const relative = await run("shell", { cwd: root, command: "pwd && cat a.md" });
  expect(output(relative)).toBe(`${root}\nhi\n[bracket\ncafé`);
  expect(relative.metadata).toMatchObject({ sandbox: true, truncated: false, exitCode: 0 });
  const explicit = await run("shell", { cwd: `${root}/sub`, command: "pwd && cat b.md" });
  expect(output(explicit)).toBe(`${root}/sub\nabc\n`);
  expect(explicit.metadata.exitCode).toBe(0);

  const listing = `${root}/listing`;
  const entries = [".dot", "café", "empty", "line\\nbreak", "line\\\\nbreak"];
  expect(lines(await run("read", { path: listing }))).toEqual(entries);
  expect(lines(await run("read", { path: listing, offset: 1, limit: 2 }))).toEqual(entries.slice(0, 2));
  expect(lines(await run("read", { path: listing, offset: 3, limit: 3 }))).toEqual(entries.slice(2));
  expect(lines(await run("read", { path: listing, offset: 6, limit: 2 }))).toEqual([]);
  expect(lines(await run("read", { path: `${listing}/empty` }))).toEqual([]);

  const expectToolError = async (result: Promise<SandboxToolResult>, subject: RegExp) => {
    await expect(result).rejects.toSatisfy((error: unknown) => error instanceof SandboxToolError && subject.test(error.message));
  };
  const absent = `${root}/missing`;
  await expectToolError(run("read", { path: absent }), /path|missing|exist/i);
  await expectToolError(run("edit", { path: absent, oldString: "hi", newString: "bye" }), /path|missing|exist/i);
  await expectToolError(run("glob", { path: absent, pattern: "*.md" }), /path|directory/i);
  await expectToolError(run("grep", { path: absent, pattern: "hi" }), /path|directory/i);
  await expectToolError(run("grep", { path: draft, pattern: "hi" }), /path|directory/i);

  const nested = `${root}/sub/b.md`;
  const recursive = await run("glob", { path: root, pattern: "**/*.md", limit: 2 });
  expect(lines(recursive).sort()).toEqual([draft, nested]);
  expect(recursive.metadata).toMatchObject({ exitCode: 0, truncated: false });
  expect(lines(await run("glob", { path: root, pattern: "*.md" }))).toEqual([draft]);
  expect(lines(await run("glob", { path: `${root}/sub`, pattern: "*.md" }))).toEqual([nested]);
  expect(lines(await run("glob", { path: root, pattern: "**/*.md", hidden: true })).sort()).toEqual([
    `${root}/.hidden.md`, `${root}/.private/c.md`, draft, nested,
  ]);
  const limitedGlob = await run("glob", { path: root, pattern: "**/*.md", limit: 1 });
  const [match, notice, ...extra] = lines(limitedGlob);
  expect([draft, nested]).toContain(match);
  expect(notice).toMatch(/truncat/i);
  expect(extra).toEqual([]);
  expect(limitedGlob.metadata).toMatchObject({ exitCode: 0, truncated: true });

  const grepInput = { path: root, pattern: "^(HI|ABC)$", include: "*.md", caseSensitive: false };
  const grep = await run("grep", grepInput);
  const matches = [`${draft}:1:hi`, `${nested}:1:abc`];
  expect(lines(grep).sort()).toEqual(matches);
  expect(grep.metadata).toMatchObject({ exitCode: 0, truncated: false });
  const limitedGrep = await run("grep", { ...grepInput, limit: 1 });
  expect(matches).toContain(lines(limitedGrep)[0]);
  expect(lines(limitedGrep).slice(1)).toEqual([expect.stringMatching(/truncat/i)]);
  expect(limitedGrep.metadata).toMatchObject({ exitCode: 0, truncated: true });
  const noMatch = await run("grep", { path: root, pattern: "^unmatched$" });
  expect(lines(noMatch)).toEqual([]);
  expect(noMatch.metadata.truncated).toBe(false);
  await expectToolError(run("grep", { path: root, pattern: "[" }), /pattern|regex|regular expression/i);
  expect(lines(await run("grep", { path: root, pattern: "[", literal: true }))).toEqual([`${draft}:2:[bracket`]);

  const failure = await run("shell", { cwd: root, command: "printf 'before exit'; printf 'fixture stderr' >&2; exit 7" });
  expect(output(failure)).toContain("before exit");
  expect(output(failure)).toContain("fixture stderr");
  expect(failure.metadata).toMatchObject({ sandbox: true, truncated: false, exitCode: 7 });
  const large = await run("shell", { cwd: root, command: `awk 'BEGIN { for (i = 0; i < 20000; i++) printf "é"; print "end of fixture" }'` });
  const truncated = output(large);
  expect(truncated.startsWith("é".repeat(1000))).toBe(true);
  expect(truncated).not.toContain("end of fixture");
  expect(Buffer.byteLength(truncated, "utf8")).toBeLessThanOrEqual(SANDBOX_OUTPUT_BYTES);
  expect(large.metadata).toMatchObject({ sandbox: true, truncated: true, exitCode: 0 });
}

describe.skipIf(process.env.MICROSANDBOX_LIVE !== "1")("sandbox tool parity in pinned microVMs", () => {
  let image: string;

  beforeAll(async () => {
    const { reference, manifestDigest } = sandboxImagePin();
    const sdk = await loadSandboxImageSdk();
    const cached = await sdk.Image.get(reference).catch(() => null);
    expect(cached?.manifestDigest, "Live test requires the pinned image to already be cached; it does not download it").toBe(manifestDigest);
    image = reference;
  });

  test("direct local tool host satisfies the six-tool contract", async () => {
    const provider = createMicrosandboxProvider({ image, network: { egress: "none" } });
    const handle = await provider.create({
      idempotencyKey: `tool-parity-${randomUUID()}`, image: provider.currentImage(),
      labels: {}, env: {}, storage: [], exposePorts: [], ephemeral: true,
    }, { timeoutMs: 120_000 });
    try {
      const host = createSandboxToolHost({ provider, acquire: async () => handle, cwd: workspace });
      expect((await host.execute("shell", { cwd: "/", command: `mkdir -p ${workspace}` })).metadata.exitCode).toBe(0);
      await verifyToolContract(host.execute, workspace);

      const alias = `${workspace}/alias.txt`;
      await host.execute("write", { filePath: alias, content: "before" });
      await host.execute("edit", { filePath: alias, oldString: "before", newString: "after" });
      expect(lines(await host.execute("read", { filePath: alias }))).toEqual(["1: after"]);
      expect(output(await host.execute("shell", { command: "pwd && cat alias.txt" }))).toBe(`${workspace}\nafter`);
      expect(lines(await host.execute("glob", { pattern: "alias.txt" }))).toEqual([alias]);
      expect(lines(await host.execute("grep", { pattern: "^after$" }))).toEqual([`${alias}:1:after`]);
    } finally {
      await provider.destroy(handle, { timeoutMs: 15_000 });
    }
  }, 180_000);

  test("incoming Computer workspace satisfies the six-tool contract", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "sandbox-tool-parity-")));
    const incoming = createIncomingSandbox(computersFixture(root), {
      admit: async () => true,
      provider: async mounts => createMicrosandboxProvider({ image, mounts, network: { egress: "none" } }),
    });
    const signal = new AbortController().signal;
    const workspaceKey = "a".repeat(64);
    try {
      await verifyToolContract(async (tool, input) => {
        const call = computerToolCallSchema.parse({ tool, input });
        return incoming.run(call, [], signal, workspaceKey);
      }, workspace);
    } finally {
      try { await incoming.close(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  }, 180_000);
});
