import { create } from "zustand";
import { nativeGatewayPinPrefix } from "@openwork/types/extensions";
import type { PersistentTurn } from "@/app/types";

const useChoices = create<Record<string, PersistentTurn>>(() => ({}));

export function rememberGatewayEffort(sessionId?: string, choice?: PersistentTurn) {
  if (!sessionId) return;
  const entries = Object.entries(useChoices.getState()).filter(([id]) => id !== sessionId);
  if (choice?.pin.startsWith(nativeGatewayPinPrefix)) entries.push([sessionId, choice]);
  useChoices.setState(Object.fromEntries(entries.slice(-200)), true);
}

export function useGatewayEffort(sessionId?: string) {
  return useChoices(state => sessionId && Object.hasOwn(state, sessionId) ? state[sessionId] : undefined);
}
