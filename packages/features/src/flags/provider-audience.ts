import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Choose who can use an AI provider",
  description: "Separate personal and team providers in Settings and choose who gets access when adding one.",
  category: "models",
  added: "2026-12-14",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/provider-audience/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
