import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Vertex AI scope for Google credentials",
  description: "Request Google's Vertex AI scope for Vertex providers in place of the Google Cloud scope. Gemini token counting stops working.",
  category: "models",
  added: "2026-12-08",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/vertex-ai-scope/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
