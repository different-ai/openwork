import {
  createExtensionPolicy,
  dispatchExtensionAction,
  type ExtensionPolicy,
} from "@openwork/types/extension-points";
import { ApiError } from "../errors.js";
import type { RequestContext } from "../routes/registry.js";
import type { TokenScope } from "../types.js";

export type ActionFacts = Readonly<{
  extensionId: string;
  action: string;
  scope: TokenScope;
}>;

export type ActionAccess = Readonly<{
  policies: readonly ExtensionPolicy<ActionFacts>[];
  confirm?: (facts: ActionFacts, input: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<boolean>;
}>;

export function createActionAdmission(access: ActionAccess | undefined, registered: (extensionId: string, action: string) => boolean) {
  const policy = createExtensionPolicy<ActionFacts>({ id: "extensions.call", kind: "policy", version: 1 }, access?.policies);
  const confirm = access?.confirm;
  return async (ctx: RequestContext, input: Record<string, unknown>, execute: () => Promise<unknown>) => {
    const scope = ctx.actor?.scope;
    const hash = ctx.actor?.tokenHash;
    if (!scope || scope === "viewer" || !hash) throw new ApiError(403, "forbidden", "Extension access is required.");
    const extensionId = typeof input.extensionId === "string" ? input.extensionId.trim() : "";
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (!extensionId || !action) throw new ApiError(400, "invalid_payload", "extensionId and action are required");
    if (!registered(extensionId, action)) {
      throw new ApiError(404, "extension_action_not_found", "OpenWork extension action not found");
    }
    const result = await dispatchExtensionAction<ActionFacts, unknown>({
      decide: policy.decide,
      confirm: confirm && ((facts, signal) => confirm(facts, structuredClone(input), signal)),
    }, {
      facts: { extensionId, action, scope },
      signal: ctx.request.signal,
      authorized: () => ctx.tokens.hasActiveScope(hash, scope),
      execute,
    });
    if (result.status === "completed") return result.result;
    if (result.status === "cancelled") throw new ApiError(499, "request_aborted", "Request was canceled");
    if (result.status === "confirmation-required") {
      throw new ApiError(403, "extension_confirmation_required", "This action requires confirmation in OpenWork.");
    }
    throw new ApiError(403, "extension_action_denied", "This extension action is not allowed.");
  };
}
