import { useState } from "react"
import { NoteBody } from "./note-body"
import { useLayoutProtection, type PageProps } from "@openwork/ui/modules"
import { useAgent, useCollection, type Fields, type Row, type Workspace } from "openwork:workspace"

export type Props = { space: Workspace; Button: PageProps["Button"] }
type Note = { text: string }
type Task = { text: string; assignedTo: string | null; done?: boolean }
const note = (value: Fields): value is Note => typeof value.text === "string"
const task = (value: Fields): value is Task => note(value) && ("assignedTo" in value)
  && (value.assignedTo === null || typeof value.assignedTo === "string")
  && (!("done" in value) || typeof value.done === "boolean")
const name = (space: Workspace, id: string) => id.startsWith("guest_") ? "Guest" :
  space.members.find(person => person.memberId === id)?.name ?? "Member"

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError("")
    try { await fn() }
    catch (error) { setError(error instanceof Error ? error.message : "Couldn’t save this change.") }
    finally { setBusy(false) }
  }
  return { busy, run, issue: error ? <p role="alert">{error}</p> : null }
}

export function Notes({ space, Button }: Props) {
  const notes = useCollection(space, "notes", note)
  const [draft, setDraft] = useState("")
  const [editing, edit] = useState<Row<Note> | null>(null)
  const { busy, run, issue } = useAction()
  useLayoutProtection(busy || !!draft)
  const add = space.can(notes.path, "create")
  const editor = editing && space.can(editing.path, "update")
  const editingDisabled = editing ? !editor : !add
  const conflict = editing && notes.rows.find(item => item.id === editing.id)?.revision !== editing.revision
  function reset() { edit(null); setDraft("") }
  async function save() {
    const value = { text: draft.trim() }
    if (editing) await notes.update(editing, value)
    else await notes.create(value)
    reset()
  }
  return <section className="stack pad">
    <h2>Notes</h2>
    {notes.rejected > 0 && <p role="alert">This version can’t display {notes.rejected} saved notes.</p>}
    {!editingDisabled ? <>
      <textarea rows={5} aria-label="Meeting notes" placeholder="Add a decision, question or next step…" maxLength={8192}
        data-unsaved={!!draft} disabled={busy} value={draft} onChange={event => setDraft(event.target.value)} />
      {conflict && <p role="alert">This note changed. Your draft is still here. Save it separately or cancel to use the latest version.</p>}
      <div className="line">
        <Button label={editing ? "Save edit" : "Add note"} disabled={busy || !draft.trim() || !!conflict}
          onClick={() => void run(save)}>{editing ? "Save edit" : "Add note"}</Button>
        {editing && <Button label="Cancel edit" disabled={busy} onClick={reset}>Cancel</Button>}
        {conflict && add && <Button label="Keep as new note" disabled={busy || !draft.trim()}
          onClick={() => void run(async () => { await notes.create({ text: draft.trim() }); reset() })}>Keep as new note</Button>}
      </div>
    </> : editing || draft ? <div className="line">
      <span>Your access changed. You can’t save this draft.</span>
      <Button label="Discard draft" onClick={reset}>Discard draft</Button>
    </div> : <p className="quiet">{notes.rows.some(item => space.can(item.path, "update"))
      ? "You can edit selected notes." : "Ask the meeting owner for editor access to add notes."}</p>}
    {issue}
    {notes.rows.map(item => <article className="stack pad" key={item.id}>
      <div className="line split">
        <span className="quiet">{name(space, item.by)}</span>
        {space.can(item.path, "update") && <Button label="Edit note" disabled={busy || !!draft || !!editing} onClick={() => {
          edit(item)
          setDraft(item.data.text)
        }}>Edit</Button>}
      </div>
      <NoteBody text={item.data.text} />
    </article>)}
  </section>
}

