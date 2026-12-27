import type { SandboxHandle, SandboxProvider } from "./index.js";
import { z } from "zod";
import { directoryCommand } from "./tool-directory.js";
import { searchCommand } from "./tool-search.js";
import { backgroundHelp, backgroundProbe, backgroundShellCommand, shellQuote } from "./shell.js";

export const SANDBOX_TOOL_NAMES: readonly ["shell", "read", "write", "edit", "glob", "grep"] = ["shell", "read", "write", "edit", "glob", "grep"];
export type SandboxToolName = typeof SANDBOX_TOOL_NAMES[number];
const MAX_INPUT_BYTES = 128_000;
const MAX_FILE_BYTES = 128_000;
export const SANDBOX_OUTPUT_BYTES = 32_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function sandboxGuestPath(value: string): string {
  if (!value.startsWith("/") || value.includes("\\") || /[\u0000-\u001f\u007f]/u.test(value)
    || value.length > 1024 || value.split("/").some(part => part === "." || part === "..")
    || (value !== "/" && (value.includes("//") || value.endsWith("/")))) {
    throw new Error("Use a canonical absolute guest path without dot segments, backslashes or control characters.");
  }
  return value;
}
const path = z.string().min(1).max(1024).refine(value => {
  try { sandboxGuestPath(value); return true; } catch { return false; }
}, "Expected a canonical absolute guest path");
const text = z.string().max(32_000);
const timeout = z.number().int().min(1).max(120_000).optional();
const filePath = { path: path.optional(), filePath: path.optional() };
function validateFilePath(value: { path?: string; filePath?: string }, context: z.RefinementCtx) {
  if (!value.path && !value.filePath) context.addIssue({ code: "custom", message: "Provide path or filePath." });
  if (value.path && value.filePath && value.path !== value.filePath) context.addIssue({ code: "custom", message: "path and filePath must agree." });
}

const resultLimit = z.number().int().min(1).max(2000).optional();
const searchFields = { path: path.optional(), pattern: text.min(1), limit: resultLimit };
const DEFAULT_SEARCH_LIMIT = 100;

export const sandboxToolSchemas = {
  shell: z.object({ command: text.min(1), cwd: path.optional(), timeoutMs: timeout, background: z.boolean().optional() }).strict(),
  read: z.object({ ...filePath, offset: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(), limit: resultLimit }).strict().superRefine(validateFilePath),
  write: z.object({ ...filePath, content: text }).strict().superRefine(validateFilePath),
  edit: z.object({ ...filePath, oldString: text.min(1), newString: text, replaceAll: z.boolean().optional() }).strict().superRefine(validateFilePath),
  glob: z.object({ ...searchFields, hidden: z.boolean().optional() }).strict(),
  grep: z.object({ ...searchFields, literal: z.boolean().optional(), include: z.string().max(1024).optional(), caseSensitive: z.boolean().optional() }).strict(),
};
export const computerToolSchemas = sandboxToolSchemas;
export const sandboxToolDescriptions: Record<SandboxToolName, string> = {
  shell: `Run a POSIX sh command inside the Linux sandbox, never the host. cwd is an absolute guest path and defaults to the sandbox working directory. Output is bounded; timeout does not prove a process was killed. ${backgroundHelp}`,
  read: "Read a UTF-8 guest file (maximum 128 KB) or list a guest directory, with 1-based offset and limit. Use an absolute guest path in path or filePath.",
  write: "Write UTF-8 content to an absolute guest path in path or filePath. Creates missing parent directories. Does not write host files.",
  edit: "Exactly replace oldString in a UTF-8 guest file at path or filePath. Rejects ambiguous matches unless replaceAll is true. Not atomic against changes by other guest processes.",
  glob: "Find guest files matching a relative glob below path (default: sandbox working directory). Set hidden to include hidden files. Returns up to limit matches (default 100).",
  grep: "Search UTF-8 guest files below path (default: sandbox working directory). Uses extended regular expressions unless literal is true. Set caseSensitive to false to ignore case; include is a basename glob. Returns up to limit matches (default 100).",
};
export type SandboxToolCall = { sessionID: string; signal: AbortSignal; id?: string; messageID?: string; agent?: string };
export type SandboxToolResult = { content: { type: "text"; text: string }[]; metadata: { sandbox: true; truncated: boolean; exitCode?: number } };
export type SandboxToolHostDependencies = {
  provider: SandboxProvider;
  acquire(): Promise<SandboxHandle>;
  cwd: string;
  onJobFinished?(): Promise<void>;
};

