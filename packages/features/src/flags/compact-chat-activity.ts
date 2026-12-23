import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Compact chat activity",
  description: "Show routine work in one expandable line while the assistant is working.",
  category: "experience",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/compact-chat-activity/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
