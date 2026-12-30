import type { ModelBehavior } from "@openwork/sdk"

export const persistent = {
  label: "Persistent",
  description: "Allow the model to work for up to 24 hours.",
  available({ model, route }) {
    return (
      route.protocol === "openai.responses" &&
      model.capabilities.includes("persistent-reasoning")
    )
  },
  configure({ request }) {
    const { effort, ...reasoning } = request.reasoning ?? {}
    return {
      ...request,
      reasoning: {
        ...reasoning,
        experimental: {
          persistent: { deadline: "24h" },
        },
      },
      tools: [...(request.tools ?? []), { type: "clock" }],
    }
  },
  async onEvent(event, { session }) {
    if (event.type === "provider.rest") {
      await session.sleepUntil(event.wakeAt)
    }
  },
} satisfies ModelBehavior
