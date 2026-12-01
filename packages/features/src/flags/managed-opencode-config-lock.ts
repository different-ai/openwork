import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Managed OpenCode config: put back local edits",
  description: "An admin can lock an assignment of a managed OpenCode config. For the members it reaches, the desktop app checks the config file it wrote every 30 seconds, puts the managed version back when the file was changed, and reports that the file was changed. It needs Managed OpenCode config. Off, an assignment cannot be locked and a locked one behaves like any other.",
  category: "administration",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/managed-opencode-config/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
