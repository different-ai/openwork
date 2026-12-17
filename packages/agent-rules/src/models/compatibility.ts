type ModelConfig = Record<string, unknown>

const OPENAI_COMPATIBLE_PACKAGE = "@opencode/ai/providers/openai-compatible"
const THINKING_BLOCK_BINDING_PACKAGES = new Set([
  "@opencode/ai/providers/anthropic",
  "@opencode/ai/providers/google-vertex/messages",
  "@opencode/ai/providers/amazon-bedrock",
])

function isRecord(value: unknown): value is ModelConfig {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function canonicalModelId(config: ModelConfig): string | undefined {
  return typeof config.canonical_model_id === "string" ? config.canonical_model_id.trim() || undefined : undefined
}

function inferThinkingBlockBinding(modelId: string): true | undefined {
  const version = /(?:^|[./])claude-(?<family>[a-z]+)-(?<major>\d+)(?:[.-](?<minor>\d{1,2}))?(?:$|[-:@])/.exec(modelId.toLowerCase())?.groups
  return version && (Number(version.major) > 5 || (Number(version.major) === 5 && Number(version.minor ?? 0) >= 1)) ? true : undefined
}

export function modelCompatibility(config: ModelConfig, modelId: string, providerPackage: string): ModelConfig | undefined {
  const declared = isRecord(config.compatibility) ? config.compatibility : undefined
  const cacheModelId = typeof config.id === "string" ? config.id : modelId
  const upstreamId = canonicalModelId(config) ?? cacheModelId
  if (providerPackage === OPENAI_COMPATIBLE_PACKAGE && declared?.cacheFormat === undefined
    && (/claude|anthropic/i.test(cacheModelId) || /claude|anthropic/i.test(modelId))) {
    return { ...declared, cacheFormat: "anthropic" }
  }
  if (declared?.supportsThinkingBlockBinding !== undefined || !THINKING_BLOCK_BINDING_PACKAGES.has(providerPackage)) return declared
  return inferThinkingBlockBinding(upstreamId) ? { ...declared, supportsThinkingBlockBinding: true } : declared
}

export function catalogThinkingBlockBinding(config: ModelConfig, protocol: string, upstreamId?: string): boolean | undefined {
  if (protocol !== "anthropic") return undefined
  const compatibility = isRecord(config.compatibility) ? { ...config.compatibility } : undefined
  const declared = compatibility?.supportsThinkingBlockBinding
  if (declared !== undefined) return typeof declared === "boolean" ? declared : undefined
  const id = upstreamId?.trim() || canonicalModelId(config) || (typeof config.id === "string" ? config.id.trim() : "")
  return inferThinkingBlockBinding(id)
}
