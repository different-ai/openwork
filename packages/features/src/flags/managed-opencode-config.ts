import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Managed OpenCode config",
  description: "An admin publishes an OpenCode config file from the command line and assigns it to everyone, a team or one member. For those members the file replaces the command, file and skill rules of Agent permissions, and each member's desktop app reports which version it applied.",
  category: "administration",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/managed-opencode-config/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
