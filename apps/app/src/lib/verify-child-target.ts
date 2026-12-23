import type { UIMessage } from "ai";
import { agentInventory } from "./agent-inventory";
import { taskChildSessionId } from "./build-in-tools";
import { t } from "@/i18n";

export async function verifyChildTarget(
  parentId: string,
  childId: string,
  messages: UIMessage[],
  records: Parameters<typeof agentInventory>[2],
  readSession: (id: string) => Promise<{ parentID?: string | null }>,
) {
  if (!agentInventory(parentId, messages, records).some(part => taskChildSessionId(part) === childId)) {
    throw new Error(t("app.this_agent_is_no_longer_associated_with"));
  }
  const visited = new Set<string>();
  let ancestor = (await readSession(childId)).parentID;
  while (ancestor && ancestor !== parentId && !visited.has(ancestor)) {
    visited.add(ancestor);
    ancestor = (await readSession(ancestor)).parentID;
  }
  if (ancestor !== parentId) throw new Error(t("app.the_agents_parent_could_not_be_verified"));
}
