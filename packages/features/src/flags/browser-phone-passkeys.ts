import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Phone passkeys in the browser",
  description: "Sign in to sites in the built-in browser with a passkey on your phone by scanning a QR code. Needs a desktop build whose Electron supports it.",
  category: "computerUse",
  added: "2026-12-23",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/browser-phone-passkeys/README.md",
  deployments: everywhere,
  default: false,
})
