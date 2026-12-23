import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Advance single-choice questions",
  description: "Picking one option in a sequence of chat questions moves to the next question. The last answer still requires Send.",
  category: "experience",
  added: "2026-12-23",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/question-auto-advance/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
