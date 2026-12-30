import { useState } from "react"
import type { ClientExports, PageProps, UIState } from "@openwork/ui/modules"
import "./src/i18n"
import Transcript from "./src/components/Transcript"
import type { TranscriberData } from "./src/hooks/useTranscriber"

function Exports({ call, Button, close }: PageProps) {
  const [data, setData] = useState<TranscriberData>()
  const [error, setError] = useState("")
  const [attach] = useState(() => (_element: HTMLElement) => {
    const lifetime = new AbortController()
    async function load() {
      const rows = await call("daybook.list@1", {}, lifetime.signal)
      if (!Array.isArray(rows) || typeof rows[0]?.key !== "string") throw new Error("Save a note in Daybook first.")
      const entry = await call("daybook.open@1", { key: rows[0].key }, lifetime.signal)
      if (!entry || typeof entry !== "object" || !("value" in entry) || !entry.value || typeof entry.value !== "object" ||
        !("text" in entry.value) || typeof entry.value.text !== "string" ||
        !("duration" in entry.value) || typeof entry.value.duration !== "number") throw new Error("Reopen the saved note.")
      const { text, duration } = entry.value
      if (!lifetime.signal.aborted) setData({ isBusy: false, text, chunks: [{ text, timestamp: [0, duration] }] })
    }
    void load().catch(error => { if (!lifetime.signal.aborted) setError(error.message) })
    return () => lifetime.abort()
  })
  return <section ref={attach} style={{ maxWidth: 780, margin: "auto", padding: "40px 20px" }}>
    <Button label="Back to chat" onClick={close}>Back to chat</Button>
    <h1 style={{ fontSize: 28, margin: "24px 0 8px", fontWeight: 600 }}>Latest transcript</h1>
    <p>Whisper Web exports the most recent Daybook note as a single segment. No audio is shared.</p>
    <div data-whisper-export="">
      <style>{`[data-whisper-export] button{background:var(--primary,#222);color:var(--primary-foreground,white);border-radius:9px;padding:8px 14px;margin:8px 0 8px 8px}
        [data-whisper-export] .flex-row{background:var(--muted,#eee);color:var(--foreground,#222);padding:22px 16px;border-radius:12px;gap:12px;white-space:pre-wrap}`}</style>
      {error ? <p role="alert">{error}</p> : data ? <Transcript transcribedData={data} /> : <p role="status">Loading your note</p>}
    </div>
  </section>
}

export function sidebar({ user }: UIState) {
  if (!user.can("daybook.list@1") || !user.can("daybook.open@1")) return null
  return { top: { label: "Export transcript", href: "@start", icon: "notebook" } } as const
}
export const content = { "@start": Exports } satisfies ClientExports["content"]
