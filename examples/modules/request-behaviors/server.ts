import type { ModelBehavior } from "@openwork/sdk"

export const economical = {
  label: "Economical",
  description: "Use low effort and at most 2,000 output tokens.",
  configure({ request }) {
    return {
      ...request,
      max_output_tokens: 2000,
      reasoning: { effort: "low" },
    }
  },
} satisfies ModelBehavior

export const financialReview = {
  label: "Financial review",
  description: "Check calculations, sources and assumptions.",
  available({ route }) {
    return route.protocol === "openai.responses"
  },
  configure({ request }) {
    return {
      ...request,
      instructions: [
        request.instructions,
        "Verify every financial calculation.",
        "Identify assumptions and cite source documents.",
        "Flag discrepancies before concluding.",
      ].join("\n"),
    }
  },
} satisfies ModelBehavior
