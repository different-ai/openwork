import { resolveLegacyThinkingRewrite } from "@openwork/agent-rules/models/anthropic-adaptive-thinking";

export const OpenWorkAnthropicAdaptiveThinking = async () => ({
  "chat.params": async (
    input: { model: { id: string; api?: { id?: string } } },
    output: { options: Record<string, unknown> },
  ) => {
    const apiId = input.model.api?.id ?? input.model.id;
    const options = output.options;
    const rewrite = resolveLegacyThinkingRewrite(apiId, options.thinking);
    if (!rewrite) return;
    options.thinking = rewrite.thinking;
    if (options.effort === undefined) options.effort = rewrite.defaultEffort;
  },
});
