export const pendingChatSeedEvent = "openwork:pending-chat-seed";

type ChatSeed = { draft: string; agent?: string; sideDraftKey?: string };
let pending: ChatSeed | null = null;

export function setPendingChatSeed(draft: string, agent?: string, sideDraftKey?: string): void {
  pending = { draft, agent, sideDraftKey };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(pendingChatSeedEvent));
  }
}

export function consumePendingChatSeed(sideDraftKey?: string): ChatSeed | null {
  if (pending?.sideDraftKey !== sideDraftKey) return null;
  const seed = pending;
  pending = null;
  return seed;
}
