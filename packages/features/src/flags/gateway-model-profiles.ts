import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Gateway model profiles",
  description: "Give a model a named set of request options and grant it independently through the CLI.",
  category: "models",
  added: "2026-12-21",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/gateway-model-profiles/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
