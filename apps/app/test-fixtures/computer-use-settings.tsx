import { createRoot } from "react-dom/client"
import type { ComputerPermission, ComputerStatus, PrivateValueSettings } from "@openwork/types/desktop-ipc"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ComputerUseSettings, PrivateValues, RememberedFileSharing } from "../src/react-app/domains/settings/pages/computer-use-view"
import { SettingsStack } from "../src/react-app/domains/settings/settings-section"
import { SettingsContent, SettingsPanel, SettingsPanelDescription, SettingsPanelHeading, SettingsPanelTitle } from "../src/react-app/domains/settings/shell/panel"
import { Button } from "../src/components/ui/button"
import { TooltipProvider } from "../src/components/ui/tooltip"
import "../src/app/index.css"

const query = new URLSearchParams(location.search)
const state = query.get("state") ?? "ready"
const granted: Record<ComputerPermission, boolean> = {
  accessibility: state === "ready" || state === "partial",
  screenRecording: state === "ready",
}
let targetId = state === "vm" ? "vm" : "local"
let grants = query.get("grants") === "some" ? [
  { id: "reports", origin: "https://app.example.com", folder: "/Users/sam/Documents/Quarterly reports" },
  { id: "invoices", origin: "https://billing.example.com", folder: "/Users/sam/Documents/Invoices", blocked: true },
] : []

const values = query.get("values")
const layers = values === "layers"
const capped = values === "capped"
const layerSecrets: PrivateValueSettings["secrets"] = [
  { id: "deploy", name: "DEPLOY_TOKEN", source: "op", uses: [
    { id: "deploy-workspace", kind: "always", place: "Programs in this workspace", by: "You", blocked: false, removable: true },
    { id: "deploy-api", kind: "chat", place: "api.example.com", by: "You", blocked: false, removable: true },
  ] },
  { id: "release", name: "RELEASE_KEY", source: "op", askAnyway: true, uses: [
    { id: "release-site", kind: "organization", place: "releases.example.com", by: "Engineering", blocked: false, removable: false },
  ] },
  { id: "billing", name: "BILLING_TOKEN", source: "Password manager", uses: [
    { id: "billing-exact", kind: "exact", place: "billing.example.com", by: "You", blocked: true, removable: true },
  ] },
  { id: "signin", name: "SIGN_IN_CODE", source: "Pasted value", uses: [
    { id: "signin-kept", kind: "kept", place: "accounts.example.com", by: "You", blocked: false, removable: true },
  ] },
]

type Activity = PrivateValueSettings["activity"][number]
function event(minute: number, secret: string, place: string, result: Activity["result"], by: string, automatic = false): Activity {
  return { id: `use-${minute}`, at: new Date(2026, 0, 5, 10, minute).getTime(), sessionId: "chat-1", secret, place, result, by, automatic }
}
const layerActivity = [
  event(44, "RELEASE_KEY", "releases.example.com", "used", "Engineering", true),
  event(42, "DEPLOY_TOKEN", "api.example.com", "used", "This chat", true),
  event(36, "DEPLOY_TOKEN", "deploy.sh", "used", "You", true),
  event(32, "BILLING_TOKEN", "billing.example.com", "blocked", "Finance"),
  event(25, "SIGN_IN_CODE", "accounts.example.com", "declined", "You"),
  event(12, "DEPLOY_TOKEN", "deploy.sh", "failed", "You"),
  event(9, "BILLING_TOKEN", "billing.example.com", "off", "You"),
  event(4, "SIGN_IN_CODE", "accounts.example.com", "used", "You"),
]
const privateValues: PrivateValueSettings = {
  ask: capped ? { dial: "remember", max: "per_chat", lockedReason: "Everyone at Acme limits approvals to one chat." } : { dial: "per_chat", max: "remember" },
  secrets: layers ? layerSecrets : [],
  activity: layers ? layerActivity : [],
  enabled: values !== null && values !== "off",
  switches: { commands: true, paste: true, keep: true },
  organization: values === "org" ? { fills: "ask", commands: "limited", runs: null, paste: "blocked" } : values === "blocked" ? { fills: "blocked", commands: null, runs: null, paste: null } : { fills: null, commands: null, runs: null, paste: null },
  always: values === "some" || values === "org" ? [
    { id: "bank", scope: "chat", sessionId: "chat-1", site: "https://bank.example.com", field: "password", command: "bw get password bank.example.com", blocked: false },
    { id: "ops", scope: "chat", sessionId: "chat-2", site: "https://ops.example.com", field: "password", command: "security find-generic-password -s ops -w", blocked: values === "org" },
    { id: "standing:deploy", scope: "always", sessionId: "", site: "run node deploy.mjs --env staging", field: "$DEPLOY_TOKEN", command: "op read op://Private/Deploy/token", at: Date.UTC(2026, 0, 4, 9, 30), blocked: false },
  ] : [],
  remembered: values === "some" ? [
    { id: "deploy-token", label: "$DEPLOY_TOKEN · run node", command: "op read op://Private/Deploy/token", at: Date.UTC(2026, 0, 4, 9, 30), blocked: false },
  ] : [],
  terminal: values === "some" || values === "org" ? {
    kept: true, setBy: "Everyone",
    programs: [{ id: "program:bw", program: "bw", removable: false }, { id: "program:cat", program: "cat", general: true, removable: true }],
    commands: [{ id: "command:node", command: "node print-token.mjs", removable: false }],
  } : layers ? { kept: true, setBy: "Everyone at Acme", programs: [{ id: "program:op", program: "op", removable: false }], commands: [] } : { kept: false, programs: [], commands: [] },
  kept: values === "some" ? [
    { id: "code", sessionId: "chat-1", site: "https://bank.example.com", label: "Sign-in code" },
    { id: "key", sessionId: "chat-1", program: "bw", label: "Bitwarden session key" },
  ] : [],
  recent: values === "some" ? [
    { at: Date.UTC(2026, 0, 5, 17, 4), sessionId: "chat-1", site: "https://bank.example.com", field: "password", source: "command", program: "bw", result: "filled" },
    { at: Date.UTC(2026, 0, 5, 17, 2), sessionId: "chat-1", site: "https://bank.example.com", field: "text", source: "paste", result: "declined" },
    { at: Date.UTC(2026, 0, 5, 16, 58), sessionId: "chat-2", site: "https://ops.example.com", field: "password", source: "command", program: "security", result: "blocked" },
  ] : [],
}

