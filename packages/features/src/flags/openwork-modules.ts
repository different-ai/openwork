import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "OpenWork modules",
  description: "Use reviewed team tools and customize the app with modules you approve.",
  category: "connect",
  added: "2026-12-27",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/openwork-modules/README.md",
  deployments: ["cloud", "self_hosted"],
  default: false,
})
