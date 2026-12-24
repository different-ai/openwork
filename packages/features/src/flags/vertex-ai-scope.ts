import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Vertex AI scope for Google credentials",
  description: "Default Vertex providers that have no saved Google access choice to the Vertex AI scope. Each provider can choose its own in the provider editor.",
  category: "models",
  added: "2026-12-08",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/vertex-ai-scope/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