if (values === "some" || values === "org") {
  privateValues.secrets = privateValues.always.map((grant) => ({
    id: grant.id, name: grant.id === "standing:deploy" ? "DEPLOY_TOKEN" : `Password for ${new URL(grant.site).hostname}`, source: grant.command?.split(" ")[0] ?? "Pasted value",
    uses: [{ id: grant.id, kind: grant.scope === "always" ? "exact" : "chat", place: grant.id === "standing:deploy" ? "deploy.mjs" : new URL(grant.site).hostname, by: "You", removable: true, blocked: grant.blocked }],
  }))
  for (const entry of privateValues.remembered) privateValues.secrets.find((secret) => secret.name === "DEPLOY_TOKEN")?.uses.push({
    id: entry.id, kind: "remembered", place: "Remembered source", by: "You", removable: true, blocked: entry.blocked,
  })
  for (const entry of privateValues.kept) privateValues.secrets.push({ id: entry.id, name: entry.label, source: "Pasted value", uses: [
    { id: entry.id, kind: "kept", place: entry.program ?? (entry.site ? new URL(entry.site).hostname : "This chat"), by: "You", removable: true, blocked: false },
  ] })
  privateValues.activity = privateValues.recent.map((entry, index) => ({
    id: `recent-${index}`, at: entry.at, sessionId: entry.sessionId, secret: entry.source === "paste" ? "Sign-in code" : `Password for ${new URL(entry.site).hostname}`, place: new URL(entry.site).hostname,
    by: entry.result === "blocked" ? "Everyone at Acme" : "You", result: entry.result === "filled" ? "used" : entry.result === "blocked" ? "blocked" : "declined", automatic: false,
  }))
}

function status(): ComputerStatus {
  const local = targetId === "local"
  const targets: ComputerStatus["targets"] = [{ id: "local", label: "This Mac", placement: "local" }]
  if (query.get("targets") === "2" || !local) targets.push({ id: "vm", label: "Design VM", placement: "remote" })
  const entry = { name: query.has("theirs") ? "Terminal" : "OpenWork Computer Use", ours: !query.has("theirs") }
  const base = { enabled: true, entry, targetId, targets, placement: local ? "local" : "remote" } satisfies Partial<ComputerStatus>
  if (!local) return { ...base, readiness: "ready", detail: "Ready" }
  if (state === "unsupported") return { ...base, readiness: "unsupported", detail: "This Mac requires macOS 14 or later for Computer Use." }
  if (state === "unavailable") return { ...base, readiness: "unavailable", detail: "The Computer Use helper is missing from this OpenWork build. Rebuild or reinstall OpenWork." }
  const ready = granted.accessibility && granted.screenRecording
  return {
    ...base,
    permissions: { ...granted },
    readiness: ready ? "ready" : "setup-required",
    detail: ready ? "Computer Use is ready." : "Computer Use needs permission. Open setup to review access.",
  }
}