async function keepGuestActiveUntilJobEnds({ provider, onJobFinished }: SandboxToolHostDependencies, handle: SandboxHandle, command: string) {
  const run = provider.blocks?.run;
  if (!run) return;
  let failures = 0;
  for (let interval = 5_000; ; interval = 30_000) {
    await new Promise<void>(resolve => setTimeout(resolve, interval).unref());
    try {
      if ((await provider.inspect(handle)).state !== "running") return;
      const probe = await run(handle, { command, shell: "sh", timeoutMs: 10_000 });
      if (probe.exitCode !== 0) break;
      await provider.blocks?.activity?.(handle, { timeoutMs: 10_000 });
      failures = 0;
    } catch {
      if (++failures >= 3) return;
    }
  }
  await onJobFinished?.();
}

export class SandboxToolError extends Error {}

function bounded(output: string, exitCode?: number, hasMoreMatches = false): SandboxToolResult {
  const bytes = encoder.encode(output);
  const exceedsByteLimit = bytes.byteLength > SANDBOX_OUTPUT_BYTES;
  const value = exceedsByteLimit ? new TextDecoder().decode(bytes.subarray(0, SANDBOX_OUTPUT_BYTES - 64)) + "\n[Sandbox output truncated]" : output;
  return { content: [{ type: "text", text: value }], metadata: { sandbox: true, truncated: exceedsByteLimit || hasMoreMatches, ...(exitCode === undefined ? {} : { exitCode }) } };
}
function boundedSearch(output: string, exitCode: number, limit: number): SandboxToolResult {
  const lines = output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length <= limit) return bounded(output, exitCode);
  return bounded(`${lines.slice(0, limit).join("\n")}\n[Search output truncated: more than ${limit} matches]`, exitCode, true);
}
function selectedPath(input: { path?: string; filePath?: string }): string {
  const value = input.path ?? input.filePath;
  if (!value) throw new Error("Provide path or filePath.");
  return sandboxGuestPath(value);
}

