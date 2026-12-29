import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Free models without a key",
  description: "More free models that need no account or key, offered on Desktop next to the OpenWork free model. When one runs out, the chat asks which model should continue.",
  category: "models",
  added: "2026-12-28",
  since: "2026-12",
  author: "PaulJacome",
  docs: "docs/features/keyless-models/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
