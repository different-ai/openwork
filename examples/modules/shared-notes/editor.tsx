import { useState } from "react"
import { compatibility, type Note } from "./notes.ts"

export function Editor({ ready, rows, rejected, save }: {
  ready: boolean
  rows: readonly { id: string; data: Note }[]
  rejected: number
  save?: (note: Note) => Promise<void>
}) {
  const [draft, write] = useState("")
  const [busy, wait] = useState(false)
  const [error, report] = useState("")
  async function add() {
    if (!save || busy || !draft.trim()) return
    wait(true)
    report("")
    try {
      await save({ text: draft.trim() })
      write("")
    } catch (cause) {
      report(cause instanceof Error ? cause.message : "Check the notebook before trying again.")
    } finally { wait(false) }
  }
  if (!ready) return draft ? <label style={{ display: "grid", gap: 8 }}>
    Unsaved note
    <textarea rows={4} readOnly data-unsaved value={draft}
      style={{ background: "transparent", color: "inherit", font: "inherit", padding: 12, border: "1px solid #8888", borderRadius: 10 }} />
  </label> : null
  return <section aria-label="Notes" style={{ display: "grid", gap: 16 }}>
    {save ? <form onSubmit={event => { event.preventDefault(); void add() }} style={{ display: "grid", gap: 8 }}>
      <label htmlFor="note">New note</label>
      <textarea id="note" rows={4} maxLength={2000} placeholder="Write a decision or next step" data-unsaved={!!draft}
        value={draft} onChange={event => write(event.target.value)} disabled={busy}
        style={{ background: "transparent", color: "inherit", font: "inherit", padding: 12, border: "1px solid #8888", borderRadius: 10 }} />
      <button type="submit" disabled={busy || !draft.trim()} style={{ justifySelf: "start", padding: "8px 16px",
        borderRadius: 10, background: "#284a40", color: "white", opacity: busy || !draft.trim() ? 0.6 : 1 }}>
        {busy ? "Saving…" : "Save note"}
      </button>
    </form> : <p>Read only</p>}
    {error && <p role="alert">{error}</p>}
    {rejected > 0 && <p role="alert" style={{ background: "var(--muted, #f4ead4)", padding: 12, borderRadius: 10 }}>{compatibility(rejected)}</p>}
    <h2 style={{ fontSize: 17, fontWeight: 600 }}>Saved notes · {rows.length}</h2>
    {rows.map(row => <article key={row.id} style={{ borderTop: "1px solid #8885", paddingTop: 12,
      whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.data.text}</article>)}
  </section>
}
