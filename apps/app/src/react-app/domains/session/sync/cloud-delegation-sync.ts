import type { Session, SessionStatus } from "@opencode-ai/sdk/v2/client";

import { unwrap } from "@/app/lib/opencode";
import type { Client } from "@/app/types";

export async function readCloudChildren(
  client: Client,
  parentId: string,
  signal: AbortSignal,
): Promise<{ info: Session; status?: SessionStatus }[]> {
  const [listed, active] = await Promise.all([
    client.session.children({ sessionID: parentId }, { signal }),
    client.session.status({}, { signal }),
  ]);
  return unwrap(listed).map(info => ({ info, status: active.data?.[info.id] }));
}
