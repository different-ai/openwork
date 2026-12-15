import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ComputerRequest, PrivateValueChatState, PrivateValueDecision, PrivateValueFill, PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import { ComputerRequestPanel } from "../src/react-app/domains/session/computer/computer-request-panel"
import { PrivateValueKeysPill } from "../src/react-app/domains/session/computer/private-value-keys-pill"
import { PrivateValueReceipts } from "../src/react-app/domains/session/computer/private-value-receipts"
import "../src/app/index.css"

const state = new URLSearchParams(location.search).get("state") ?? "first"
const sessionId = "chat-example"
const once = state === "once-only" || state === "hidden"
const capped = state === "capped" || state === "paste"
const lock = state === "once-only" ? "Finance asks you every time." : state === "capped" ? "Everyone at Acme limits approvals to one chat." : undefined
const place = state === "request" || state === "page" ? "api.example.com" : state === "hidden" ? "deploy\u200B.sh" : "deploy.sh"
const names = state === "many" ? ["DEPLOY_TOKEN", "BUILD_TOKEN", "PUBLISH_KEY", "REPORT_KEY"] : state === "paste" ? ["DEPLOY_TOKEN", "BUILD_TOKEN"] : ["DEPLOY_TOKEN"]
const fills: PrivateValueFill[] = names.map((name, index) => {
  const field = state === "page" ? "password" : state === "request" ? "header Authorization" : `$${name}`
  if (state === "paste" && index === 1) return { field, ask: "Build token" }
  if (state === "paste") return { field, command: ["bw", "get", "password", "deploy"], needs: "BW_SESSION" }
  return { field, command: ["op", "read", `op://Engineering/Deploy/${name.toLowerCase()}`] }
})
if (state === "paste") fills.push({ unlock: "BW_SESSION", program: "bw", ask: "Bitwarden session key" })
const action = state === "request" ? "send" : state === "page" ? "fill" : "run"
const reason = lock ?? (state === "paste" ? "Pasted values and unlock keys stay in this chat." : "Requests with hidden characters can only be allowed once.")
const decision: PrivateValueDecision = {
  title: { secrets: names, place, action, ...(state === "page" && { field: "password" }) },
  state: action === "run" ? `From op, into ${place} on This Mac.` : action === "send" ? `From op, sent in a request to ${place}.` : `From op, into the password field on ${place}.`,
  suggested: once ? "once" : "chat",
  offers: [
    { scope: "once", label: "Allow once", available: true, covers: "Only this use, once." },
    { scope: "chat", label: "Allow for this chat", available: !once, covers: "These values in this chat.", ...(once && { lockedReason: reason }) },
    { scope: "always", label: action === "run" ? "Always allow in this workspace" : `Always allow on ${place}`, available: !once && !capped, covers: "These values until you stop allowing them.", ...((once || capped) && { lockedReason: reason }) },
  ],
  lock, notice: state === "hidden" ? { tone: "warning", text: reason } : state === "paste" ? { tone: "neutral", text: reason } : undefined,
  trace: [
    { layer: "organization", name: "Everyone at Acme", effect: state === "capped" ? "bounds" : "passes", text: state === "capped" ? reason : "Members decide." },
    { layer: "team", name: state === "once-only" ? "Finance" : "Engineering", effect: once ? "asks" : "passes", text: once ? reason : "Uses the organization’s rule.", ...(once && { locked: true }) },
    { layer: "member", name: "You", effect: "passes", text: "Ask once per chat." },
    { layer: "chat", name: "This chat", effect: "asks", text: "First use in this chat.", decisive: true },
  ],
  changedBy: lock ? "An admin can change this in your organization's settings." : "You can change this in Settings → Permissions.",
}
const request: ComputerRequest = { id: "deploy", reason: "credential", computer: "This Mac", placement: "local", credential: {
  decision, fills, ...(action === "fill" ? { site: "https://api.example.com" } : { use: action === "send" ? { kind: "request", method: "GET", url: "https://api.example.com/v1/deployments", origin: "https://api.example.com" } : { kind: "run", command: [place, "--target", "staging"] } }),
} }
const receipt = (id: string, receiptState: PrivateValueReceipt["state"], decided: string, offer: PrivateValueReceipt["offer"], by: PrivateValueReceipt["by"], time: number): PrivateValueReceipt => ({
  id, state: receiptState, decided, offer, by, at: new Date(2026, 5, 2, 9, time).valueOf(), sessionId, secrets: ["DEPLOY_TOKEN"], place: id === "team" ? "api.example.com" : "deploy.sh", action: id === "team" ? "send" : "run", automatic: receiptState === "used", done: null,
})
const trail = [receipt("chat", "used", "Allowed by you for this chat", "stop", { layer: "chat", name: "This chat" }, 40), receipt("team", "used", "Allowed by Engineering", "ask_next_time", { layer: "team", name: "Engineering" }, 41), receipt("once", "approved", "You allowed once", null, { layer: "member", name: "You" }, 42), receipt("rule", "blocked", "Support blocks this", "request_access", { layer: "team", name: "Support" }, 43), receipt("no", "declined", "You said no", null, { layer: "member", name: "You" }, 44)]
let chat: PrivateValueChatState = {
  enabled: true,
  keys: state.startsWith("pill") ? [
    { id: "deploy", secret: "DEPLOY_TOKEN", place: "Programs in this chat", by: "You", uses: 2, scope: "chat", stoppable: true },
    { id: "report", secret: "REPORT_KEY", place: "api.example.com", by: "Engineering", uses: 1, scope: "organization", stoppable: false },
  ] : [],
  handsOff: state === "pill-locked" ? { on: false, available: false, lockedReason: "Everyone at Acme asks you every time." } : { on: false, available: true },
  receipts: state === "receipts" ? trail : [],
}
async function invoke(command: string, ...args: unknown[]) {
  if (command === "computerPrivateValueChat") return chat
  if (command === "computerSetPrivateValueHandsOff") chat = { ...chat, handsOff: { ...chat.handsOff, on: args[1] === true } }
  if (command === "computerStopPrivateValueKey") chat = { ...chat, keys: chat.keys.filter((key) => key.id !== args[1]) }
  if (command === "computerPrivateValueReceiptAction") chat = { ...chat, receipts: chat.receipts.map((row) => row.id !== args[1] ? row : { ...row, done: args[2] === "stop" ? "stopped" : args[2] === "ask_next_time" ? "asking" : args[2] === "undo" ? null : "requested" }) }
  return { ok: true }
}
Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: invoke })
const root = document.getElementById("root")
if (!root) throw new Error("Missing chat fixture root")
const trigger = state === "menu" || state === "capped" ? "session-computer-credential-more" : state === "why" ? "session-computer-credential-why" : state.startsWith("pill") ? "session-private-value-pill" : null
if (trigger) {
  const watch = new MutationObserver(() => {
    const button = root.querySelector<HTMLButtonElement>(`[data-testid="${trigger}"]`)
    if (!button) return
    watch.disconnect()
    window.setTimeout(() => {
      if (state === "menu" || state === "capped") button.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }))
      else button.click()
    }, 75)
  })
  watch.observe(root, { subtree: true, childList: true })
}
createRoot(root).render(<QueryClientProvider client={new QueryClient()}>
  <main className="min-h-screen bg-background px-4 text-foreground" style={{ paddingTop: state.startsWith("pill") ? "65vh" : "22vh" }}>
    <div className="mx-auto w-full" style={{ maxWidth: 760 }}>
      <PrivateValueReceipts sessionId={sessionId} />
      {!state.startsWith("pill") && state !== "receipts" && <ComputerRequestPanel sessionId={sessionId} request={request} />}
      <div className="pt-3"><PrivateValueKeysPill sessionId={sessionId} /></div>
    </div>
  </main>
</QueryClientProvider>)
