import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Chat model defaults",
  description: "Use the same personal, team and Everyone defaults for new chats on desktop and web. Admins can lock the starting model while members can still switch in a chat.",
  category: "models",
  added: "2027-01-01",
  since: "2027-01",
  author: "benjaminshafii",
  docs: "docs/features/chat-model-defaults/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
