import { createHash } from "node:crypto";
import type { NativeDecision } from "@openwork/types/computer-picker";
import { computerBindingChanged } from "./messages.js";

export const nativePromptScope = (bindingId: string, taskId?: string) =>
  createHash("sha256").update(JSON.stringify([bindingId, taskId])).digest("hex");

type Pending = {
  accepted: Promise<NativeDecision | null>;
  applied: Promise<boolean>;
  finish(applied: boolean): void;
  claimed: boolean;
};
const answering = new Map<string, Pending>();

export async function answerNativePrompt(decision: NativeDecision, reply: () => Promise<boolean>) {
  const id = decision.prompt.id;
  if (answering.has(id)) return false;
  const result = Promise.withResolvers<NativeDecision | null>();
  const dispatched = Promise.withResolvers<boolean>();
  const entry: Pending = {
    accepted: result.promise, applied: dispatched.promise, claimed: false,
    finish(applied) {
      if (answering.get(id) !== entry) return;
      answering.delete(id);
      clearTimeout(timeout);
      dispatched.resolve(applied);
    },
  };
  const timeout = setTimeout(() => entry.finish(false), 20_000);
  timeout.unref();
  answering.set(id, entry);
  let accepted = false;
  try {
    accepted = await reply();
  } finally {
    result.resolve(accepted ? decision : null);
    if (!accepted) entry.finish(false);
  }
  return entry.applied;
}

export async function waitForNativeDecision(id: string) {
  await answering.get(id)?.applied;
}

export async function takeNativeDecision(id: string, bindingId: string, taskId?: string) {
  const pending = answering.get(id);
  if (!pending) return;
  if (pending.claimed) throw new Error(computerBindingChanged);
  pending.claimed = true;
  const decision = await pending.accepted;
  if (!decision || answering.get(id) !== pending || decision.prompt.scope !== nativePromptScope(bindingId, taskId)) {
    pending.finish(false);
    throw new Error(computerBindingChanged);
  }
  return {
    apply(save: (value: NativeDecision) => boolean) {
      if (answering.get(id) !== pending || !save(decision)) throw new Error(computerBindingChanged);
      pending.finish(true);
    },
    cancel: () => pending.finish(false),
  };
}
