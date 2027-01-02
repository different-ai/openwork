import { useState } from "react"
import { createRoot } from "react-dom/client"
import type { Fields } from "openwork:workspace"
import { Editor } from "./editor.tsx"
import { isNote } from "./notes.ts"

const initial: Fields[] = [{ text: "Bring the latest drawings to the review." }, { body: "Earlier format" }]

function Fixture() {
  const [data, update] = useState(initial)
  const rows = data.flatMap((value, index) => isNote(value) ? [{ id: String(index), data: value }] : [])
  return <main style={{ maxWidth: 640, margin: "5vh auto", padding: 20 }}>
    <p>Local example · Reload to reset</p>
    <h1>Shared notes</h1>
    <Editor ready rows={rows} rejected={data.length - rows.length}
      save={async note => update(current => [...current, note])} />
  </main>
}

const root = document.getElementById("app")
if (root) createRoot(root).render(<Fixture />)
