import { readSessionLink, SESSION_LINK_METADATA_KEY } from "@openwork/types/session-link";
import { z } from "zod";

const MAX_DEPTH = 32;
const chatSchema = z.object({
  parentID: z.string().min(1).nullish(),
  fork: z.unknown().optional(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
});
const replySchema = z.object({ instructions: z.string().nullable() });

export async function projectChatIds(sessionID: string, read: (sessionID: string) => Promise<unknown>): Promise<string[]> {
  let id = sessionID;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const chat = chatSchema.safeParse(await read(id).catch(() => undefined)).data;
    if (chat?.parentID && !chat.fork) {
      id = chat.parentID;
      continue;
    }
    const link = chat && !chat.fork ? readSessionLink(chat.metadata?.[SESSION_LINK_METADATA_KEY]) : null;
    return link?.owned ? [id, link.parentID] : [id];
  }
  return [sessionID];
}

export async function projectInstructionsSection(
  sessionID: string,
  read: (sessionID: string) => Promise<unknown>,
  lookup: (sessionIds: string[]) => Promise<unknown>,
): Promise<string | null> {
  const reply = replySchema.safeParse(await lookup(await projectChatIds(sessionID, read)).catch(() => undefined));
  const text = reply.data?.instructions?.trim();
  return text ? `## Project instructions\n\n${text}` : null;
}
