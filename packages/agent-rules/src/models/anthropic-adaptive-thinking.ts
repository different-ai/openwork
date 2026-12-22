const LEGACY_HIGH_BUDGET_TOKENS = 16000;

function requiresAdaptiveThinking(apiId: string): boolean {
  const match = /claude-[a-z]+-(\d+)(?:[.@-]|$)/i.exec(apiId);
  if (!match) return false;
  return Number(match[1]) >= 5;
}

function readBudgetTokens(thinking: Record<string, unknown>): number | null {
  const budget = thinking.budgetTokens;
  return typeof budget === "number" ? budget : null;
}

export function resolveLegacyThinkingRewrite(apiId: string, thinking: unknown) {
  if (typeof thinking !== "object" || thinking === null || Array.isArray(thinking)) return;
  const record: Record<string, unknown> = { ...thinking };
  if (record.type !== "enabled") return;
  if (!requiresAdaptiveThinking(apiId)) return;
  const budget = readBudgetTokens(record);
  return {
    thinking: { type: "adaptive" },
    defaultEffort: budget !== null && budget > LEGACY_HIGH_BUDGET_TOKENS ? "max" : "high",
  } as const;
}
