import { unwrap } from "./opencode";
import type { OpencodeV2Client, UndeliveredInput } from "./opencode-v2-adapter";

export type DurableInboxStop = {
  restore: (items: UndeliveredInput[]) => void;
  onIncomplete?: () => void;
};

export async function interruptDurableInbox(
  client: OpencodeV2Client,
  sessionID: string,
  signal: AbortSignal,
  callbacks: DurableInboxStop,
  stop: () => Promise<void>,
): Promise<string[]> {
  let items: UndeliveredInput[];
  try {
    const listed = await client.listUndeliveredInput(sessionID, { signal });
    items = listed.response.status === 404 ? [] : unwrap(listed);
  } catch {
    signal.throwIfAborted();
    callbacks.onIncomplete?.();
    await stop();
    return [];
  }
  const allIds = [...new Set(items.map(({ id }) => id))];
  const ids = allIds.filter(id => /^msg_[a-zA-Z0-9_-]{1,236}$/.test(id)).slice(0, 50);
  if (ids.length !== allIds.length) callbacks.onIncomplete?.();
  if (ids.length === 0) {
    await stop();
    return [];
  }

  const result = await client.interruptWithInbox(sessionID, ids, { signal });
  const rejectedBody = result.response.status === 400;
  const withdrawn = rejectedBody ? undefined : unwrap(result).withdrawnInboxIds;
  const confirmed = withdrawn ?? [];
  if (withdrawn === undefined) {
    try {
      for (const id of ids) {
        const deleted = await client.cancelUndeliveredInput(sessionID, id, { signal });
        if (deleted.response.status === 404 || deleted.response.status === 409) continue;
        if (deleted.error !== undefined) unwrap(deleted);
        confirmed.push(id);
      }
    } catch {
      callbacks.onIncomplete?.();
    }
  }
  if (confirmed.length) callbacks.restore(items.filter(({ id }) => confirmed.includes(id)));
  if (rejectedBody) await stop();
  return confirmed;
}
