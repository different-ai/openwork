import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Model credential health",
  description: "Show when a provider rejects a key or runs out of credit, help members recover failed messages, and avoid affected models when choosing automatically.",
  category: "models",
  added: "2027-01-01",
  since: "2027-01",
  author: "benjaminshafii",
  docs: "docs/features/model-credential-health/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
