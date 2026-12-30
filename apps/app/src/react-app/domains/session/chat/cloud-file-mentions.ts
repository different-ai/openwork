import type { UIMessage } from "ai";
import { cloudChatFilePathSchema } from "@openwork/types/den/remote-sessions";

export function cloudAttachmentNames(sessionId: string, messages: readonly UIMessage[]) {
  const names = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const prefix = `openwork-cloud-file:${sessionId}/${message.id}/`;
    for (const part of message.parts) {
      if (part.type !== "file" || !part.filename || !part.url.startsWith(prefix)) continue;
      if (cloudChatFilePathSchema.safeParse(part.filename).success) names.add(part.filename);
    }
  }
  return [...names];
}

export async function searchCloudFiles(query: string, attachments: readonly string[],
  list?: () => Promise<readonly { kind: string; path: string }[]>) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches = attachments.filter(name => name.toLowerCase().includes(needle));
  const entries = await list?.().catch(() => []);
  for (const entry of entries ?? []) {
    const path = "/shared/" + entry.path;
    if (entry.kind === "file" && path.toLowerCase().includes(needle) && cloudChatFilePathSchema.safeParse(entry.path).success) {
      matches.push(path);
    }
    if (matches.length >= 50) break;
  }
  return matches.slice(0, 50);
}
