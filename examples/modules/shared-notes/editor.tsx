import { useState } from "react"
import type { PageProps } from "@openwork/ui/modules"
import { compatibility, type Note } from "./notes.ts"
import { field, notice, quiet, row, sectionTitle } from "./style.ts"

export function Editor({ Button, ready, rows, rejected, draft, setDraft, save }: {
  Button: PageProps["Button"]
  ready: boolean
  rows: readonly { id: string; data: Note }[]
  rejected: number
  draft: string
  setDraft(text: string): void
  save?: (note: Note) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function add() {
    if (!save || busy || !draft.trim()) return
    setBusy(true)
    setError("")
    try {
      await save({ text: draft.trim() })
      setDraft("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the notebook before trying again.")
    } finally { setBusy(false) }
  }
  if (!ready) return draft ? <label style={{ display: "grid", gap: 8 }}>
    Unsaved note
    <textarea rows={4} readOnly value={draft} style={field} />
  </label> : null
  return <section aria-label="Notes" style={{ display: "grid", gap: 16 }}>
    {save ? <div style={{ display: "grid", justifyItems: "start", gap: 8 }}>
      <label htmlFor="note">New note</label>
      <textarea id="note" rows={4} maxLength={2000} placeholder="Write a decision or next step" style={field}
        value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} />
      <Button label="Save note" disabled={busy || !draft.trim()} onClick={() => void add()}>{busy ? "Saving…" : "Save note"}</Button>
    </div> : <p style={quiet}>Read only</p>}
    {error && <p role="alert" style={notice}>{error}</p>}
    {rejected > 0 && <p role="alert" style={notice}>{compatibility(rejected)}</p>}
    <h2 style={sectionTitle}>Saved notes · {rows.length}</h2>
    {rows.map(item => <article key={item.id} style={{ ...row, whiteSpace: "pre-wrap" }}>{item.data.text}</article>)}
  </section>
}
