import { useState } from "react"
import { createRoot } from "react-dom/client"
import type { ActionButtonProps } from "@openwork/ui/modules"
import type { Fields } from "openwork:workspace"
import { Editor } from "./editor.tsx"
import { isNote } from "./notes.ts"
import { page, pageTitle, quiet } from "./style.ts"

const initial: Fields[] = [{ text: "Bring the latest drawings to the review." }, { body: "Earlier format" }]

function Button({ buttonRef, children, disabled, label, onClick, title }: ActionButtonProps) {
  return <button ref={buttonRef} type="button" aria-label={label} title={title} disabled={disabled} onClick={onClick}>{children}</button>
}

function Fixture() {
  const [data, setData] = useState(initial)
  const [draft, setDraft] = useState("")
  const [ready, setReady] = useState(true)
  const rows = data.flatMap((value, index) => isNote(value) ? [{ id: String(index), data: value }] : [])
  return <main style={page}>
    <p style={quiet}>Local example · Reload to reset</p>
    <label style={quiet}><input type="checkbox" checked={!ready} onChange={event => setReady(!event.target.checked)} /> Preview a lost connection</label>
    <h1 style={pageTitle}>Shared notes</h1>
    <Editor Button={Button} ready={ready} rows={rows} rejected={data.length - rows.length}
      draft={draft} setDraft={setDraft} save={async note => setData(current => [...current, note])} />
  </main>
}

const root = document.getElementById("app")
if (root) createRoot(root).render(<Fixture />)
