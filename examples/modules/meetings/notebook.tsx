import { useEffect, useState } from "react"
import { NoteBody } from "./note-body"
import { MemberLink, useLayoutProtection, type PageProps } from "@openwork/ui/modules"
import {
  useAgent, useCollection, usePresence, type Collection, type Fields, type RecordRef, type Row, type SharedAgent, type Workspace,
} from "openwork:workspace"

export type Props = { space: Workspace } & Pick<PageProps, "Button" | "items">
function focusItem(element: HTMLElement | null) {
  element?.focus({ preventScroll: true })
  element?.scrollIntoView({ block: "center" })
}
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

type NotebookProps = Props & {
  notes: Collection<Note>
  agent: SharedAgent
  selected: readonly RecordRef[] | null
  select: (next: readonly RecordRef[] | null) => void
}

export function Notebook(props: Props) {
  const notes = useCollection(props.space, "notes", note)
  const agent = useAgent(props.space)
  const [selected, select] = useState<readonly RecordRef[] | null>(null)
  const page = { ...props, notes, agent, selected, select }
  const record = props.items?.target?.recordId
  const path = record && props.space.recordPath(record)
  const outdated = props.space.connection?.state === "update-required"
  const missing = record && (!path || path.length !== 3 || !["notes", "tasks"].includes(path[1]))
  return <div className="columns">
    {missing && props.space.status === "ready" && <p role="alert">This item is unavailable. Check your access or ask for a new link.</p>}
    <Notes {...page} />
    {!outdated && <aside className="stack">
      <Actions {...props} />
      {(props.space.status === "offline" || props.space.can(["conversation"], "read")) && <Conversation {...page} />}
    </aside>}
  </div>
}

