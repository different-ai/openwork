import { z } from "zod";

import type { AgentScope } from "./agents-runtime";

const REMEMBERED_SCOPE_KEY = "openwork.agents.lastVerifiedScope.v1";

const rememberedSchema = z.object({
  denBaseUrl: z.string().min(1),
  organizationId: z.string().min(1),
  principal: z.string().min(1),
  credential: z.string().min(1),
}).strict();

function credentialFingerprint(token: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < token.length; index++) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${token.length}:${hash.toString(16)}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function rememberAgentScope(scope: AgentScope, token: string): void {
  const store = storage();
  if (!store) return;
  const next = JSON.stringify({ ...scope, credential: credentialFingerprint(token) });
  if (store.getItem(REMEMBERED_SCOPE_KEY) !== next) store.setItem(REMEMBERED_SCOPE_KEY, next);
}

export function rememberedAgentScope(input: { denBaseUrl: string; organizationId: string | null; token: string | null }): AgentScope | null {
  const raw = storage()?.getItem(REMEMBERED_SCOPE_KEY);
  if (!raw || !input.token || !input.organizationId) return null;
  try {
    const parsed = rememberedSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const { credential, ...scope } = parsed.data;
    const matches = scope.denBaseUrl === input.denBaseUrl && scope.organizationId === input.organizationId
      && credential === credentialFingerprint(input.token);
    return matches ? scope : null;
  } catch {
    return null;
  }
}
