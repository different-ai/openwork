import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { externalFetch } from "../server-fetch.js";
import {
  nativeChatDeviceIdSchema, nativeChatGrantIdSchema, nativeChatRunInputSchema, nativeChatTargetSchema,
  nativeShellUnavailable, type NativeRunInput, type NativeRunResult, type NativeTarget,
} from "./native-chat.js";
import { runnerCredentialSchema, type RunnerCredential } from "./runner-credential.js";

const path = "/v1/computer-terminals/chat";
const requestTimeoutMs = 3_500;
const pollIntervalMs = 250;
const maxOutputBytes = 32_000;
const maxRunReplyBytes = 256 * 1_024;
const maxTargetListBytes = 1_024 * 1_024;
const grantIdSchema = nativeChatGrantIdSchema.toLowerCase();
const targetsSchema = z.strictObject({
  computers: z.array(nativeChatTargetSchema.extend({ grantId: grantIdSchema })),
}).refine(({ computers }) => new Set(computers.map(({ id }) => id)).size === computers.length);
const replySchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("running") }),
  z.strictObject({ state: z.literal("cancelled") }),
  z.strictObject({
    state: z.literal("done"),
    output: z.string().refine(value => Buffer.byteLength(value, "utf8") <= maxOutputBytes),
    truncated: z.boolean(),
    exitCode: z.int(),
  }),
]);
const disabledSchema = z.object({ error: z.literal("feature_disabled") });

type RunIds = { computerId: string; grantId: string; id: string };
type Post = RunIds & ({ action: "run" } & NativeRunInput | { action: "poll" | "cancel" });
type RunnerSnapshot = { url: string; token: string; assertCurrent(): void };

const unavailable = "OpenWork couldn't check access to native chat on your computers.";
const transientStatuses = new Set([408, 502, 503, 504]);
const runRefusals = new Map([
  [400, "OpenWork rejected the native chat command. Nothing ran."],
  [401, nativeShellUnavailable],
  [403, nativeShellUnavailable],
  [404, nativeShellUnavailable],
  [409, "The native shell is busy with another command. Nothing ran."],
  [410, nativeShellUnavailable],
  [429, "The native shell can't accept another command right now. Nothing ran."],
]);
class NativeChatHttpError extends Error {
  readonly status: number;
  readonly featureOff: boolean;
  constructor(status: number, featureOff = false) {
    super(unavailable);
    this.status = status;
    this.featureOff = featureOff;
  }
}
class NativeChatTransportError extends Error {
  constructor() { super(unavailable); }
}
function isTransient(error: unknown) {
  return error instanceof NativeChatTransportError
    || error instanceof NativeChatHttpError && transientStatuses.has(error.status);
}

async function abortable<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const abort = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => abort.reject(signal.reason));
  try {
    return await Promise.race([abort.promise, work()]);
  } finally {
    listener[Symbol.dispose]();
  }
}

async function readJson(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new Error(unavailable);
  const reader = response.body.getReader();
  const listener = addAbortListener(signal, () => { void reader.cancel().catch(() => {}); });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read().catch(() => { throw new NativeChatTransportError(); });
      signal.throwIfAborted();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > limit) throw new Error(unavailable);
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    listener[Symbol.dispose]();
    reader.releaseLock();
  }
}

