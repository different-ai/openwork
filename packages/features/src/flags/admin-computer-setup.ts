import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Admin computer setup",
  description: "An admin sets up cloud computers for members ahead of time, for a few people or the whole organization, instead of each member starting their own on first use. Only members who already have OpenWork Web get one, and each still gets exactly one.",
  category: "computerUse",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/admin-computer-setup/README.md",
  deployments: ["cloud"],
  default: false,
})
