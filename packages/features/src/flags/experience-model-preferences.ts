import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Model defaults by experience",
  description: "Let organization admins preview and set an ordered list of default models for each team or the whole organization, separately for Workbot, Slack, new desktop chats, personal-agent chats, and routines.",
  category: "models",
  added: "2026-12-17",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/experience-model-preferences/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
