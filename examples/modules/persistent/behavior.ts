import type { ModelVariant } from "@openwork/types/extensions"

export const variants = [{
  id: "persistent",
  behavior: "openai.responses.persistent",
  model: "gpt-6.3-astra",
  deadline: "24h",
}] satisfies ModelVariant[]
