import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Gray theme",
  description: "Add Gray to the themes in Settings › Appearance: a neutral mid-gray for people who find Light too bright and Dark too dark.",
  category: "experience",
  added: "2026-12-23",
  since: "2026-12",
  author: "PaulJacome",
  docs: "docs/features/gray-theme/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
