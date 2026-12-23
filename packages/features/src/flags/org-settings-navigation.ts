import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Organization settings navigation",
  description: "Find the pages for managing your organization in a dedicated settings navigation.",
  category: "administration",
  added: "2026-12-11",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/org-settings-navigation/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
