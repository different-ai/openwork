export const pendingChatSeedEvent = "openwork:pending-chat-seed";

type ChatSeed = { draft: string; agent?: string };
let pending: ChatSeed | null = null;

export function setPendingChatSeed(draft: string, agent?: string): void {
  pending = { draft, agent };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(pendingChatSeedEvent));
  }
}

export function consumePendingChatSeed(): ChatSeed | null {
  const seed = pending;
  pending = null;
  return seed;
}
