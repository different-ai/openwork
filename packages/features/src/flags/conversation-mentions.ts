import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Conversation mentions with @",
  description: "Refer to conversations across your enabled devices with @ in Workbot and Agents, using existing device and agent permissions.",
  category: "workbot",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/conversation-mentions/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
