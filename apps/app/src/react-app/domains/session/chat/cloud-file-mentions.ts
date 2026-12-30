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
