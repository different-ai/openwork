import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Agents message their owner in Slack",
  description: "An agent can send the person running it a Slack DM from the OpenWork app, such as a routine's result or an approval link. It shows as \"Send you a Slack message\" on the agent's OpenWork tools, set to Allow, Ask or Block like any other tool. Channel posts additionally require an explicit rule for the agent, workspace and channel. Agents cannot DM anyone else.",
  category: "workbot",
  added: "2026-12-02",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/agent-slack-dm/README.md",
  deployments: ["cloud"],
  default: false,
})
