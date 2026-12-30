import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  waveform: { title: "Waveform icon", microphone: { icon: "waveform" } },
  brief: { title: "Stop after eight seconds", microphone: { action: ({ start }) => start({ maxSeconds: 8 }) } },
  notebook: { title: "Notebook icon", microphone: { icon: "notebook" } },
} satisfies ClientFeatures
