import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Agent connector changes",
  description: "Add or remove one connector on an agent that already exists, from the API or the terminal, without resending the agent's whole tool settings. The owner's change applies at once and a manager's waits for the owner's yes. A connector the owner cannot use or the organization blocks for agents is refused.",
  category: "workbot",
  added: "2026-11-30",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/agent-connector-changes/README.md",
  deployments: ["cloud"],
  default: false,
})
