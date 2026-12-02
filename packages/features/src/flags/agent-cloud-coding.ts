import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Agent cloud coding",
  description: "Lets a personal agent use Cloud coding on its own Linux computer when its owner allows it. Each push still waits for a person's Allow once decision before anything reaches GitHub, and pull requests open in that person's GitHub name.",
  category: "workbot",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/agent-cloud-coding/README.md",
  deployments: ["cloud"],
  default: false,
})
