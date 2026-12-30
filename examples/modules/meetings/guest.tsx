import { useState } from "react"
import type { GuestPageProps, GuestRecord } from "openwork:workspace"
import { NoteBody } from "./note-body"
import { style } from "./style"

const guestStyle = `
:root { color-scheme:light dark; --foreground:light-dark(#202125,#fafafa); --muted-foreground:light-dark(#64676f,#bbbcc3); --muted:light-dark(#f2f3f5,#252627); --border:light-dark(#e2e3e7,#333436); --background:light-dark(white,#151617); --ring:#5782d3; }
* { box-sizing:border-box }
body { background:var(--background); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
.ow-meet { max-width:740px; }
.ow-meet.stack { gap:24px; }
.ow-meet h1 { font-size:clamp(24px,5vw,32px) }
.ow-meet .notes { font-size:16px; line-height:1.6; }
.ow-meet button { font:inherit; color:var(--foreground); border:0; background:var(--muted); border-radius:8px; padding:8px 14px; cursor:pointer; font-weight:500; }
.ow-meet .primary { background:var(--foreground); color:var(--background); }
.ow-meet button:disabled { opacity:.5; cursor:default }
.ow-meet button:focus-visible { outline:2px solid var(--ring); outline-offset:2px; }
.ow-meet textarea { font-size:16px; }
`

function Note({ row, update }: { row: GuestRecord; update: GuestPageProps["update"] }) {
  const [edit, change] = useState<{ text: string; revision: number } | null>(null)
  const [error, setError] = useState("")
  const [busy, saving] = useState(false)
  const stale = edit && edit.revision !== row.revision
  async function save() {
    if (busy || !edit || stale) return
    saving(true)
    setError("")
    try {
      await update(row, { ...row.data, text: edit.text.trim() })
      change(null)
    } catch (error) { setError(error instanceof Error ? error.message : "Couldn’t save.") }
    finally { saving(false) }
  }
  return <article className="stack pad">
    <div className="line split">
      <span className="quiet">{row.canUpdate ? "Can edit" : "View only"}</span>
      {!edit && row.canUpdate && <button onClick={() => change({ text: String(row.data.text), revision: row.revision })}>Edit note</button>}
    </div>
    {edit && row.canUpdate ? <>
      <textarea aria-label="Edit shared note" maxLength={8192} rows={5} disabled={busy} value={edit.text}
        onChange={event => change({ ...edit, text: event.target.value })} />
      {stale && <><p role="alert">Someone saved a new version. Copy your draft before closing.</p><NoteBody text={String(row.data.text)} /></>}
      {error && <p role="alert">{error}</p>}
      <div className="line">
        <button className="primary" disabled={busy || !!stale || !edit.text.trim()} onClick={() => void save()}>Save changes</button>
        <button disabled={busy} onClick={() => { change(null); setError("") }}>Cancel</button>
      </div>
    </> : <NoteBody text={String(row.data.text)} />}
  </article>
}

export default function GuestMeeting({ name, rows, creatable, update, create }: GuestPageProps) {
  const [draft, type] = useState("")
  const [error, setError] = useState("")
  const [busy, saving] = useState(false)
  const notes = rows.filter(row => row.collection === "notes" && typeof row.data.text === "string")
  const tasks = rows.filter(row => row.collection === "tasks" && typeof row.data.text === "string")
  const canAdd = creatable.some(path => path.length === 2 && path[1] === "notes")
  async function submit(operation: () => Promise<void>) {
    saving(true)
    setError("")
    try { await operation() }
    catch (error) { setError(error instanceof Error ? error.message : "Couldn’t save.") }
    finally { saving(false) }
  }
  return <article className="ow-meet stack">
    <style>{style + guestStyle}</style>
    <header className="stack"><h1>{name}</h1><p className="quiet">Only items shared with you appear here.</p></header>
    {error && <p role="alert">{error}</p>}
    {!!tasks.length && <section className="stack">
      <h2>Action items</h2>
      {tasks.map(row => <div key={row.id} className="line split pad">
        <p style={{ flex: "1 1 160px", textDecoration: row.data.done ? "line-through" : "none" }}>{row.data.text}</p>
        {row.canUpdate ? <button disabled={busy} onClick={() => void submit(() =>
          update(row, { ...row.data, done: !row.data.done }))}>{row.data.done ? "Reopen" : "Done"}</button>
          : <span className="quiet">View only</span>}
      </div>)}
    </section>}
    {(canAdd || !!notes.length) && <section className="stack">
      <h2>Notes</h2>
      {canAdd && <>
        <textarea aria-label="New note" placeholder="Add a question or next step…" maxLength={8192} rows={3}
          value={draft} disabled={busy} onChange={event => type(event.target.value)} />
        <div><button className="primary" disabled={busy || !draft.trim()}
          onClick={() => void submit(async () => { await create(["data", "notes"], { text: draft.trim() }); type("") })}>Add note</button></div>
      </>}
      {notes.map(row => <Note key={row.id + String(row.canUpdate)} row={row} update={update} />)}
    </section>}
    {!canAdd && !notes.length && !tasks.length && <p>No items are currently shared with you.</p>}
  </article>
}
