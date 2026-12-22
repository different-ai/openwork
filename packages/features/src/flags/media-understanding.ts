import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Recording analysis",
  description: "Analyze audio and video attached to a chat with a supported model.",
  category: "experience",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/media-understanding/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