export function createSandboxToolHost(dependencies: SandboxToolHostDependencies) {
  const { provider } = dependencies;
  const cwd = sandboxGuestPath(dependencies.cwd);
  return {
    async execute(toolName: string, input: unknown, call: SandboxToolCall = { sessionID: "", signal: new AbortController().signal }): Promise<SandboxToolResult> {
      const name = z.enum(SANDBOX_TOOL_NAMES).parse(toolName);
      call.signal.throwIfAborted();
      const serialized = JSON.stringify(input);
      if (!serialized || encoder.encode(serialized).byteLength > MAX_INPUT_BYTES) throw new Error("Sandbox tool input is too large.");
      const parsed = sandboxToolSchemas[name].parse(input);
      const run = provider.blocks?.run;
      const files = provider.blocks?.files;
      const needsRun = name === "shell" || name === "glob" || name === "grep";
      if (needsRun ? !run : !files) throw new SandboxToolError(`The sandbox can't ${needsRun ? "run commands" : "open files"} right now. Nothing ran on this computer.`);
      const handle = await dependencies.acquire();
      call.signal.throwIfAborted();
      if (handle.ref.providerId !== provider.id || handle.state !== "running") throw new Error("Sandbox handle must be running and belong to the configured provider.");
      const opts = { timeoutMs: 30_000 };
      const statPath = async (guestPath: string) => {
        if (!files) throw new Error("Sandbox files unavailable.");
        return files.stat(handle, guestPath, opts);
      };
      const read = async (guestPath: string, stat: Awaited<ReturnType<typeof statPath>>) => {
        if (!files) throw new Error("Sandbox files unavailable.");
        if (!stat) throw new SandboxToolError("That path does not exist on this computer.");
        if (stat.kind !== "file") throw new SandboxToolError("That path is a directory, not a file.");
        if (stat.size > MAX_FILE_BYTES) throw new SandboxToolError("Guest file exceeds the 128 KB read/edit limit.");
        const bytes = await files.read(handle, guestPath, opts);
        if (bytes.byteLength > MAX_FILE_BYTES) throw new SandboxToolError("Guest file exceeds the 128 KB read/edit limit.");
        if (bytes.includes(0)) throw new SandboxToolError("Guest file is binary; only UTF-8 text is supported.");
        try { return decoder.decode(bytes); }
        catch { throw new SandboxToolError("Guest file is not valid UTF-8 text."); }
      };
      const write = async (guestPath: string, content: string) => {
        if (!files) throw new Error("Sandbox files unavailable.");
        const bytes = encoder.encode(content);
        if (bytes.byteLength > MAX_FILE_BYTES) throw new SandboxToolError("Edited guest file exceeds the 128 KB limit.");
        call.signal.throwIfAborted();
        await files.write(handle, guestPath, bytes, opts);
      };
      const makeParent = async (guestPath: string) => {
        const parent = guestPath.slice(0, guestPath.lastIndexOf("/"));
        if (!run || !parent || await statPath(parent)) return false;
        const made = await run(handle, { command: `mkdir -p -- ${shellQuote(parent)}`, shell: "sh", cwd: "/", ...opts });
        if (made.exitCode !== 0) throw new SandboxToolError(`Could not create the folder ${parent} on this computer. Nothing was written.`);
        return true;
      };
      let result: SandboxToolResult;
      if (name === "shell") {
        const args = sandboxToolSchemas.shell.parse(parsed);
        if (!run) throw new Error("Sandbox run unavailable.");
        const command = args.background ? backgroundShellCommand(args.command) : args.command;
        const completed = await run(handle, { command, shell: "sh", cwd: args.cwd ?? cwd, timeoutMs: args.timeoutMs ?? opts.timeoutMs });
        const probe = completed.exitCode === 0 && backgroundProbe(command, completed.stdout);
        if (probe) void keepGuestActiveUntilJobEnds(dependencies, handle, probe).catch(() => undefined);
        result = bounded(`${completed.stdout}${completed.stderr ? `\n[stderr]\n${completed.stderr}` : ""}`, completed.exitCode);
      } else if (name === "read") {
        const args = sandboxToolSchemas.read.parse(parsed);
        const guestPath = selectedPath(args);
        const stat = await statPath(guestPath);
        if (stat?.kind === "directory") {
          if (!run) throw new SandboxToolError("This computer cannot list directories.");
          const command = directoryCommand(guestPath, args.offset ?? 1, args.limit ?? 2000);
          const completed = await run(handle, { command, shell: "sh", cwd: "/", ...opts });
          if (completed.exitCode !== 0 || completed.stderr) throw new SandboxToolError("Could not list that directory on this computer.");
          call.signal.throwIfAborted();
          return bounded(completed.stdout);
        }
        const content = await read(guestPath, stat);
        const lines = content.split("\n");
        const start = (args.offset ?? 1) - 1;
        const end = Math.min(lines.length, start + (args.limit ?? 2000));
        result = bounded(lines.slice(start, end).map((line, index) => `${start + index + 1}: ${line}`).join("\n") + (end < lines.length ? "\n[More guest lines available; use offset]" : ""));
      } else if (name === "write") {
        const args = sandboxToolSchemas.write.parse(parsed);
        const guestPath = selectedPath(args);
        try { await write(guestPath, args.content); } catch (error) {
          if (call.signal.aborted || !await makeParent(guestPath)) throw error;
          await write(guestPath, args.content);
        }
        result = bounded("Guest file written.");
      } else if (name === "edit") {
        const args = sandboxToolSchemas.edit.parse(parsed);
        if (args.oldString === args.newString) throw new SandboxToolError("oldString and newString must differ.");
        const guestPath = selectedPath(args);
        const content = await read(guestPath, await statPath(guestPath));
        const parts = content.split(args.oldString);
        const matches = parts.length - 1;
        if (!matches) throw new SandboxToolError("oldString was not found in the guest file.");
        if (matches > 1 && !args.replaceAll) throw new SandboxToolError("oldString is ambiguous; provide more context or replaceAll.");
        await write(guestPath, parts.join(args.newString));
        result = bounded(`Replaced ${matches} occurrence${matches === 1 ? "" : "s"} in the guest file.`);
      } else {
        if (!run) throw new Error("Sandbox run unavailable.");
        const args = name === "glob" ? sandboxToolSchemas.glob.parse(parsed) : sandboxToolSchemas.grep.parse(parsed);
        if (name === "glob") {
          if (args.pattern.startsWith("/") || args.pattern.split("/").some(part => part === ".." || part === ".") || /[\u0000-\u001f\u007f]/u.test(args.pattern)) throw new SandboxToolError("Use a relative guest glob without dot segments or control characters.");
        } else {
          const include = "include" in args ? args.include : undefined;
          if (/[\u0000\r\n]/u.test(args.pattern) || (include && /[\u0000\r\n/]/u.test(include))) throw new SandboxToolError("grep expects a single-line pattern and a basename include glob.");
        }
        const limit = args.limit ?? DEFAULT_SEARCH_LIMIT;
        const command = searchCommand(name, { ...args, path: args.path ?? cwd, limit });
        const completed = await run(handle, { command, shell: "sh", cwd: "/", ...opts });
        if (completed.exitCode !== 0 || completed.stderr) {
          if (name === "grep" && completed.exitCode === 4) throw new SandboxToolError("Could not use that grep pattern. Check the regular expression or set literal to true.");
          if (completed.exitCode === 2) throw new SandboxToolError("Search path is not a directory on this computer.");
          throw new SandboxToolError("Could not complete the search on this computer.");
        }
        result = boundedSearch(completed.stdout, completed.exitCode, limit);
      }
      call.signal.throwIfAborted();
      return result;
    },
  };
}
