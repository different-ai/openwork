import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Start in the computer's language",
  description: "The first time OpenWork opens, it uses the computer's language when the app has it, instead of always starting in English.",
  category: "experience",
  added: "2026-12-28",
  since: "2026-12",
  author: "PaulJacome",
  docs: "docs/features/system-language/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
