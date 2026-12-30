import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  reads: {
    title: "Hide completed text reads",
    ui: { tools: { group: { results: "hideSuccessfulReads" } } },
  },
  view: {
    title: "Recover a failed view",
    ui: { tools: { view: { retry: { label: "Retry view", action: ({ invoke }) => invoke() } } } },
  },
} satisfies ClientFeatures
