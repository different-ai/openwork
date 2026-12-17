import { correction, failure, record } from "@openwork/agent-rules/instructions/title-recovery";

const HEADER = "x-openwork-title-attempt";
const DEADLINE_MS = 60_000;
const MAX_ERROR_BYTES = 16_384;

type Diagnostic = {
  sessionID: string;
  providerID: string;
  modelID: string;
  outcome: string;
  recoveryAttempt: number;
  status?: number;
  parameter?: string;
};
type Attempt = {
  diagnostic: Diagnostic;
  report: (diagnostic: Diagnostic) => void;
  timer: ReturnType<typeof setTimeout>;
  retried: boolean;
};
const attempts = new Map<string, Attempt>();
let installed = false;

function report(attempt: Attempt, outcome: string, status?: number, parameter?: string) {
  attempt.diagnostic = {
    ...attempt.diagnostic, outcome, recoveryAttempt: attempt.retried ? 2 : 1,
    ...(status === undefined ? {} : { status }),
    ...(parameter === undefined ? {} : { parameter }),
  };
  attempt.report(attempt.diagnostic);
}

function finish(id: string) {
  const attempt = attempts.get(id);
  if (attempt) clearTimeout(attempt.timer);
  attempts.delete(id);
}

async function errorBody(response: Response): Promise<unknown> {
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  let size = 0;
  let text = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_ERROR_BYTES) return null;
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    try { return JSON.parse(text); } catch { return text; }
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function install() {
  if (installed) return;
  installed = true;
  const base = globalThis.fetch;
  const patched = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const id = headers.get(HEADER);
    if (!id) return base(input, init);
    if (!/^AWS4-HMAC-SHA256\s/i.test(headers.get("authorization") ?? "")) headers.delete(HEADER);
    const externalSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const options = { ...init, headers, signal: externalSignal ? AbortSignal.any([externalSignal, deadline]) : deadline };
    const attempt = attempts.get(id);
    if (!attempt) return base(input, options);
    try {
      const response = await base(input, options);
      if (!response.ok) {
        const value = response.status === 400 || response.status === 403 ? await errorBody(response) : null;
        report(attempt, failure(response.status, value), response.status);
        if (!attempt.retried && response.status === 400 && typeof init?.body === "string") {
          const recovered = correction(init.body, value);
          if (recovered && attempts.get(id) === attempt && !options.signal.aborted) {
            attempt.retried = true;
            report(attempt, "retrying_parameter", response.status, recovered.parameter);
            void response.body?.cancel().catch(() => undefined);
            const retryHeaders = new Headers(headers);
            retryHeaders.delete("content-length");
            const retry = await base(input, { ...options, headers: retryHeaders, body: recovered.body });
            const retryError = retry.status === 403 ? await errorBody(retry) : null;
            report(attempt, retry.ok ? "accepted_after_recovery" : failure(retry.status, retryError), retry.status);
            return retry;
          }
        }
      } else report(attempt, "accepted", response.status);
      return response;
    } catch (error) {
      report(attempt, externalSignal?.aborted ? "cancelled" : deadline.aborted ? "timed_out" : "transport_failed");
      throw error;
    }
  };
  globalThis.fetch = Object.assign(patched, base);
}

export const OpenWorkTitleRecovery = async (input: {
  client: { app: { log: (input: { body: {
    service: string; level: "info" | "warn"; message: string; extra: Diagnostic;
  } }) => Promise<unknown> } };
}) => {
  install();
  const owned = new Set<string>();
  const emit = (diagnostic: Diagnostic) => {
    const level = ["started", "accepted", "accepted_after_recovery", "title_available"].includes(diagnostic.outcome)
      ? "info" : "warn";
    void input.client.app.log({ body: {
      service: "openwork.title", level, message: "Automatic title generation", extra: diagnostic,
    } }).catch(() => undefined);
  };
  return {
    "chat.headers": async (request: {
      sessionID: string; agent: string; model: { id: string; providerID: string };
    }, output: { headers: Record<string, string> }) => {
      if (request.agent !== "title") return;
      const id = crypto.randomUUID();
      const diagnostic = {
        sessionID: request.sessionID, providerID: request.model.providerID,
        modelID: request.model.id, outcome: "started", recoveryAttempt: 1,
      };
      if (attempts.size >= 512) {
        emit({ ...diagnostic, outcome: "tracking_capacity_reached" });
        return;
      }
      const timer = setTimeout(() => {
        const attempt = attempts.get(id);
        if (attempt && ["started", "accepted", "accepted_after_recovery"].includes(attempt.diagnostic.outcome)) {
          report(attempt, "title_unconfirmed");
        }
        finish(id);
        owned.delete(id);
      }, DEADLINE_MS);
      timer.unref?.();
      attempts.set(id, { diagnostic, report: emit, timer, retried: false });
      owned.add(id);
      output.headers[HEADER] = id;
      emit(diagnostic);
    },
    event: async ({ event }: { event: { type: string; properties?: unknown } }) => {
      if (event.type !== "session.updated" || !record(event.properties) || !record(event.properties.info)) return;
      const info = event.properties.info;
      if (typeof info.title !== "string" || !info.title.trim() || info.title.startsWith("New session - ")) return;
      for (const id of owned) {
        const attempt = attempts.get(id);
        if (!attempt || attempt.diagnostic.sessionID !== info.id) continue;
        report(attempt, "title_available");
        finish(id);
        owned.delete(id);
      }
    },
    dispose: async () => {
      for (const id of owned) finish(id);
      owned.clear();
    },
  };
};
