import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Interactive app permissions",
  description: "Let connected apps use isolated storage and ask for camera or microphone access in a live view.",
  category: "connect",
  added: "2026-12-30",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/mcp-apps-host/README.md",
  deployments: everywhere,
  default: false,
})
