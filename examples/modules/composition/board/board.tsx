import { useEffect, useRef, useState, type ReactNode } from "react"
import { useModuleServices, usePartRef, usePrimitives, type ClientFeatures } from "@openwork/ui/modules"
import { syncBoard, type Board, type Move } from "./cards"
import styles from "./board.css"

type View = {
  phase: "reading" | "moving" | "ready" | "blocked" | "error"
  board?: Board
  error?: string
}

function ProjectBoard({ native }: { native: ReactNode }) {
  const services = useModuleServices()
  const marker = usePartRef()
  const { Button, Badge } = usePrimitives()
  const [library, showLibrary] = useState(false)
  const [view, setView] = useState<View>({ phase: "reading" })
  const request = useRef<((move?: Move) => void) | null>(null)
  const refocus = useRef<string | null>(null)

  useEffect(() => {
    if (library) return
    const lifetime = new AbortController()
    let busy = false
    let current: Board | null = null
    async function run(move?: Move) {
      if (busy || lifetime.signal.aborted) return
      if (move && (!current?.editable || move.card.column === move.column ||
        !current.columns.some(column => column.id === move.column) ||
        !current.columns.some(column => column.cards.includes(move.card)))) return
      busy = true
      setView({ phase: move ? "moving" : "reading", board: current ?? undefined })
      try {
        const next = await syncBoard(services, lifetime.signal, move)
        if (lifetime.signal.aborted) return
        current = next
        if (!current?.editable || !current.columns.some(column => column.cards.some(card => card.id === refocus.current))) {
          refocus.current = null
        }
        setView(current ? { phase: "ready", board: current } : { phase: "blocked" })
      } catch {
        if (lifetime.signal.aborted) return
        current = null
        refocus.current = null
        setView({ phase: "error", error: move
          ? "Couldn’t verify the move. Refresh the board to check."
          : "Couldn’t check this board. Refresh the board to try again." })
      } finally {
        busy = false
      }
    }
    request.current = run
    void run()
    return () => {
      lifetime.abort()
      request.current = null
      refocus.current = null
    }
  }, [services, library])

  const { board, phase } = view
  const busy = phase === "reading" || phase === "moving"
  const toggle = library ? "Show board" : "Show Library"
  const locked = phase === "blocked" || board?.editable === false
  return <>
    <style>{styles}</style>
    <header ref={marker} className="ow-board-bar">
      {!library && <h2>Project board</h2>}
      {!library && <Button label="Refresh board" disabled={busy} onClick={() => request.current?.()}>Refresh board</Button>}
      <Button label={toggle} disabled={phase === "moving"} onClick={() => {
        setView({ phase: "reading" })
        showLibrary(!library)
      }}>{toggle}</Button>
    </header>
    {library ? native : <div className="ow-board">
      <div role="status">
        {locked && <p className="ow-board-lock">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
          {board ? "View only. Ask your administrator for permission to move cards."
            : "Board access is restricted. Ask your administrator for access."}
        </p>}
        {phase === "ready" && board?.message && <p>{board.message}</p>}
        {phase === "moving" && <p>Checking the move…</p>}
      </div>
      {view.error && <p role="alert">{view.error}</p>}
      {board && !board.columns.length && <p>No columns yet.</p>}
      <div className="ow-board-grid" aria-busy={busy}>
        {!board && busy && [0, 1, 2].map(index => <div key={index} className="ow-board-skeleton" aria-hidden="true" />)}
        {board?.columns.map(column =>
          <section key={column.id} aria-label={column.name}>
            <h3>{column.name}<Badge variant="secondary">{column.cards.length}</Badge></h3>
            {!column.cards.length && <p>No cards</p>}
            {column.cards.map(card => <article key={card.id}>
              <h4>{card.title}</h4>
              <label>Move to
                <select
                  aria-label={"Move " + card.title}
                  value={card.column}
                  disabled={busy || !board.editable || board.columns.length < 2}
                  ref={element => {
                    if (!element || busy || refocus.current !== card.id) return
                    refocus.current = null
                    const page = element.ownerDocument
                    if (page.activeElement === page.body) element.focus()
                  }}
                  onChange={event => {
                    const target = event.currentTarget
                    if (target.disabled || target.value === card.column) return
                    if (target === target.ownerDocument.activeElement) refocus.current = card.id
                    request.current?.({ card, column: target.value })
                  }}
                >
                  {board.columns.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            </article>)}
          </section>)}
      </div>
    </div>}
  </>
}

export default {
  kanban: { title: "Project board", ui: { library: { view: { render: ProjectBoard } } } },
} satisfies ClientFeatures
