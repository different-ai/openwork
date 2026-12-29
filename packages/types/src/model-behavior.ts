import { z } from "zod"
import type { ModelAvailability, ModelRequest } from "./model-behavior-api.js"
export type { ModelAvailability, ModelRequest, ModelBehavior } from "./model-behavior-api.js"

// A deployment contains the validated effects of the author's functions.
// Neither inspection nor dispatch needs to load the author's JavaScript.
const label = z.string().min(1).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]+$/u).refine(s => s.trim() === s)
const effort = z.enum(["low", "medium", "high"])

// Use the same key for collisions across releases and for native picker labels.
// Strip compatibility forms, accents, punctuation and visual separators.
export function behaviorLabelKey(text: string) {
  return text.normalize("NFKD").toLowerCase().replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{P}\p{Z}+]/gu, "")
}

function distinctFromNative(plan: { label: string, persistent?: object }) {
  const key = behaviorLabelKey(plan.label)
  if (!key || key === "fast") return false
  if (key === "persistent") return !!plan.persistent
  return !/^(default|pardefaut|predefinito|поумолчанию|none|minimal|low|medium|high|xhigh|extrahigh|max|persistent)(fast)?$/.test(key)
}

export const modelBehaviorPlan = z.strictObject({
  id: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/).refine(id => !Object.hasOwn(Object.prototype, id) && id !== "prototype" && id !== "toJSON"),
  label: label.max(90),
  description: label.max(320).optional(),
  protocol: z.literal("openai.responses"),
  capability: z.literal("persistent-reasoning").optional(),
  maxOutputTokens: z.int().min(1).max(32768).optional(),
  effort: effort.optional(),
  appendInstructions: z.string().min(1).max(4096).regex(/^[^\p{Cf}\ud800-\udfff\x00-\x09\x0b-\x1f\x7f-\x9f]+$/u)
    .refine(s => s.trim().length > 0).optional(),
  persistent: z.strictObject({
    deadline: z.literal("24h"),
    clock: z.literal(true),
    sleepUntilWake: z.literal(true),
  }).optional(),
}).refine(distinctFromNative, "Choose a label distinct from native effort controls.").refine(plan => {
  const edits = plan.maxOutputTokens !== undefined || plan.effort !== undefined || plan.appendInstructions !== undefined
  return plan.persistent ? !!plan.capability && !plan.effort : !plan.capability && edits
}, "Choose bounded request changes or the complete clock, deadline and wake behavior.")

export type ModelBehaviorPlan = z.infer<typeof modelBehaviorPlan>
export function isBehaviorAvailable(plan: ModelBehaviorPlan, { route, model }: ModelAvailability) {
  return route.protocol === plan.protocol && (!plan.capability || model.capabilities.includes(plan.capability))
}

// Hosts must check the actor, release pin, provider and model grants before use.
// Apply once to each fresh request. A ceiling cannot relax an existing limit.
export function applyModelBehavior(plan: ModelBehaviorPlan, request: ModelRequest): ModelRequest {
  const result = { ...request }
  if (plan.maxOutputTokens !== undefined) {
    result.max_output_tokens = Math.min(plan.maxOutputTokens, request.max_output_tokens ?? Infinity)
  }
  if (plan.effort) result.reasoning = { ...request.reasoning, effort: plan.effort }
  // A retry can receive the already prepared request.
  if (plan.appendInstructions && request.instructions !== plan.appendInstructions &&
      !request.instructions?.endsWith("\n" + plan.appendInstructions)) {
    result.instructions = [request.instructions, plan.appendInstructions].filter(Boolean).join("\n")
  }
  if (plan.persistent) {
    const reasoning = { ...request.reasoning }
    delete reasoning.effort
    reasoning.experimental = {
      ...reasoning.experimental, persistent: { deadline: plan.persistent.deadline },
    }
    result.reasoning = reasoning
    const tools = (request.tools ?? []).filter(tool => !("type" in tool && tool.type === "clock"))
    result.tools = [...tools, { type: "clock" }]
  }
  return result
}

// This is a scheduling request. The host owns the absolute deadline, cancellation,
// grant revalidation and single-wake guarantee.
export function behaviorWakeAt(plan: ModelBehaviorPlan, event: { type: string, wakeAt?: number }) {
  if (plan.persistent?.sleepUntilWake && event.type === "provider.rest" &&
      event.wakeAt !== undefined && Number.isSafeInteger(event.wakeAt) && event.wakeAt > 0) return event.wakeAt
  return undefined
}
