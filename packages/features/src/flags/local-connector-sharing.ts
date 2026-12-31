import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Share local connectors",
  description: "Choose who can use each connector in Library: this computer, only you, people and teams, or everyone. Change several at once.",
  category: "experience",
  added: "2026-12-30",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/local-connector-sharing/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
