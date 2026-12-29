import type { ClientExports, PageProps, UIState } from "@openwork/ui/modules"
import { Daybook } from "../../workbench/web/Daybook"

const transcribe = "dictation.transcribe@1"
function Recorder({ call, discover, reportRecording, close }: PageProps) {
  return <Daybook back={{ label: "Back to chat", onClick: close }}
    connect={signal => ({
      async discover() {
        const allowed = await discover(signal)
        return { operations: allowed.includes(transcribe) ? [{ action: "daybook.transcribe@1" }] : [] }
      },
      call: (name, input, options) => call(name === "daybook.transcribe@1" ? transcribe : name, input,
        options?.signal ? AbortSignal.any([signal, options.signal]) : signal),
      close() {},
    })}
    options={{
      onCapture: reportRecording, transcribeLabel: "Transcribe clip",
      scope: "Only Transcribe clip sends audio to the organization service. Each clip stops after 30 seconds and counts toward your limit when sent.",
    }} />
}

function RecordingStatus() {
  return <span role="status" style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 10px", fontSize: 13 }}>
    <span aria-hidden style={{ background: "#d04435", borderRadius: "50%", width: 8, height: 8 }} />
    Microphone on
  </span>
}

export function sidebar({ session }: UIState) {
  return {
    top: [
      { label: "Start dictation", href: "@start", icon: "mic" },
      session.recording && { label: "Microphone on", render: RecordingStatus },
    ],
  } as const
}

export const content = { "@start": { label: "Daybook", render: Recorder } } satisfies ClientExports["content"]
