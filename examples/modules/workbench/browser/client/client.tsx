import { useEffect, useRef, useState, type CSSProperties } from "react"
import type { ClientExports, PageProps } from "@openwork/ui/modules"
import { openChannel, type Channel } from "openwork:channels"
import { describeTab } from "openwork:service/browser-lab"

type Tab = Awaited<ReturnType<typeof describeTab>>
type Mode = Channel["mode"] | "paused"
const line = "1px solid var(--border)"
const muted = "var(--muted-foreground)"
const row: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }
const nav: CSSProperties = { background: "transparent", display: "grid", placeItems: "center", width: 30, height: 30, borderRadius: 7 }
const keys = new Set(["Enter", "Backspace", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Delete", "Home", "End"])

function Globe({ size = 17 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
    <circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18"/>
  </svg>
}

function ReviewBrowser({ Button, close }: PageProps) {
  const view = useRef<HTMLCanvasElement>(null)
  const session = useRef<Channel | null>(null)
  const [mode, setMode] = useState<Mode>("watch")
  const [attempt, retry] = useState(0)
  const [tab, setTab] = useState<Tab>()
  const [draft, setDraft] = useState<string>()
  const [notice, setNotice] = useState("")
  const [failed, setFailed] = useState(false)
  const controlling = mode === "control" && !!tab && !failed

  function stop() {
    session.current?.close()
    session.current = null
    const canvas = view.current
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height)
  }

  function switchTo(next: Mode) {
    stop()
    setFailed(false)
    setNotice("")
    setTab(undefined)
    setDraft(undefined)
    setMode(next)
    retry(n => n + 1)
  }

  useEffect(() => {
    if (mode === "paused") return
    const controller = new AbortController()
    const { signal } = controller
    async function connect(mode: Channel["mode"]) {
      const channel = await openChannel("browser-lab.viewport", { mode, signal })
      if (signal.aborted) return channel.close()
      session.current = channel
      const info = await describeTab({}, { signal })
      while (!signal.aborted) {
        const bytes = await channel.next()
        const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }))
        try {
          if (signal.aborted || channel.signal.aborted || channel !== session.current) return
          const canvas = view.current
          if (!canvas) return
          canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height)
          setTab(value => value ?? info)
        } finally {
          image.close()
        }
      }
    }
    void connect(mode).catch(() => {
      if (!signal.aborted) {
        stop()
        setTab(undefined)
        setFailed(true)
      }
    })
    return () => { controller.abort(); stop() }
  }, [attempt, mode])

  async function send(input: Record<string, unknown>, refresh = false) {
    const channel = session.current
    if (!controlling || !channel || channel.mode !== "control") return
    try {
      await channel.send(input)
      if (!refresh || channel !== session.current) return
      const info = await describeTab({}, { signal: channel.signal })
      if (session.current === channel) setTab(info)
    } catch {
      if (session.current === channel) {
        stop()
        setTab(undefined)
        setFailed(true)
      }
    }
  }

  return <main style={{ width: "100%", maxWidth: 1060, margin: "0 auto", padding: "clamp(16px, 4vw, 42px)", fontSize: 14 }}>
    <header style={{ ...row, justifyContent: "space-between", marginBottom: 20 }}>
      <div style={{ ...row, gap: 12 }}>
        <h1 style={{ fontSize: 21, fontWeight: 600, letterSpacing: "-.03em" }}>Review browser</h1>
        <span role="status" aria-label={tab?.title} style={{ ...row, gap: 6, fontSize: 13, color: muted }}>
          <span style={{ width: 7, height: 7, borderRadius: 8, background: failed || !tab ? muted : controlling ? "#d18a22" : "#16906a" }}/>
          {failed ? "Disconnected" : mode === "paused" ? "Stopped" : !tab ? "Connecting…" : controlling ? "You have control" : "View only"}
        </span>
      </div>
      <div style={row}>
        {tab && <>
          <Button label={controlling ? "Release control" : "Take control"} onClick={() => switchTo(controlling ? "watch" : "control")}>
            {controlling ? "Release control" : "Take control"}
          </Button>
          <Button label="Stop" onClick={() => switchTo("paused")}>Stop</Button>
        </>}
        <Button label="Back to chat" onClick={() => { stop(); close() }}>Back to chat</Button>
      </div>
    </header>
    <section aria-label="Browser window" style={{ border: line, borderRadius: 16, overflow: "hidden", boxShadow: "0 6px 18px #00000009" }}>
      <div style={{ ...row, gap: 3, padding: "10px 12px", background: "var(--muted)", borderBottom: line }}>
        {([["back", "Go back", "M14 5l-7 7 7 7"], ["forward", "Go forward", "M10 5l7 7-7 7"],
          ["reload", "Reload", "M20 11a8 8 0 1 0-2 6M20 4v7h-7"]] as const).map(([type, label, path]) =>
          <button key={type} aria-label={label} title={label} disabled={!controlling} type="button"
            style={{ ...nav, opacity: controlling ? 1 : .45, cursor: controlling ? "pointer" : "default" }} onClick={() => void send({ type }, true)}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d={path}/></svg>
          </button>)}
        <form style={{ ...row, flex: 1, minWidth: 130, gap: 8, flexWrap: "nowrap", background: "var(--background)", border: line, borderRadius: 9, padding: "7px 11px", marginLeft: 5 }}
          onSubmit={event => {
            event.preventDefault()
            if (!controlling || !tab || !draft) return
            try {
              const url = new URL(draft, tab.site)
              if (url.origin !== tab.site || url.username || url.password || url.protocol !== "https:") throw new Error()
              setNotice("")
              setDraft(undefined)
              void send({ type: "visit", url: url.href }, true)
            } catch { setNotice("This browser can only open " + tab.site + ".") }
          }}>
          <Globe size={15}/>
          <input aria-label="Address" spellCheck={false} autoComplete="off" maxLength={2048} readOnly={!controlling}
            style={{ flex: 1, minWidth: 0, background: "transparent", fontSize: 13 }}
            value={draft ?? tab?.url ?? ""} onChange={event => setDraft(event.currentTarget.value)}
            onKeyDown={event => { if (event.key === "Escape") { setDraft(undefined); setNotice("") } }}/>
        </form>
      </div>
      {notice && <p role="alert" style={{ padding: 10 }}>{notice}</p>}
      <div style={{ position: "relative" }}>
        <canvas ref={view} width="960" height="570" aria-label={tab?.title ?? "Browser viewport"} tabIndex={controlling ? 0 : -1}
          style={{ display: "block", width: "100%", outlineOffset: -3, cursor: controlling ? "pointer" : "default" }}
          onClick={event => {
            if (!controlling) return
            event.currentTarget.focus()
            const rect = event.currentTarget.getBoundingClientRect()
            void send({ type: "click", x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }, true)
          }}
          onWheel={event => {
            if (document.activeElement === event.currentTarget) void send({ type: "wheel", delta: event.deltaY })
          }}
          onKeyDown={event => {
            if (event.key === "Escape") { event.currentTarget.blur(); return }
            if (!controlling || event.metaKey || event.altKey || event.ctrlKey || event.nativeEvent.isComposing ||
              (!keys.has(event.key) && Array.from(event.key).length !== 1)) return
            event.preventDefault()
            event.stopPropagation()
            void send({ type: "key", key: event.key }, event.key === "Enter")
          }}/>
        {!tab && <div style={{ position: "absolute", inset: 0, display: "grid", placeContent: "center", textAlign: "center", padding: 16, gap: 12 }}>
          {failed ? <p role="alert">The browser disconnected. Check access and other controllers. After an update, refresh Web or restart Desktop.</p>
            : <p>{mode === "paused" ? "The live view is closed." : "Connecting to Browser Lab…"}</p>}
          {(failed || mode === "paused") && <Button label="Reconnect in view only" onClick={() => switchTo("watch")}>Reconnect in view only</Button>}
        </div>}
      </div>
    </section>
    {tab && <footer style={{ ...row, justifyContent: "space-between", marginTop: 14, color: muted, fontSize: 13 }}>
      <span>{controlling ? "Click inside to type. Press Escape to leave." : "Take control to click and type."}</span>
      <span>Chat can read <code>/shared/page.txt</code> when you select this computer.</span>
    </footer>}
  </main>
}

export const sidebar = { top: { label: "Review browser", href: "@browser", icon: Globe } } satisfies ClientExports["sidebar"]
export const content = { "@browser": { label: "Review browser", render: ReviewBrowser } } satisfies ClientExports["content"]