export function Actions({ space, Button }: Props) {
  const tasks = useCollection(space, "tasks", task)
  const [mine, filter] = useState(false)
  const { busy, run, issue } = useAction()
  const rows = tasks.rows.filter(item => !mine || item.data.assignedTo === space.memberId)
  return <section className="stack pad">
    <div className="line split">
      <h2>Action items · {rows.length}</h2>
      <Button label={mine ? "Show all" : "My items"} onClick={() => filter(!mine)}>{mine ? "Show all" : "My items"}</Button>
    </div>
    {issue}
    {tasks.rejected > 0 && <p role="alert">This version can’t display {tasks.rejected} action items.</p>}
    {!rows.length && <p className="quiet">{mine ? "No actions assigned to you." : "Actions from the meeting assistant appear here."}</p>}
    {rows.map(item => <div className="line split" key={item.id}>
      <div style={{ flex: "1 1 160px" }}>
        <p style={{ textDecoration: item.data.done ? "line-through" : "none" }}>{item.data.text}</p>
        <span className="quiet">{item.data.assignedTo ? name(space, item.data.assignedTo) : "Unassigned"}</span>
      </div>
      {space.can(item.path, "update") && <Button label={item.data.done ? "Reopen" : "Done"} disabled={busy}
        onClick={() => void run(() => tasks.update(item, { ...item.data, done: !item.data.done }))}>
        {item.data.done ? "Reopen" : "Done"}
      </Button>}
    </div>)}
  </section>
}

export function Conversation({ space, Button }: Props) {
  const agent = useAgent(space)
  const [models, setModels] = useState<readonly { id: string; name: string }[]>([])
  const [model, choose] = useState("")
  const [message, type] = useState("")
  const { busy, run, issue } = useAction()
  const stop = useAction()
  useLayoutProtection(busy || !!message)
  async function load() {
    const available = await agent.models()
    if (!available.length) throw new Error("Ask your admin to grant an OpenAI Responses or compatible Gateway model.")
    setModels(available)
    choose(available[0].id)
  }
  const waiting = busy || !!agent.pending
  return <section className="stack pad">
    <h2>Meeting assistant</h2>
    {agent.turns.map(turn => <article className="stack" key={turn.id}>
      <div><span className="quiet">{name(space, turn.by)}</span><p>{turn.message}</p></div>
      <p className="reply">{turn.reply}</p>
    </article>)}
    {agent.pending && <div className="line split" role="status">
      <span>{name(space, agent.pending.by)} asked the assistant…</span>
      {space.canAsk && (agent.pending.by === space.memberId || space.current?.role === "admin") &&
        <Button label="Stop" disabled={stop.busy} onClick={() => void stop.run(agent.stop)}>Stop</Button>}
    </div>}
    {issue}{stop.issue}
    {!space.canAsk ? <p className="quiet">Ask the owner for participant access to send messages.</p> :
      !models.length ? <Button label="Choose model" disabled={busy} onClick={() => void run(load)}>Choose model</Button> : <>
        <select value={model} aria-label="Gateway model" disabled={waiting} onChange={event => choose(event.target.value)}>
          {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <textarea aria-label="Question" rows={2} maxLength={2400} placeholder="Ask about this meeting…" value={message} data-unsaved={!!message}
          disabled={busy} onChange={event => type(event.target.value)} />
        <div className="line">
          <Button label="Ask" disabled={waiting || !message.trim()} onClick={() => void run(async () => {
            await agent.send(message.trim(), { model })
            type("")
          })}>Ask</Button>
          {space.can(["data", "tasks"], "create") && <Button label="Extract actions" disabled={waiting}
            onClick={() => void run(() => agent.send("Extract new action items and their assignees from the notes.", { model, collect: "tasks" }))}>
            Extract actions
          </Button>}
        </div>
        <p className="quiet">Your Gateway model receives authorized meeting records and recent messages. Replies are shared. Usage counts toward your limits.</p>
      </>}
  </section>
}
