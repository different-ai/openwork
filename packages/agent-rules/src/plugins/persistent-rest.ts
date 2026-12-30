import { behaviorWakeAt } from "@openwork/types/model-behavior";
import { denied, type ActiveTurn } from "./persistent-lease.js";
import { record } from "./persistent-turn-wire.js";

const restName = "openwork_rest";

type Call = { sessionID: string; signal: AbortSignal; codemode?: boolean; automation?: unknown };
type Tool = {
  name: string;
  description: string;
  options: { codemode: false };
  input: Record<string, unknown>;
  execute(input: unknown, call: Call): Promise<{ content: string }>;
};

export type RestEditor = { get(id: string): unknown; add(tool: Tool): void };
export type RestDecision = (input: { sessionID: string; turnID: string; messageID: string }) => "finish" | "continue";
export type WakeSignal = { sessionID: string; turnID: string; variant: string; messageID: string };
type Wait = { queued?: string; delivered?: boolean; checking?: boolean; wake?: (messageID: string) => void };

export function hostRest(active: Map<string, ActiveTurn>, decide?: RestDecision) {
  const waits = new WeakMap<ActiveTurn, Wait>();

  function wake(turn: ActiveTurn, messageID: string) {
    const wait = waits.get(turn) ?? {};
    if (wait.queued || turn.signal.aborted) return;
    wait.queued = messageID;
    waits.set(turn, wait);
    wait.wake?.(messageID);
  }

  async function wakeCurrent({ sessionID, turnID, variant, messageID }: WakeSignal) {
    const turn = active.get(sessionID);
    if (!turn || turn.signal.aborted || turn.messageID !== turnID || turn.route.variant !== variant ||
        !messageID || messageID === turnID) return false;
    const wait = waits.get(turn);
    if (!wait?.wake || wait.queued || wait.checking) return false;
    const current = wait.wake;
    wait.checking = true;
    try {
      if (!await turn.permitted() || active.get(sessionID) !== turn || turn.signal.aborted ||
          wait.wake !== current || wait.queued) return false;
      wake(turn, messageID);
      return true;
    } finally {
      wait.checking = false;
    }
  }

  async function execute(input: unknown, call: Call) {
    const turn = active.get(call.sessionID);
    const seconds = record(input) ? input.seconds : undefined;
    if (!turn || turn.route.plan || call.codemode || call.automation || turn.signal.aborted || call.signal.aborted) throw denied();
    const status = turn.turn.status();
    const wait = waits.get(turn) ?? {};
    if (wait.wake || wait.delivered || (status.state !== "active" && status.state !== "waiting") ||
        typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86_400 ||
        !status.deadline || Date.now() + seconds * 1000 >= status.deadline) {
      throw new Error("Use one rest at a time and finish before the Persistent deadline.");
    }
    const now = Date.now();
    const event = { type: "provider.rest", wakeAt: now + seconds * 1000 };
    const wakeAt = turn.route.scheduled ? behaviorWakeAt(turn.route.scheduled, event) : event.wakeAt;
    if (!wakeAt || wakeAt >= status.deadline || wakeAt <= now) throw denied();
    waits.set(turn, wait);
    const signal = AbortSignal.any([call.signal, turn.signal]);
    const result = await new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => settle(), wakeAt - now);
      function abort() {
        clearTimeout(timer);
        wait.wake = undefined;
        reject(new DOMException("Rest interrupted.", "AbortError"));
      }
      function settle(messageID?: string) {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        wait.wake = undefined;
        resolve(messageID);
      }
      signal.addEventListener("abort", abort, { once: true });
      wait.wake = settle;
      if (wait.queued) settle(wait.queued);
    });
    signal.throwIfAborted();
    if (!result) return { content: "Rest finished." };
    wait.delivered = true;
    const decision = decide?.({ sessionID: call.sessionID, turnID: turn.messageID, messageID: result });
    return { content: decision === "continue"
      ? "A message is queued for the next turn. Continue the current task."
      : "A message is queued for the next turn. Finish this turn promptly." };
  }

  function install(editor: RestEditor) {
    if (editor.get(restName)) throw new Error("The Persistent rest tool name is already registered.");
    editor.add({
      name: restName,
      description: "Wait without inference when the task requires a delay. A queued user message wakes the wait early.",
      options: { codemode: false },
      input: {
        type: "object", properties: { seconds: { type: "integer", minimum: 1, maximum: 86_400 } },
        required: ["seconds"], additionalProperties: false,
      },
      execute,
    });
  }

  function hide(event: { tools: Record<string, unknown> }) {
    delete event.tools[restName];
  }
  return { install, hide, wake, wakeCurrent };
}
