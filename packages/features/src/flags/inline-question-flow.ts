import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Inline question flow",
  description: "Chat questions stay answerable until the person answers, skips or stops. Picking one option moves on, Skip skips one question, a typed message answers the question on screen, and settled questions stay as a read-only summary.",
  category: "experience",
  added: "2026-12-23",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/inline-question-flow/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
