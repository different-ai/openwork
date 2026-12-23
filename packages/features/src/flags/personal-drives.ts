import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Personal drives",
  description: "Give each member a private Drive for files, artifacts and agent work in your own S3 storage.",
  category: "experience",
  added: "2026-12-23",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/personal-drives/README.md",
  deployments: everywhere,
  default: false,
})
