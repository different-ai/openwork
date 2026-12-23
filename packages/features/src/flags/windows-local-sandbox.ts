import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Windows local sandbox",
  description: "Run local sandbox tools in a Linux virtual machine on Windows x64 with Windows Hypervisor Platform.",
  category: "computerUse",
  added: "2026-12-20",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/windows-local-sandbox/README.md",
  deployments: everywhere,
  default: false,
})
