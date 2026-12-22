import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { askArgs, askFormArgs } from "./opencode-plugins/openwork-agent-questions.js";
import { loopbackFetch } from "./server-fetch.js";

type EngineConnection = { url: string; username: string; password: string };
type Question = z.infer<typeof askArgs>["questions"][number];

const OPEN_FOR_MS = 24 * 60 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const DELIVERY_ATTEMPTS = 3;
const createdForm = z.object({ data: z.object({ id: z.string() }) });
const settledForm = z.object({
  type: z.enum(["form.replied", "form.cancelled"]),
  data: z.object({ id: z.string(), answer: z.record(z.string(), z.unknown()).optional() }),
});

const deletedSession = z.object({
  type: z.literal("session.deleted"),
  data: z.object({ sessionID: z.string() }),
});

async function deliverAnswer(url: URL, authorization: string, id: string, text: string, signal: AbortSignal) {
  const body = JSON.stringify({ id, text, delivery: "steer" });
  for (let attempt = 1; attempt <= DELIVERY_ATTEMPTS; attempt++) {
    signal.throwIfAborted();
    const response = await loopbackFetch(url, {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]), body,
    }).catch(() => null);
    void response?.body?.cancel().catch(() => {});
    if (response?.ok) return;
    if (attempt < DELIVERY_ATTEMPTS) await delay(attempt * 100, undefined, { signal });
  }
  throw new Error("The chat did not accept the answer.");
}

export function answerText(questions: readonly Question[], answer: Record<string, unknown>): string {
  return questions.map((question, index) => {
    const value = answer[`q${index}`];
    const given = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string" && item.trim() !== "");
    return `Answer to your question “${question.question}”: ${given.length > 0 ? given.join(", ") : "(no answer)"}`;
  }).join("\n");
}

export async function askWithoutWaiting(
  engine: EngineConnection,
  input: { directory: string; sessionId: string; questions: readonly Question[]; form?: z.infer<typeof askFormArgs> },
  call: AbortSignal,
  lifetime: AbortSignal,
  expiry = AbortSignal.timeout(OPEN_FOR_MS),
): Promise<{ id: string; settled: Promise<void> }> {
  const location = `location[directory]=${encodeURIComponent(input.directory)}`;
  const authorization = `Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}`;
  const session = `/api/session/${encodeURIComponent(input.sessionId)}`;
  const token = randomUUID();
  const id = `frm_${token}`;
  const watching = new AbortController();
  let needsCancel = false;
  const stop = async () => {
    watching.abort();
    if (!needsCancel) return;
    needsCancel = false;
    try {
      const response = await loopbackFetch(new URL(`${session}/form/${encodeURIComponent(id)}?${location}`, engine.url), {
        method: "DELETE", headers: { authorization }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      void response.body?.cancel().catch(() => {});
      if (!response.ok && response.status !== 404 && response.status !== 409) throw new Error(`Cancel returned ${response.status}`);
    } catch (error) {
      console.warn("[background-questions] Could not cancel an undeliverable question:", error);
    }
  };
  const open = AbortSignal.any([lifetime, watching.signal, expiry]);
  const abortConnecting = () => watching.abort();
  call.throwIfAborted();
  call.addEventListener("abort", abortConnecting, { once: true });
  try {
    const events = await loopbackFetch(new URL(`/api/event?${location}`, engine.url), { headers: { authorization, accept: "text/event-stream" }, signal: open });
    call.removeEventListener("abort", abortConnecting);
    if (!events.ok || !events.body) {
      void events.body?.cancel().catch(() => {});
      throw new Error("OpenWork could not ask the person, so nothing was asked.");
    }
    open.throwIfAborted();
    const reader = events.body.pipeThrough(new TextDecoderStream(), { signal: open }).getReader();
    needsCancel = true;
    const finishCreate = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await loopbackFetch(new URL(`${session}/form?${location}`, engine.url), {
      method: "POST", headers: { authorization, "content-type": "application/json", connection: "close" }, signal: finishCreate,
      body: JSON.stringify({
        id, title: input.questions[0]?.header ?? "Question",
        metadata: { kind: "question", background: true, ...(input.form ? { form: input.form } : {}) },
        fields: input.questions.map((question, index) => ({
          key: `q${index}`, type: question.multiple ? "multiselect" : "string", title: question.header, description: question.question,
          options: (question.options ?? []).map(option => ({ value: option.label, label: option.label, ...(option.description ? { description: option.description } : {}) })),
          custom: true,
        })),
      }),
    });
    const created = createdForm.safeParse(await response.json().catch(() => null));
    if (!response.ok || !created.success || created.data.data.id !== id) throw new Error("OpenWork could not ask the person, so nothing was asked.");
    open.throwIfAborted();
    const settled = (async () => {
      let buffered = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        const frames = (buffered + chunk.value).split(/\r?\n\r?\n/);
        buffered = frames.pop() ?? "";
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
          let event: unknown;
          try { event = JSON.parse(data); } catch { continue; }
          const deleted = deletedSession.safeParse(event);
          if (deleted.success && deleted.data.data.sessionID === input.sessionId) return;
          const settled = settledForm.safeParse(event);
          if (!settled.success || settled.data.data.id !== id) continue;
          needsCancel = false;
          if (settled.data.type === "form.replied") {
            const text = answerText(input.questions, settled.data.data.answer ?? {});
            await deliverAnswer(new URL(`${session}/prompt?${location}`, engine.url), authorization, `msg_${token}`, text, lifetime).catch(() => {
              console.warn("[background-questions] Could not deliver the answer to the chat.");
            });
          }
          return;
        }
      }
    })().catch(() => {}).finally(stop);
    return { id, settled };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    call.removeEventListener("abort", abortConnecting);
  }
}
