import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Organization setting",
  description: "Manage your current organization from the account menu in OpenWork Desktop and Web.",
  category: "administration",
  added: "2026-12-16",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/organization-setting/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
