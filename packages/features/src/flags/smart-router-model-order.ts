import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Smart Router model priorities",
  description: "Let admins set model priorities in a Smart Router. Lower numbers win ties.",
  category: "models",
  added: "2026-12-17",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/smart-router-model-order/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
