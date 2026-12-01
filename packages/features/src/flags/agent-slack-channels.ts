import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Agents: put an agent in a Slack channel",
  description: "Someone who manages an agent and can manage connections can pick a Slack channel for it. When a person mentions the OpenWork app in that channel, the mention belongs to the agent instead of that person's own assistant, and only people the agent is shared with are let through. Off, channels cannot be picked and every mention is handled exactly as before.",
  category: "connect",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/agent-slack-channels/README.md",
  deployments: everywhere,
  default: false,
})
