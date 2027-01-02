import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Schedule local builds and tests",
  description: "Keep this computer responsive by queuing demanding commands across chats and stopping abandoned checks.",
  category: "experience",
  added: "2027-01-01",
  since: "2027-01",
  author: "benjaminshafii",
  docs: "docs/features/local-work-scheduling/README.md",
  deployments: everywhere,
  default: false,
})
