import type { Part, Session, SessionStatus } from "@opencode-ai/sdk/v2/client";

import { unwrap } from "@/app/lib/opencode";
import { readSubagentNotice, SUBAGENT_NOTICE_KEY } from "@/app/lib/subagent-notices";
import type { Client } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";

export function observeCloudDelegationOutcome(workspaceId: string, part: Part) {
  if (part.type !== "text") return;
  const notice = readSubagentNotice(part.metadata?.[SUBAGENT_NOTICE_KEY]);
  if (!notice || notice.linkedSession || notice.childSessionId === part.sessionID) return;
  useSessionActivityStore.getState().setDelegationOutcome(workspaceId, notice.childSessionId, notice.outcome);
}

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
