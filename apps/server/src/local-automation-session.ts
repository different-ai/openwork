import { setTimeout as delay } from "node:timers/promises";
import type { LocalAutomationTask } from "./local-automations.js";
import { postV2SessionWrite } from "./opencode-v2-context-bridge.js";
import { createV2ReadAdapter } from "./opencode-v2-read-adapter.js";
import type { ServerConfig } from "./types.js";
import { isRecord } from "./workspace-kv-store.js";

const POLL_MS = 1_000;
const REQUEST_TIMEOUT_MS = 30_000;
const START_WINDOW_MS = 20_000;

function errorText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!isRecord(value)) return null;
  return errorText(value.message) ?? errorText(value.data) ?? errorText(value.error) ?? errorText(value.name);
}

function reply(messages: unknown) {
  if (!Array.isArray(messages)) throw new Error("The chat could not be read.");
  const rows = messages.filter(isRecord);
  const roleOf = (row: Record<string, unknown>) => isRecord(row.info) ? row.info.role : undefined;
  const lastUser = rows.map(roleOf).lastIndexOf("user");
  const answers = rows.slice(lastUser + 1).filter((row) => roleOf(row) === "assistant");
  const info = answers.at(-1)?.info;
  if (!isRecord(info)) return null;
  const text = answers.flatMap((row) => Array.isArray(row.parts) ? row.parts : [])
    .flatMap((part: unknown) => isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim() ? [part.text.trim()] : [])
    .at(-1) ?? null;
  return {
    error: info.error ? errorText(info.error) ?? "The model could not answer." : null,
    finished: isRecord(info.time) && typeof info.time.completed === "number",
    text,
  };
}

export function createLocalAutomationSession(input: {
  config: Pick<ServerConfig, "port" | "token">;
  request: (request: Request) => Promise<Response>;
  usesNativeEngine: () => boolean;
}) {
  const { config } = input;

  return async (task: LocalAutomationTask): Promise<string | null> => {
    const native = input.usesNativeEngine();
    const workspace = `/workspace/${encodeURIComponent(task.workspaceId)}`;
    const sessions = `${workspace}/opencode/session`;

    const call = async (path: string, body: Record<string, unknown> | undefined, signal: AbortSignal): Promise<unknown> => {
      const response = await input.request(new Request(`http://127.0.0.1:${config.port}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
          "x-openwork-task-recovery": "off",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      }));
      const text = await response.text();
      let payload: unknown = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      if (!response.ok) throw new Error(errorText(payload) ?? `The engine answered with an error (${response.status}).`);
      return payload;
    };
    const write = (path: string, body: Record<string, unknown>) => native
      ? postV2SessionWrite(path, body, (target, payload) => call(target, payload, task.signal))
      : call(path, body, task.signal);
    const readRaw = (path: string) => call(path, undefined, task.signal);
    const read = native ? createV2ReadAdapter(readRaw) : readRaw;

    const created = await write(sessions, { title: task.title });
    if (!isRecord(created) || typeof created.id !== "string") throw new Error("The chat for this run could not be created.");
    const sessionId = created.id;
    const session = `${sessions}/${encodeURIComponent(sessionId)}`;
    await task.started(sessionId);

    try {
      await write(`${session}/prompt_async`, {
        parts: [{ type: "text", text: task.instructions }],
        model: { providerID: task.model.providerId, modelID: task.model.modelId },
        ...(task.model.variant ? { variant: task.model.variant } : {}),
      });
      const startedAt = Date.now();
      while (true) {
        await delay(POLL_MS, undefined, { signal: task.signal });
        const statuses = await read(`${sessions}/status`);
        const status = isRecord(statuses) ? statuses[sessionId] : undefined;
        if (isRecord(status) && status.type !== "idle") continue;
        const answer = reply(await read(`${session}/message?limit=100`));
        if (answer?.error) throw new Error(answer.error);
        if (answer?.finished) return answer.text;
        if (Date.now() - startedAt > START_WINDOW_MS) throw new Error("The run finished without an answer.");
      }
    } catch (error) {
      if (task.signal.aborted) {
        const stop = native ? `${workspace}/opencode2/api/session/${encodeURIComponent(sessionId)}/interrupt` : `${session}/abort`;
        await call(stop, {}, AbortSignal.timeout(5_000)).catch(() => undefined);
      }
      throw error;
    }
  };
}