export function createNativeChatDen(runnerCredential: () => RunnerCredential | null, fetch: typeof externalFetch) {
  function snapshot(): RunnerSnapshot | null {
    try {
      const runner = runnerCredential();
      if (!runner) return null;
      const { baseUrl, token } = runner;
      const credential = runnerCredentialSchema.parse(runner);
      let changed = false;
      return {
        url: `${credential.baseUrl}${path}`, token,
        assertCurrent() {
          const current = runnerCredential();
          changed ||= current?.baseUrl !== baseUrl || current.token !== token;
          if (changed) throw new Error(unavailable);
        },
      };
    } catch {
      throw new Error(unavailable);
    }
  }

  async function request(runner: RunnerSnapshot, post?: Post, signal?: AbortSignal, onDispatch?: () => void): Promise<unknown> {
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const check = () => {
      requestSignal.throwIfAborted();
      runner.assertCurrent();
    };
    try {
      return await abortable(requestSignal, async () => {
        check();
        let response: Response;
        try {
          onDispatch?.();
          response = await fetch(runner.url, {
            method: post ? "POST" : "GET", redirect: "manual", credentials: "omit", cache: "no-store", signal: requestSignal,
            headers: { Accept: "application/json", Authorization: `Bearer ${runner.token}`, ...(post ? { "Content-Type": "application/json" } : { "X-OpenWork-Native-Jobs": "2" }) },
            ...(post ? { body: JSON.stringify(post) } : {}),
          });
        } catch {
          throw new NativeChatTransportError();
        }
        try {
          check();
          if (response.redirected || response.status === 0 || response.status >= 300 && response.status < 400) throw new Error(unavailable);
          if (!response.ok && response.status !== 404) throw new NativeChatHttpError(response.status);
          const payload = await readJson(response, post ? maxRunReplyBytes : maxTargetListBytes, requestSignal);
          check();
          if (!response.ok) throw new NativeChatHttpError(response.status, disabledSchema.safeParse(payload).success);
          return payload;
        } finally {
          void response.body?.cancel().catch(() => {});
        }
      });
    } catch (error) {
      if (timeout.aborted && !signal?.aborted) throw new NativeChatTransportError();
      throw error;
    }
  }

  return {
    async nativeTargets(): Promise<NativeTarget[]> {
      try {
        const runner = snapshot();
        if (!runner) return [];
        const targets = targetsSchema.parse(await request(runner)).computers;
        runner.assertCurrent();
        return targets;
      } catch (error) {
        if (error instanceof NativeChatHttpError && error.featureOff) return [];
        throw new Error(unavailable);
      }
    },

    async runNative(computerId: string, grantId: string, input: NativeRunInput, signal: AbortSignal): Promise<NativeRunResult> {
      const parsed = nativeChatRunInputSchema.safeParse(input);
      const computer = nativeChatDeviceIdSchema.safeParse(computerId);
      const grant = grantIdSchema.safeParse(grantId);
      if (!parsed.success || !computer.success || !grant.success) {
        throw new Error("The native chat command was invalid. Nothing ran.");
      }
      if (signal.aborted) throw new Error("The native chat command was cancelled before it ran.");
      const runner = snapshot();
      if (!runner) throw new Error(nativeShellUnavailable);

      const ids = { computerId: computer.data, grantId: grant.data, id: randomUUID() };
      const deadline = parsed.data.timeoutMs === 2_147_483_647 ? new AbortController().signal : AbortSignal.timeout(parsed.data.timeoutMs);
      const runSignal = AbortSignal.any([signal, deadline]);
      let dispatched = false;
      let acknowledged = false;
      let reply: z.infer<typeof replySchema>;
      try {
        reply = replySchema.parse(await request(runner, { ...ids, action: "run", ...parsed.data }, runSignal, () => { dispatched = true; }));
        acknowledged = true;
        let canRetryPoll = true;
        while (reply.state === "running") {
          await sleep(pollIntervalMs, undefined, { signal: runSignal });
          try {
            reply = replySchema.parse(await request(runner, { ...ids, action: "poll" }, runSignal));
            canRetryPoll = true;
          } catch (error) {
            if (!canRetryPoll || runSignal.aborted || !isTransient(error)) throw error;
            canRetryPoll = false;
          }
        }
        runSignal.throwIfAborted();
        runner.assertCurrent();
      } catch (error) {
        if (!acknowledged && error instanceof NativeChatHttpError) {
          const refusal = error.featureOff ? "Native chat on other computers is turned off. Nothing ran." : runRefusals.get(error.status);
          if (refusal) throw new Error(refusal);
        }
        const reason = signal.aborted ? "The native chat command was interrupted." : deadline.aborted
          ? "The native chat command timed out." : "OpenWork lost contact with the native chat command.";
        if (!dispatched) throw new Error(`${reason} Nothing ran.`);
        const cancellation = await request(runner, { ...ids, action: "cancel" })
          .then(payload => {
            runner.assertCurrent();
            return replySchema.parse(payload).state;
          })
          .catch(() => undefined);
        const outcome = cancellation === "done" ? "The command had already finished." : cancellation === "cancelled"
          ? "A stop was requested." : "OpenWork couldn't confirm that it stopped.";
        throw new Error(`${reason} ${outcome}`);
      }
      if (reply.state === "cancelled") throw new Error("The native chat command was cancelled or expired.");
      return { output: reply.output, truncated: reply.truncated, exitCode: reply.exitCode, ...(reply.truncated && { logId: ids.id }) };
    },
  };
}