async function invoke(command: string, ...args: unknown[]) {
  switch (command) {
    case "computerStatus":
      if (state === "checking") return new Promise(() => {})
      if (state === "failed") throw new Error("The helper did not answer.")
      return status()
    case "computerChoose":
      if (typeof args[0] === "string") targetId = args[0]
      return status()
    case "computerSetup":
    case "computerResetPermission":
      return { setupId: "fixture" }
    case "computerDismissSetup":
      return null
    case "computerListFileGrants":
      if (query.get("grants") === "failed") throw new Error("The account could not be read.")
      return { enabled: query.get("grants") !== "off", grants }
    case "computerListPrivateValues":
      if (values === "failed") throw new Error("The account could not be read.")
      return structuredClone(privateValues)
    case "computerSetPrivateValueAsk": {
      const dial = args[0]
      if (dial !== "every_time" && dial !== "per_chat" && dial !== "remember" || dial === "remember" && capped) return { ok: false }
      privateValues.ask = { ...privateValues.ask, dial }
      return { ok: true }
    }
    case "computerSetPrivateValueSwitch":
      if ((args[0] === "commands" || args[0] === "paste" || args[0] === "keep") && typeof args[1] === "boolean") privateValues.switches = { ...privateValues.switches, [args[0]]: args[1] }
      return { ok: true }
    case "computerRemovePrivateValue":
      if (args[0] === "always" || args[0] === "grant") privateValues.always = privateValues.always.filter((entry) => entry.id !== args[1])
      else if (args[0] === "remembered") privateValues.remembered = privateValues.remembered.filter((entry) => entry.id !== args[1])
      else if (args[0] === "source") privateValues.terminal = { ...privateValues.terminal, programs: privateValues.terminal.programs.filter((entry) => entry.id !== args[1]), commands: privateValues.terminal.commands.filter((entry) => entry.id !== args[1]) }
      else if (args[0] === "kept") privateValues.kept = privateValues.kept.filter((entry) => entry.id !== args[1])
      privateValues.secrets = privateValues.secrets.map((secret) => {
        if (args[0] === "ask_anyway" && args[1] === secret.id) return { ...secret, askAnyway: undefined }
        const uses = secret.uses.filter((use) => {
          const kind = use.kind === "exact" ? "always" : use.kind === "always" || use.kind === "chat" ? "grant" : use.kind
          return !(use.removable && kind === args[0] && use.id === args[1])
        })
        return { ...secret, uses }
      }).filter((secret) => secret.uses.length > 0 || secret.askAnyway)
      return { ok: true }
    case "computerRemoveFileGrant":
      grants = grants.filter((grant) => grant.id !== args[0])
      return { ok: true }
    default:
      throw new Error(`The fixture has no ${command}`)
  }
}
Reflect.set(window, "__OPENWORK_ELECTRON__", { invokeDesktop: invoke })

function SystemSettings() {
  return (
    <div className="flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
      <span className="text-sm font-medium">System Settings stand-in</span>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => { granted.accessibility = true }}>Turn on Accessibility in macOS</Button>
        <Button variant="outline" size="sm" onClick={() => { granted.screenRecording = true }}>Turn on Screen Recording in macOS</Button>
      </div>
    </div>
  )
}

const root = document.getElementById("root")
if (!root) throw new Error("Fixture root missing")
createRoot(root).render(
  <TooltipProvider>
    <div className="flex h-screen bg-background text-foreground">
      <SettingsContent>
        {query.has("controls") ? <SystemSettings /> : null}
        <SettingsPanel>
          <SettingsPanelHeading>
            <SettingsPanelTitle>{layers || capped ? "Permissions" : "Computer use"}</SettingsPanelTitle>
            {layers || capped ? null : <SettingsPanelDescription>Let the agent use apps on this computer</SettingsPanelDescription>}
          </SettingsPanelHeading>
        </SettingsPanel>
        {layers || capped ? null : <><ComputerUseSettings enabled={state !== "off"} /><RememberedFileSharing /></>}
        <QueryClientProvider client={new QueryClient()}><SettingsStack><PrivateValues /></SettingsStack></QueryClientProvider>
      </SettingsContent>
    </div>
  </TooltipProvider>,
)
