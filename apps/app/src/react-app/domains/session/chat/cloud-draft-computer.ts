import type { DenClient } from "@/app/lib/den";
import type { CloudChatBinding } from "@openwork/types/den/remote-sessions";
import { rememberCloudComputer } from "./cloud-computer-preference";
import { cloudEngineScope } from "@/react-app/kernel/cloud-engine";
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { usePendingComputerStore } from "../surface/composer/pending-computer-store";
import { cloudSessionDraftScope } from "../sync/draft-store";

type BindingClient = Pick<DenClient, "getCloudChatBinding" | "setCloudChatBinding">;

export async function bindFirstTurn(
  client: BindingClient, org: string, sessionId: string, computerId: string | null,
  reconcile: boolean, assertCurrent: () => void,
) {
  assertCurrent();
  const binding = reconcile ? await client.getCloudChatBinding(org, sessionId) : null;
  assertCurrent();
  if (binding?.revision && binding.computerId !== computerId) {
    throw new Error("The Cloud chat’s computer changed. Open the chat to check its selection.");
  }
  const saved = binding?.revision ? binding : await client.setCloudChatBinding(org, sessionId, { computerId, revision: null });
  assertCurrent();
  if (saved.computerId !== computerId || !saved.revision) {
    throw new Error("Couldn’t confirm the selected computer. Try again.");
  }
  return { ...saved, revision: saved.revision };
}

export async function applyCloudDraftComputer(
  draftKey: string, workspaceId: string, sessionId: string,
  access: {
    client: BindingClient | null;
    organizationId: string | null;
    enabled: boolean;
  },
  options?: {
    retry: boolean;
    scope: string | null;
    defaultComputer?: () => Promise<{ id: string; label: string } | undefined>;
    onBound: (binding: CloudChatBinding) => void;
  },
) {
  let choice = usePendingComputerStore.getState().choices[draftKey];
  const { client, organizationId: org } = access;
  if (!choice && !options?.defaultComputer) return;
  if (typeof choice === "string" || !access.enabled || !client || !org || workspaceId !== cloudEngineScope(org)) {
    throw new Error("Couldn’t verify computer access for this workspace.");
  }
  const scope = choice?.scope ?? options?.scope;
  const check = () => {
    if (!scope || cloudSessionDraftScope(getVerifiedDenIdentity()) !== scope || usePendingComputerStore.getState().choices[draftKey] !== choice) {
      throw new Error("The account or computer changed. Check your selection before sending.");
    }
  };
  if (!choice) {
    check();
    const target = await options?.defaultComputer?.();
    check();
    if (!target || !scope) return;
    choice = { scope, computerId: target.id, label: target.label, automatic: true };
    usePendingComputerStore.getState().choose(draftKey, choice);
  }
  const saved = await bindFirstTurn(client, org, sessionId, choice.computerId, options?.retry ?? true, check);
  check();
  if (!choice.automatic) rememberCloudComputer(choice.scope, saved.computerId);
  options?.onBound(saved);
  usePendingComputerStore.getState().clear(draftKey);
  return saved.revision;
}
