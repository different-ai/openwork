import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { ExtensionActionContribution } from "./index.js";

type ProcessAction = Pick<ExtensionActionContribution, "extensionId" | "action" | "title" | "description"> & {
  input: z.ZodRawShape;
  output: z.ZodRawShape;
  executable: string;
  argv?: readonly string[];
  cwd: string;
  timeoutMs?: number;
  concurrency?: number;
};

const limit = 60 * 1024;
export class InvalidWorkerInput extends Error {}

function run(
  executable: string, argv: string[], cwd: string, data: string, signal: AbortSignal,
) {
  return new Promise<Buffer>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(executable, argv, {
      cwd, env: { LANG: "C.UTF-8" }, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let ended = false;
    function finish(success: boolean) {
      if (ended) return;
      ended = true;
      signal.removeEventListener("abort", stop);
      if (success) {
        resolve(Buffer.concat(chunks));
        return;
      }
      child.stdin.destroy();
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      reject(new Error("Extension worker did not complete"));
    }
    function stop() { finish(false); }
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.on("close", code => finish(code === 0 && child.stdout.readableEnded && !signal.aborted));
    child.stdout.on("data", (chunk: Buffer) => {
      if (ended) return;
      size += chunk.byteLength;
      if (size > limit) return stop();
      chunks.push(chunk);
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) return stop();
    child.stdin.end(data);
  });
}

/** A trusted executable receives one JSON value over stdin. Callers supply data only. */
export function defineProcessAction(options: ProcessAction): ExtensionActionContribution {
  const { executable, cwd, timeoutMs = 5000, concurrency = 1, extensionId, action, title, description } = options;
  const argv = [...(options.argv ?? [])];
  if (!isAbsolute(executable) || !isAbsolute(cwd) || [executable, cwd, ...argv].some(value => typeof value !== "string" || value.includes("\0"))
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000
    || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error("Invalid extension worker configuration");
  }
  const input = z.strictObject({ ...options.input });
  const output = z.strictObject({ ...options.output });
  const inputSchema = z.toJSONSchema(input, { io: "input" });
  let active = 0;
  return {
    version: 1, extensionId, action, title, description, inputSchema,
    async handle({ args, signal }) {
      signal.throwIfAborted();
      if (active >= concurrency) throw new Error("Extension worker busy");
      const parsed = input.safeParse(args);
      if (!parsed.success) throw new InvalidWorkerInput();
      const data = JSON.stringify(parsed.data) + "\n";
      if (Buffer.byteLength(data) > limit) throw new InvalidWorkerInput();
      active++;
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        const bytes = await run(executable, argv, cwd, data, deadline);
        deadline.throwIfAborted();
        const result = output.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
        return { ok: true, result };
      } finally {
        active--;
      }
    },
  };
}
