import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Workbot: LiteLLM member model route",
  description: "Use each person's authorized LiteLLM team key when teams expose the same Workbot model.",
  category: "workbot",
  added: "2026-11-30",
  since: "2026-11",
  author: "openwork-bot",
  docs: "docs/features/workbot-litellm-member-model/README.md",
  deployments: ["cloud", "self_hosted"],
  graduatedOn: ["cloud"],
  default: false,
})
