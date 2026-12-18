import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Smart Router model order",
  description: "Let admins move models up or down in a Smart Router to decide which model wins a tie.",
  category: "models",
  added: "2026-12-17",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/smart-router-model-order/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
