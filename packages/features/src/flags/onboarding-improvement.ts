import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Onboarding improvement",
  description: "Guide people from connecting an app to a first answer, saved trackers and automations. Review access requests and manage model settings in Den.",
  category: "experience",
  added: "2026-12-14",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/onboarding-improvement/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
