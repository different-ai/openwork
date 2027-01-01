import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Automations without an account",
  description: "People who have not signed in can create Automations that run on their computer while OpenWork is open.",
  category: "automations",
  added: "2026-12-28",
  since: "2026-12",
  author: "PaulJacome",
  docs: "docs/features/local-automations/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
