import { useState } from "react"
import { useModuleServices, usePrimitives, type ClientFeatures } from "@openwork/ui/modules"

function VisitCount() {
  const { Button } = usePrimitives()
  const { call, discover } = useModuleServices()
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)

  async function check() {
    if (busy) return
    setBusy(true)
    setStatus("")
    try {
      if (!(await discover()).includes("sales.board@1")) {
        setStatus("Ask your administrator for access to visits.")
        return
      }
      const board = await call("sales.board@1", {}, AbortSignal.timeout(10_000))
      if (!board || typeof board !== "object" || !("rows" in board) || !Array.isArray(board.rows)) {
        throw new Error("Invalid visit board")
      }
      const count = board.rows.length
      setStatus(count === 100 ? "100+ visits" : count === 1 ? "1 visit" : count + " visits")
    } catch {
      setStatus("Couldn’t check visits. Try again.")
    } finally {
      setBusy(false)
    }
  }

  return <div className="flex shrink-0 items-center justify-end gap-2 px-3 py-1 text-sm text-muted-foreground">
    <span role="status">{status}</span>
    <Button label="Check visits" disabled={busy} onClick={check}>
      {busy ? "Checking visits…" : "Check visits"}
    </Button>
  </div>
}

export default {
  visits: {
    title: "Visit count in chat",
    ui: {
      session: {
        frame: {
          render: ({ slots }) => <>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {slots.panels}
              <VisitCount />
            </div>
            {slots.extensions}
            {slots.rail}
          </>,
        },
      },
    },
  },
  send: {
    title: "Update label",
    ui: { composer: { submit: { label: "Send update" } } },
  },
} satisfies ClientFeatures
