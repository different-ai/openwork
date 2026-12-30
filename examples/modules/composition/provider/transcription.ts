import type { Services } from "@openwork/ui/modules"

export default {
  async transcribe({ call }: Services, { clip }: { clip: string }) {
    const receipt = await call("gateway.voice@1", { media: clip })
    if (!receipt || typeof receipt !== "object" || !("operation" in receipt) || !("result" in receipt) ||
      typeof receipt.result !== "string" || !receipt.result.trim()) throw new Error("No recognized speech.")
    return { text: receipt.result, operation: receipt.operation }
  },
}
