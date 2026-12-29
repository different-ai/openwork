import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Task outcome feedback",
  description: "Let people say whether a reply accomplished their task.",
  category: "experience",
  added: "2026-12-27",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/task-outcome-feedback/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
