import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Organization extensions",
  description: "Install reviewed extensions for composer rules, views and tools that use your organization's models.",
  category: "connect",
  added: "2026-12-27",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/extension-runtime/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
