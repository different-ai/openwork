import { createExtensionPolicy, dispatchExtensionAction, type ExtensionPolicy } from "@openwork/types/extension-points";
import type { Actor, ApprovalConfig, ApprovalRequest, TokenScope } from "./types.js";
import { shortId } from "./utils.js";

export type ApprovalFacts = Readonly<{
  workspaceId: string;
  action: string;
  actor: Actor["type"];
  scope: TokenScope | null;
  pathCount: number;
}>;

type ApprovalInput = Omit<ApprovalRequest, "id" | "createdAt">;

interface ApprovalResult {
  id: string;
  allowed: boolean;
  reason?: string;
}

interface PendingApproval {
  request: ApprovalRequest;
  hostOnly: boolean;
  resolve: (result: ApprovalResult) => void;
}

export class ApprovalService {
  private config: ApprovalConfig;
  private pending = new Map<string, PendingApproval>();

  private readonly policy;
  private readonly lifetime = new AbortController();

  constructor(
    config: ApprovalConfig,
    policies: readonly ExtensionPolicy<ApprovalFacts>[] = [],
    private readonly authorize?: (actor: Actor) => boolean | Promise<boolean>,
  ) {
    this.config = config;
    this.policy = policies.length ? createExtensionPolicy<ApprovalFacts>(
      { id: "server.approval", version: 1, kind: "policy" }, policies,
    ) : undefined;
  }

  close() {
    this.lifetime.abort();
  }

  list(host = false): ApprovalRequest[] {
    return Array.from(this.pending.values()).filter(entry => !entry.hostOnly || host).map(entry => entry.request);
  }

  async requestApproval(input: ApprovalInput, parent?: AbortSignal): Promise<ApprovalResult> {
    const signal = parent ? AbortSignal.any([parent, this.lifetime.signal]) : this.lifetime.signal;
    const automatic = { id: "auto", allowed: true };
    const refused = { id: "policy", allowed: false, reason: "denied" };
    if (signal.aborted) return refused;
    const policy = this.policy;
    if (!policy) return this.config.mode === "auto" ? automatic : this.wait(input, false, signal);
    const { actor, action, workspaceId, paths } = input;
    const facts: ApprovalFacts = { workspaceId, action, actor: actor.type, scope: actor.scope ?? null, pathCount: paths.length };
    let hostOnly = false;
    let reply: ApprovalResult | undefined;
    const result = await dispatchExtensionAction<ApprovalFacts, ApprovalResult>({
      decide: async (facts, signal) => {
        const decision = await policy.decide(facts, signal);
        if (decision === "deny") return "deny";
        if (decision === "ask") {
          if (reply && !hostOnly) return "deny";
          hostOnly = true;
        }
        return hostOnly || this.config.mode === "manual" ? "ask" : "pass";
      },
      confirm: async () => {
        reply = await this.wait(input, hostOnly, signal);
        return reply.allowed;
      },
    }, {
      facts, signal,
      authorized: () => this.authorize?.(actor) ?? false,
      execute: () => reply ?? automatic,
    });
    if (result.status === "completed") return result.result;
    return reply && !reply.allowed ? reply : refused;
  }

  private wait(input: ApprovalInput, hostOnly: boolean, signal: AbortSignal): Promise<ApprovalResult> {
    const id = shortId();
    const request: ApprovalRequest = {
      ...input,
      id,
      createdAt: Date.now(),
    };

    return new Promise<ApprovalResult>((resolve) => {
      const finish = (result: ApprovalResult) => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
        this.pending.delete(id);
        resolve(result);
      };
      const cancel = () => finish({ id, allowed: false, reason: "cancelled" });
      const timeout = setTimeout(() => finish({ id, allowed: false, reason: "timeout" }), this.config.timeoutMs);
      this.pending.set(id, { request, hostOnly, resolve: finish });
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }

  respond(id: string, reply: "allow" | "deny", host = false): ApprovalResult | null {
    const pending = this.pending.get(id);
    if (!pending || (pending.hostOnly && !host)) return null;
    const result: ApprovalResult = {
      id,
      allowed: reply === "allow",
      reason: reply === "allow" ? undefined : "denied",
    };
    pending.resolve(result);
    return result;
  }
}
