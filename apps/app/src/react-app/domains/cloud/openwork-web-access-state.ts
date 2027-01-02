import type { DenOpenWorkWebAccessSource } from "../../../app/lib/den";

export type OpenWorkWebAccessCheck = {
  scope: string;
  state: "granted" | "denied" | "not_assigned" | "error";
  accessSource: DenOpenWorkWebAccessSource;
  memberCanChat?: boolean;
  chatReady?: boolean;
};

export type OpenWorkWebAccessGateState = "inactive" | "checking" | "granted" | "denied" | "not_assigned" | "chat_unavailable" | "error";

export function resolveOpenWorkWebAccessGateState(input: {
  gatewayMode: boolean;
  authStatus: "checking" | "signed_in" | "unavailable" | "signed_out";
  authToken: string;
  organizationId: string;
  verifiedIdentity: { principalId: string; organizationId: string } | null;
  expectedScope: string | null;
  check: OpenWorkWebAccessCheck | null;
  chatRuntime?: boolean;
}): OpenWorkWebAccessGateState {
  if (!input.gatewayMode || !input.authToken || !input.organizationId) return "inactive";
  if (input.authStatus === "unavailable") return "error";
  if (input.authStatus !== "signed_in") return "checking";
  if (
    !input.verifiedIdentity
    || input.verifiedIdentity.organizationId !== input.organizationId
    || !input.expectedScope
  ) {
    return "checking";
  }
  if (!input.check || input.check.scope !== input.expectedScope) return "checking";
  if (input.chatRuntime && input.check.memberCanChat !== undefined) {
    if (!input.check.memberCanChat) return "not_assigned";
    return input.check.chatReady === false ? "chat_unavailable" : "granted";
  }
  return input.check.state;
}
