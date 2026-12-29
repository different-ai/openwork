import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Context meter",
  description: "A ring next to Send shows how much of the chat's context is in use, warns when it is almost full, and lets people compact the chat.",
  category: "experience",
  added: "2026-12-28",
  since: "2026-12",
  author: "PaulJacome",
  docs: "docs/features/context-meter/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
