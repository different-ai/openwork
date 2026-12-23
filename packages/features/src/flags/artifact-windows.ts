import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Artifact windows on Mac",
  description: "Open an artifact in its own window on macOS while you work in chat.",
  category: "experience",
  added: "2026-12-12",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/artifact-windows/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