function Notes({ space, Button, items, notes, agent, selected, select }: NotebookProps) {
  const [draft, setDraft] = useState("")
  const [editing, edit] = useState<Row<Note> | null>(null)
  const peers = usePresence(space).filter(person => person.memberId !== space.memberId && person.editing)
  const { busy, run, issue } = useAction()
  useLayoutProtection(busy || !!draft)
  const add = space.can(notes.path, "create")
  const editor = editing && space.can(editing.path, "update")
  const editingDisabled = editing ? !editor : !add
  const conflict = editing && notes.rows.find(item => item.id === editing.id)?.revision !== editing.revision
  function reset() {
    edit(null)
    setDraft("")
    space.setActivity?.(null)
  }
  useEffect(() => {
    if (editing && space.status === "ready" && !space.can(editing.path, "read")) reset()
  }, [space, editing])
  async function save() {
    const value = { text: draft.trim() }
    if (editing) await notes.update(editing, value)
    else await notes.create(value)
    reset()
  }
  if (space.connection?.state === "update-required") return draft ? <section className="stack pad">
    <h2>Your unsaved note</h2>
    <textarea rows={5} aria-label="Unsaved note" data-unsaved readOnly value={draft} />
  </section> : null
  return <section className="stack pad">
    <h2>Notes</h2>
    {notes.rejected > 0 && <p role="alert">This version can’t display {notes.rejected} saved notes.</p>}
    {!editingDisabled ? <>
      <textarea rows={5} aria-label="Meeting notes" placeholder="Add a decision, question or next step…" maxLength={8192}
        data-unsaved={!!draft} disabled={busy} value={draft} onChange={event => {
          setDraft(event.target.value)
          if (editing) space.setActivity?.(editing, true)
        }} />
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
    {notes.rows.map(item => {
      const included = selected?.some(ref => ref.id === item.id)
      const ask = selected ? "Include note" : "Ask about this note"
      const linked = items?.target?.recordId === item.id
      return <article className="stack pad" key={item.id} aria-current={linked || undefined}
        tabIndex={linked ? -1 : undefined} ref={linked ? focusItem : undefined}>
        <div className="line split">
          <span className="quiet">{name(space, item.by)}</span>
          <div className="line">
            {linked && <span className="tag">Linked note</span>}
            {items && <MemberLink items={items} Button={Button} label="Copy note link" target={() => space.reference(item)} />}
            {space.canAsk && typeof agent.prepare === "function" && (included
              ? <span className="tag">Selected</span>
              : <Button label={ask} disabled={!!agent.pending} onClick={() =>
                select([...(selected ?? []), { id: item.id, revision: item.revision }])}>{ask}</Button>)}
            {space.can(item.path, "update") && <Button label="Edit note" disabled={busy || !!draft || !!editing} onClick={() => {
              edit(item)
              space.setActivity?.(item)
              setDraft(item.data.text)
            }}>Edit</Button>}
          </div>
        </div>
        <NoteBody text={item.data.text} />
        {peers.filter(person => person.editing === item.id).map(person =>
          <span key={person.memberId} className="quiet">{person.name} is {person.typing ? "typing" : "editing"}</span>)}
      </article>
    })}
  </section>
}

export function Actions({ space, Button, items }: Props) {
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
    {rows.map(item => <div className="line split" key={item.id}
      aria-current={items?.target?.recordId === item.id || undefined}
      tabIndex={items?.target?.recordId === item.id ? -1 : undefined}
      ref={items?.target?.recordId === item.id ? focusItem : undefined}>
      <div style={{ flex: "1 1 160px" }}>
        <p style={{ textDecoration: item.data.done ? "line-through" : "none" }}>{item.data.text}</p>
        <span className="quiet">{item.data.assignedTo ? name(space, item.data.assignedTo) : "Unassigned"}</span>
      </div>
      {items && <MemberLink items={items} Button={Button} label="Copy action link" target={() => space.reference(item)} />}
      {space.can(item.path, "update") && <Button label={item.data.done ? "Reopen" : "Done"} disabled={busy}
        onClick={() => void run(() => tasks.update(item, { ...item.data, done: !item.data.done }))}>
        {item.data.done ? "Reopen" : "Done"}
      </Button>}
    </div>)}
  </section>
}

function Conversation({ space, Button, notes, agent, selected, select }: NotebookProps) {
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
  const question = selected && space.canAsk ? agent.prepare(message, { records: selected }) : null
  const tooLarge = question && question.bytes > question.limit
  const extractPrompt = "Extract new action items and their assignees from the notes."
  const extraction = selected && space.canAsk ? agent.prepare(extractPrompt, { records: selected }) : null
  async function ask() {
    if (selected) {
      if (!question || tooLarge) return
      await question.send({ model })
    } else {
      await agent.send(message.trim(), { model })
    }
    type("")
  }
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
    {space.canAsk && selected && <div className="stack">
      <div className="line split">
        <strong role="status">{selected.length === 1 ? "1 note selected" : selected.length + " notes selected"}</strong>
        <Button label="Use whole meeting" disabled={waiting} onClick={() => select(null)}>Use whole meeting</Button>
      </div>
      {selected.map(ref => {
        const item = notes.rows.find(row => row.id === ref.id)
        return <div className="line split" key={ref.id}>
          <span className="single" style={{ flex: 1 }}>{item?.data.text || "Note unavailable"}</span>
          {item && item.revision !== ref.revision && <Button label="Use updated note" disabled={waiting}
            onClick={() => select(selected.map(row => row.id === ref.id ? { id: ref.id, revision: item.revision } : row))}>
            Use updated note
          </Button>}
          {selected.length > 1 && <Button label="Remove from question" disabled={waiting}
            onClick={() => select(selected.filter(row => row.id !== ref.id))}>Remove</Button>}
        </div>
      })}
      {!question ? <p role="alert">A selected note changed or is unavailable. Review your selection before asking.</p> :
        <div className="quiet">
          <p>Meeting title, selected notes with author IDs, your ID and question.</p>
          <p>No member list or prior messages.</p>
          <p>{question.bytes.toLocaleString()} of {question.limit.toLocaleString()} bytes</p>
        </div>}
      {tooLarge && <p role="alert">Select fewer notes or shorten your question.</p>}
    </div>}
    {!space.canAsk ? <p className="quiet">Ask the owner for participant access to send messages.</p> :
      !models.length ? <Button label="Choose model" disabled={busy} onClick={() => void run(load)}>Choose model</Button> : <>
        <select value={model} aria-label="Gateway model" disabled={waiting} onChange={event => choose(event.target.value)}>
          {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <textarea aria-label="Question" rows={2} maxLength={2400} placeholder={selected ? "Ask about the selection…" : "Ask about this meeting…"} value={message} data-unsaved={!!message}
          disabled={busy} onChange={event => type(event.target.value)} />
        <div className="line">
          <Button label="Ask" disabled={waiting || !message.trim() || !!selected && (!question || !!tooLarge)}
            onClick={() => void run(ask)}>Ask</Button>
          {space.can(["data", "tasks"], "create") && <Button label="Extract actions"
            disabled={waiting || !!selected && (!extraction || extraction.bytes > extraction.limit)}
            onClick={() => void run(async () => {
              if (!selected) await agent.send(extractPrompt, { model, collect: "tasks" })
              else if (extraction) await extraction.send({ model, collect: "tasks" })
            })}>
            Extract actions
          </Button>}
        </div>
        <p className="quiet">{selected ? "Replies are shared with people who can read the conversation and its sources."
          : "Your Gateway model receives permitted records, member details and recent messages. Replies are shared."} Usage counts toward your limits.</p>
      </>}
  </section>
}
