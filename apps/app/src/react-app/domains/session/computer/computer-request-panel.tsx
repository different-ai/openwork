import { useId, useRef, useState } from "react"
import { ChevronRight, EyeOff, KeyRound, Lock, Monitor, SquareTerminal } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { PrivateValueWhy, revealHidden as revealPrivateText, visiblePrivateValueText } from "./private-value-why"
import { PrivateValueSplitButton, privateValuePrimary } from "./private-value-split-button"
import { useLocation, useNavigate } from "react-router"
import type { PrivateValueFill, PrivateValueUse, ComputerRequest } from "@openwork/types/desktop-ipc"

import { desktopBridge } from "@/app/lib/desktop"
import { SecretField, type SecretFieldHandle } from "@/components/secret-field"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { settingsNavigationFromPathname } from "@/react-app/shell/workspace-routes"

import { browserSecretKindLabel } from "../panel/browser-secrets"
import { usePrivateInputCleared } from "./computer-store"

function appLabel(appId: string | undefined) {
  const name = appId?.split(".").filter(Boolean).at(-1)
  return name && name.length <= 48 ? name : "a Mac app"
}

const SCRIPT_APPS = { applescript: "AppleScript", jxa: "JavaScript for Automation", blender: "Blender" } as const

const revealHidden = (text: string) => revealPrivateText(text, false)

function ScriptCode({ code, label }: { code: string; label: string }) {
  const { parts, hidden } = revealHidden(code)
  return (
    <>
      {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-script-hidden">This script has {hidden === 1 ? "1 hidden character" : `${hidden} hidden characters`}, shown as &lt;U+…&gt;. Don't run it unless you expected them.</div> : null}
      <pre dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="mt-2 max-h-48 overflow-auto rounded-lg border border-dls-border bg-dls-hover p-2 font-mono text-[12px] leading-5 text-dls-text whitespace-pre-wrap break-words" data-testid="session-computer-script" aria-label={label}>{parts}</pre>
    </>
  )
}

function ScriptRequest({ sessionId, request, script }: { sessionId: string; request: ComputerRequest; script: NonNullable<ComputerRequest["script"]> }) {
  const name = SCRIPT_APPS[script.app]
  const [busy, setBusy] = useState<"allow" | "dismiss" | null>(null)
  const [error, setError] = useState("")

  async function answer(next: "allow" | "dismiss") {
    if (busy) return
    setBusy(next)
    setError("")
    try {
      await desktopBridge.computerAnswerRequest({ sessionId, answer: next, id: request.id })
    } catch (cause) {
      setError(`That wasn't saved. ${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason="script">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            <Monitor size={16} strokeWidth={1.9} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-dls-text">Run a {name} script?</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">It runs on {request.computer} as you and can change your files and apps.</div>
            <ScriptCode code={script.code} label={`${name} script`} />
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-script-dismiss" onClick={() => void answer("dismiss")}>Don't run</Button>
          <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-script-run" onClick={() => void answer("allow")}>Run</Button>
        </div>
      </div>
    </div>
  )
}

function FilesRequest({ sessionId, request, files }: { sessionId: string; request: ComputerRequest; files: NonNullable<ComputerRequest["files"]> }) {
  const [busy, setBusy] = useState<"allow" | "always" | "dismiss" | "remember" | null>(null)
  const [error, setError] = useState("")

  async function answer(next: "allow" | "always" | "dismiss" | "remember") {
    if (busy) return
    setBusy(next)
    setError("")
    try {
      await desktopBridge.computerAnswerRequest({ sessionId, answer: next, id: request.id })
    } catch (cause) {
      setError(`That wasn't saved. ${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  const count = files.names.length
  const saving = files.save === true && count === 1 ? files.names[0]! : null
  const savingName = saving?.slice(saving.lastIndexOf("/") + 1)
  const savingFolder = saving ? saving.slice(0, saving.lastIndexOf("/")).split("/").pop() || "/" : null
  const shown = files.names.map(revealHidden)
  const hidden = shown.reduce((sum, name) => sum + name.hidden, 0)
  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason="files">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            <Monitor size={16} strokeWidth={1.9} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-dls-text" title={saving ?? undefined}>{saving ? `Save ${savingName} to ${savingFolder} from ${files.app}?` : count ? `Give ${count === 1 ? "this file" : `these ${count} files`} to ${files.app}?` : `Let the agent look through your files for ${files.app}?`}</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{saving
              ? `The agent chose where ${files.app} saves on ${request.computer}.`
              : count
              ? `The agent chose ${count === 1 ? "it" : "them"} on ${request.computer}. ${files.app} can upload what it receives.`
              : `${files.app} opened a file panel on ${request.computer}. The agent sees the file names it shows, and asks again before handing any file over.`}</div>
            {files.canRemember && files.site ? <div className="mt-1 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-files-remember-scope">Choosing a folder remembers file sharing with {files.site} from that folder across chats and Slack tasks on this computer. A system folder picker opens next. Remove permission in Settings → Computer use.</div> : null}
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-files-hidden">These names have {hidden === 1 ? "1 hidden character" : `${hidden} hidden characters`}, shown as &lt;U+…&gt;. Don't give them unless you expected that.</div> : null}
            {count ? <ul dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="mt-2 max-h-32 overflow-auto rounded-lg border border-dls-border bg-dls-hover p-2 font-mono text-[12px] leading-5 text-dls-text" data-testid="session-computer-files">
              {shown.map((name, index) => <li key={index} className="break-all">{name.parts}</li>)}
            </ul> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-files-dismiss" onClick={() => void answer("dismiss")}>{saving ? "Don't save" : count ? "Don't give" : "Don't allow"}</Button>
          {count && !saving && request.standing !== false ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always"} data-testid="session-computer-files-always" onClick={() => void answer("always")}>Always give files to {files.app} in this chat</Button> : null}
          {files.canRemember ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "remember"} data-testid="session-computer-files-remember" onClick={() => void answer("remember")}>Choose folder and remember</Button> : null}
          <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-files-allow" onClick={() => void answer("allow")}>{saving ? "Save" : count ? `Give ${count === 1 ? "file" : "files"}` : "Allow"}</Button>
        </div>
      </div>
    </div>
  )
}

function CredentialRequest({ sessionId, request, credential }: { sessionId: string; request: ComputerRequest; credential: NonNullable<ComputerRequest["credential"]> }) {
  const [busy, setBusy] = useState<"allow" | "always" | "dismiss" | null>(null)
  const [error, setError] = useState("")

  async function answer(next: "allow" | "always" | "dismiss") {
    if (busy) return
    setBusy(next)
    setError("")
    try {
      await desktopBridge.computerAnswerRequest({ sessionId, answer: next, id: request.id })
    } catch (cause) {
      setError(`That wasn't saved. ${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  const site = credential.site?.replace(/^https:\/\//, "")
  const name = !site && credential.app && credential.app !== credential.appId ? revealHidden(credential.app) : null
  const id = revealHidden(site ?? credential.appId ?? credential.app ?? "this app")
  const hidden = id.hidden + (name?.hidden ?? 0)
  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason="credential">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            <Monitor size={16} strokeWidth={1.9} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-dls-text">Enter your password or code {site ? "on" : "in"} <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="break-all font-mono" data-testid="session-computer-credential-site">{name ? <>{name.parts} (</> : null}{id.parts}{name ? ")" : null}</span>?</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{site
              ? "The agent types what you gave it into this site's sign-in field. Check the address is the site you meant; any other site asks again."
              : `The agent types what you gave it into this app on ${request.computer}. It asks again each time.`}</div>
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-credential-hidden">This name has {hidden === 1 ? "1 hidden character" : `${hidden} hidden characters`}, shown as &lt;U+…&gt;. Don't enter anything unless you expected that.</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>Don't enter</Button>
          {request.standing !== false ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always"} data-testid="session-computer-credential-always" onClick={() => void answer("always")}>Always for this site in this chat</Button> : null}
          <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>Enter</Button>
        </div>
      </div>
    </div>
  )
}

const SECRET_FIELDS = new Map([
  ["password", "a password field"],
  ["text", "a text field"],
  ["email", "an email field"],
  ["tel", "a phone number field"],
  ["url", "a web address field"],
  ["search", "a search field"],
  ["textarea", "a multi-line text field"],
])

function SecretRequest({ sessionId, request, site, secret }: { sessionId: string; request: ComputerRequest; site: string | undefined; secret: NonNullable<NonNullable<ComputerRequest["credential"]>["secret"]> }) {
  const [busy, setBusy] = useState<"allow" | "dismiss" | null>(null)
  const [error, setError] = useState("")

  async function answer(next: "allow" | "dismiss") {
    if (busy) return
    setBusy(next)
    setError("")
    try {
      await desktopBridge.computerAnswerRequest({ sessionId, answer: next, id: request.id })
    } catch (cause) {
      setError(`That wasn't saved. ${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  const label = revealHidden(secret.label)
  const where = site ? revealHidden(site) : null
  const hidden = label.hidden + (where?.hidden ?? 0)
  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason="credential" data-credential="secret">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            <KeyRound size={16} strokeWidth={1.9} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-dls-text">
              Fill “<span dir="auto" style={{ unicodeBidi: "isolate" }} className="break-words" data-testid="session-computer-credential-secret-label">{label.parts}</span>”
              {where ? <> on <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="break-all font-mono" data-testid="session-computer-credential-site">{where.parts}</span></> : null}?
            </div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-field">{browserSecretKindLabel(secret.kind)}, into {SECRET_FIELDS.get(secret.field) ?? "a field on this page"}.</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{where
              ? "OpenWork fills it without showing it to the agent, and sends it only to the sites you allowed for it. Check the address is the site you meant."
              : "OpenWork can't tell which site this is for, so it won't be filled."}</div>
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-credential-hidden">This request has {hidden === 1 ? "1 hidden character" : `${hidden} hidden characters`}, shown as &lt;U+…&gt;. Don't fill it unless you expected that.</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>Don't fill</Button>
          {where ? <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>Fill</Button> : null}
        </div>
      </div>
    </div>
  )
}

const VALUE_FIELDS = new Map([...SECRET_FIELDS, ["number", "a number field"]])

function shellQuotedLine(command: string[]) {
  return command.map((part) => part !== "" && /^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`).join(" ")
}

function valuePlace(field: string) {
  if (field.startsWith("file in $")) return `In a private file, its path in ${field.slice("file in ".length)}`
  if (field.startsWith("$")) return `As ${field}`
  if (field.startsWith("header ")) return `In the ${field.slice("header ".length)} header`
  return "In the request body"
}

function ValuesRequest({ sessionId, request, site, use, fills }: { sessionId: string; request: ComputerRequest; site: string | undefined; use: PrivateValueUse | undefined; fills: PrivateValueFill[] }) {
  const [busy, setBusy] = useState<"allow" | "always" | "always_everywhere" | "dismiss" | null>(null)
  const [error, setError] = useState("")
  const [switched, setSwitched] = useState<boolean[]>(() => fills.map(() => false))
  const [filled, setFilled] = useState<boolean[]>(() => fills.map(() => false))
  const [keep, setKeep] = useState<boolean[]>(() => fills.map(() => false))
  const [remember, setRemember] = useState<boolean[]>(() => fills.map(() => false))
  const handles = useRef<Array<SecretFieldHandle | null>>([])
  const formId = useId()
  const at = (index: number, value: boolean) => (current: boolean[]) => current.map((item, position) => position === index ? value : item)

  const swapped = fills.map((fill, index) => fill.command !== undefined && switched[index] === true)
  const needed = fills.map((fill) => fill.unlock === undefined || fills.some((row, index) => row.command !== undefined && row.needs === fill.unlock && row.command[0] === fill.program && !swapped[index]))
  const typed = fills.map((fill, index) => needed[index] === true && (fill.ask === undefined ? switched[index] === true : fill.kept !== true || switched[index] === true))
  const pasting = typed.some(Boolean)
  const ready = typed.every((needed, index) => !needed || filled[index] === true)

  const decision = request.credential?.decision
  const revealHidden = (text: string) => revealPrivateText(text, Boolean(decision))
  const canRemember = !decision && request.credential?.remember === true
  const remembering = fills.map((fill, index) => canRemember && remember[index] === true && fill.command !== undefined && fill.remembered !== true && !typed[index])

  async function answer(next: "allow" | "always" | "always_everywhere" | "dismiss") {
    if (busy || (next !== "dismiss" && !ready)) return
    setBusy(next)
    setError("")
    try {
      const given = next !== "dismiss" && pasting
        ? { values: typed.map((needed, index) => needed ? handles.current[index]?.take() ?? null : null), keep: typed.map((needed, index) => needed && (decision ? next !== "allow" : keep[index] === true && fills[index]?.ask !== undefined)) }
        : {}
      const remembered = next !== "dismiss" && remembering.some(Boolean) ? { remember: remembering } : {}
      await desktopBridge.computerAnswerRequest({ sessionId, answer: next, id: request.id, ...given, ...remembered })
    } catch (cause) {
      setError(decision ? "That wasn't saved." : `That wasn't saved. ${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  const where = use ? revealHidden(use.kind === "run" ? shellQuotedLine(use.command) : `${use.method} ${use.url}`) : site ? revealHidden(site.replace(/^https:\/\//, "")) : null
  const shown = fills.map((fill) => ({
    source: revealHidden(fill.ask === undefined ? shellQuotedLine(fill.command) : fill.ask),
    field: fill.field === undefined ? "" : use ? valuePlace(fill.field) : VALUE_FIELDS.get(fill.field) ?? "a field on this page",
    program: fill.unlock === undefined ? null : revealHidden(fill.program),
  }))
  const sealed = use?.kind === "request" ? (use.seal ?? []).map((entry) => ({ name: entry.name, from: entry.from, for: revealHidden(entry.for.replace(/^https:\/\//, "")) })) : []
  const hidden = shown.reduce((total, fill) => total + fill.source.hidden + (fill.program?.hidden ?? 0), (where?.hidden ?? 0) + sealed.reduce((total, entry) => total + entry.for.hidden, 0))
  const canPaste = request.credential?.paste !== false
  const canKeep = request.credential?.keep !== false
  const fields = fills.filter((fill) => fill.unlock === undefined).length
  const one = fields === 1
  const running = fills.filter((fill, index) => fill.command !== undefined && !typed[index]).length
  const keyed = fills.some((fill, index) => fill.unlock !== undefined && needed[index] === true)
  const pastingField = fills.some((fill, index) => fill.unlock === undefined && typed[index] === true)
  const manualInput = decision && where && canPaste && !hidden && !sealed.length && !decision.notice && !keyed && fills.length > 0
    && fills.every((fill, index) => fill.ask !== undefined && !fill.kept && typed[index])
    && decision.offers.some(offer => offer.scope === "once" && offer.available)
  function pasteControl(fill: PrivateValueFill, index: number) {
    if (!where || !typed[index]) return null
    const label = fill.ask === undefined ? `Paste the value for ${shown[index]?.field}` : `Paste ${fill.ask}`
    return <SecretField id={`${formId}-${index}`} label={visiblePrivateValueText(label)} labelHidden placeholder={fill.unlock ? "Paste the key here" : "Paste it here"} multiline={fill.field === "textarea"}
      disabled={busy !== null} testId="session-computer-credential-paste" className="min-w-0 max-w-full bg-dls-surface [&_input]:min-w-0" handleRef={(handle) => { handles.current[index] = handle }}
      onValueChange={(has) => setFilled(at(index, has))} onSubmit={decision && !manualInput ? undefined : () => void answer("allow")} />
  }

  function switchControl(fill: PrivateValueFill, index: number) {
    if (!where || !canPaste || (fill.ask !== undefined && !fill.kept)) return null
    return <div><Button type="button" variant="link" size="sm" className={decision ? "h-auto p-0 text-xs font-normal text-dls-secondary underline decoration-dls-border underline-offset-2 hover:text-dls-text" : "h-auto p-0 text-[12px]"} disabled={busy !== null} data-testid="session-computer-credential-switch" onClick={() => {
      if (decision && fill.needs && !swapped[index] && !fills.some((other, i) => i !== index && !swapped[i] && other.needs === fill.needs && other.command?.[0] === fill.command?.[0])) {
        fills.forEach((row, position) => { if (row.unlock === fill.needs && row.program === fill.command?.[0]) handles.current[position]?.clear() })
      }
      setSwitched(at(index, switched[index] !== true)); setFilled(at(index, false))
    }}>{fill.ask !== undefined ? (typed[index] ? "Use the one you kept" : "Paste a different one") : (typed[index] ? "Run the command instead" : "Paste it instead")}</Button></div>
  }

  if (manualInput) {
    return <section data-testid="session-computer-request" data-reason="credential" data-credential="values" aria-labelledby={`${formId}-title`} className="space-y-3 border-b border-dls-border px-4 py-3" onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      void answer("dismiss")
    }}>
      <div className="space-y-1 wrap-anywhere">
        <h3 id={`${formId}-title`} data-testid="session-computer-credential-title" className="text-sm font-medium">{one ? shown[0]?.source.parts : "Private inputs"}</h3>
        <p dir="ltr" data-testid="session-computer-credential-site" className="max-h-24 overflow-auto text-xs text-dls-secondary">{use?.kind === "run" ? "Run once: " : use ? "Send once: " : "Fill once on "}{where.parts}</p>
      </div>
      {fills.map((fill, index) => <div key={index} className="space-y-1 text-xs wrap-anywhere">
        {!one && <label htmlFor={`${formId}-${index}`}>{shown[index]?.source.parts}</label>}
        {use && <p className="text-dls-secondary">{shown[index]?.field}</p>}
        {pasteControl(fill, index)}
      </div>)}
      {decision.lock && <p className="text-xs text-dls-secondary">{revealHidden(decision.lock).parts}</p>}
      {error && <p role="alert" className="text-xs text-red-11">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto flex items-center gap-1.5 text-xs text-dls-secondary"><Lock className="size-3.5" aria-hidden="true" />Hidden from the agent</span>
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>Cancel</Button>
        <Button type="button" size="sm" disabled={!ready || busy !== null} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>{use?.kind === "run" ? "Run once" : use ? "Send once" : "Continue"}</Button>
      </div>
    </section>
  }

  if (decision) {
    const { title, suggested, notice, lock } = decision
    const offers = swapped.some(Boolean)
      ? decision.offers.map((offer) => offer.scope === "once" ? offer : { ...offer, available: false, lockedReason: "A value pasted in place of a command is used once." })
      : decision.offers
    const primary = privateValuePrimary(offers, suggested)
    const choose = (scope: typeof suggested) => void answer(scope === "once" ? "allow" : scope === "chat" ? "always" : "always_everywhere")
    const Icon = title.action === "run" ? SquareTerminal : KeyRound
    const entries = fills.flatMap((fill, index) => fill.unlock === undefined ? [{ fill, index }] : [])
    return <section data-testid="session-computer-request" data-reason="credential" data-credential="values" tabIndex={0} aria-labelledby={`${formId}-title`}
      className="border-b border-dls-border px-4 py-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onKeyDown={(event) => {
        if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const target = event.target
        if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target) || event.currentTarget.querySelector('[aria-haspopup][aria-expanded="true"]')) return
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); void answer("dismiss") }
        if (event.key === "Enter" && primary && where && ready && !target.closest('button,a,input,textarea,select,[contenteditable],[role="button"]')) { event.preventDefault(); event.stopPropagation(); choose(primary.scope) }
      }}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary"><Icon size={16} strokeWidth={1.5} aria-hidden="true" /></div>
        <div className="@container min-w-0 flex-1 space-y-1.5 text-[12px] leading-5 wrap-anywhere text-dls-secondary">
          <h3 id={`${formId}-title`} data-testid="session-computer-credential-title" className="text-[13px] font-medium text-dls-text">
            Use {title.secrets.length > 2 ? `${title.secrets.length} private values` : title.secrets.map((name, i) => <span key={i}>{i > 0 && " and "}<code>{revealHidden(name).parts}</code></span>)} to {title.action === "run" ? "run" : title.action === "send" ? "send a request to" : title.field ? <>fill the {revealHidden(title.field).parts} field on</> : "fill a field on"} <code dir="ltr" data-testid="session-computer-credential-site">{revealHidden(title.place).parts}</code>?
          </h3>
          {one ? <p>{revealHidden(decision.state).parts}</p> : <ul className="grid grid-cols-2 gap-x-3 divide-y divide-dls-border @sm:grid-cols-[repeat(3,minmax(0,1fr))_max-content]" data-testid="session-computer-credential-fills">
            {entries.map(({ fill, index }, order) => <li key={index} data-testid="session-computer-credential-fill" className="col-span-full grid grid-cols-subgrid items-baseline py-1">
              <code className="text-dls-text">{revealHidden(title.secrets[order] ?? "").parts}</code>
              <span>{typed[index] ? "A value you paste" : fill.command ? <>From {revealHidden(fill.command[0]?.split(/[\\/]/).at(-1) ?? "").parts}</> : "Kept in this chat"}</span>
              <code>{revealHidden(title.place).parts}</code>
              {!typed[index] && switchControl(fill, index)}
            </li>)}
          </ul>}
          {notice && <p data-testid={notice.tone === "warning" ? "session-computer-credential-hidden" : undefined} className={notice.tone === "warning" ? "font-medium text-amber-11" : undefined}>{revealHidden(notice.text).parts}</p>}
          {lock && <p data-testid="session-computer-credential-lock" className="flex items-start gap-1.5 text-dls-secondary"><Lock className="mt-1 size-3 shrink-0" aria-hidden="true" />{revealHidden(lock).parts}</p>}
          <ul data-testid={one ? "session-computer-credential-fills" : undefined} className="space-y-1.5 empty:hidden">
            {fills.map((fill, index) => {
              if (!needed[index]) return null
              const key = fill.unlock !== undefined
              const field = pasteControl(fill, index)
              const toggle = one || key || field ? switchControl(fill, index) : null
              if (!field && !toggle && !key) return null
              const name = fill.ask ?? title.secrets[entries.findIndex((entry) => entry.index === index)] ?? ""
              return <li key={index} data-testid={one || key ? "session-computer-credential-fill" : undefined} data-row={key ? "key" : "field"} data-source={typed[index] ? "paste" : fill.command ? "command" : "kept"} className="space-y-1">
                {(field || key || !one) && <label htmlFor={field ? `${formId}-${index}` : undefined} className="font-medium text-dls-text">{revealHidden(name).parts}</label>}
                {key && <p>Given to <code>{revealHidden(fill.program).parts}</code> as <code>{revealHidden(fill.unlock).parts}</code></p>}
                {field}{toggle}
              </li>
            })}
          </ul>
          <Collapsible>
            <CollapsibleTrigger data-testid="session-computer-credential-details" className="group inline-flex items-center gap-1 rounded-sm hover:text-dls-text focus-visible:ring-2 focus-visible:ring-ring"><ChevronRight className="size-3.5 group-data-panel-open:rotate-90" aria-hidden="true" />Technical details</CollapsibleTrigger>
            <CollapsibleContent><div className="my-1 space-y-1.5 border-l border-dls-border pl-3">
              <code className="block whitespace-pre-wrap text-dls-text" dir="ltr">{where?.parts}</code>
              {fills.map((fill, index) => <div key={index}>{fill.command && <code className="block whitespace-pre-wrap" dir="ltr">{shown[index]?.source.parts}</code>}
                {fill.field !== undefined && <p>{revealHidden(`${use ? "" : "Into "}${shown[index]?.field ?? ""}`).parts}</p>}
                {fill.needs && <p>Unlock with <code>{revealHidden(fill.needs).parts}</code></p>}
              </div>)}
              {sealed.map((entry) => <p key={entry.name}>Keep <code>{revealHidden(entry.name).parts}</code> from <code>{revealHidden(entry.from).parts}</code> for <code>{entry.for.parts}</code> in this chat.</p>)}
            </div></CollapsibleContent>
          </Collapsible>
          <div className="flex flex-wrap items-center justify-between gap-x-3"><p className="flex items-center gap-1.5" data-testid="session-computer-credential-unseen"><EyeOff className="size-3.5" aria-hidden="true" />The model never sees {one && !keyed ? "this value" : "these values"}.</p><PrivateValueWhy trace={decision.trace} changedBy={decision.changedBy} /></div>
          {error && <p role="alert" className="text-red-11">{error}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} data-testid="session-computer-credential-dismiss" className="text-dls-secondary" onClick={() => void answer("dismiss")}>Don't allow <kbd aria-hidden="true" className="font-mono text-xs opacity-65">esc</kbd></Button>
        <PrivateValueSplitButton offers={offers} suggested={suggested} lock={lock} busy={busy !== null} disabled={!ready || !where} onChoose={choose} />
      </div>
    </section>
  }
  const sent = use?.kind === "request"
  const explained = use ? (sent
      ? `OpenWork gets each value${running > 0 ? `, running ${running === 1 ? "the command" : "the commands"} on ${request.computer} as you,` : ""} and sends this one request with them. The agent sees the answer with every value hidden. Check the address is the site you meant.`
      : `OpenWork gets each value${running > 0 ? `, running ${running === 1 ? "the command that prints it" : "the commands that print them"},` : ""} and runs this command on ${request.computer} as you with them. The agent chose it and sees what it prints with every value hidden. Approve only what you recognize.`)
    : !where ? "OpenWork can't tell which site this is for, so nothing will be filled."
    : running > 0 && keyed && !pastingField ? `OpenWork runs ${one ? "it" : "each one"} on ${request.computer} as you, with the key ${pasting ? "you paste here" : "you kept for this chat"}, and types the result into the field. The agent chose the command. Approve only what you recognize.`
    : !pasting && running > 0 ? `OpenWork runs ${one ? "it" : "each one"} on ${request.computer} as you and types the result into the field. The agent chose the command. Approve only what you recognize.`
    : running > 0 ? `OpenWork runs each command on ${request.computer} as you and types what it prints, and types what you paste here. Approve only what you recognize.`
    : pasting ? `Paste ${one ? "it" : "each one"} here. OpenWork types ${one ? "it" : "them"} into the page. Check the address is the site you meant.`
    : `OpenWork types what you kept for this chat into the page. Check the address is the site you meant.`
  const keptUse = use !== undefined && fills.some((fill) => fill.unlock === undefined && fill.ask !== undefined && fill.kept === true)
  const always = where !== null && request.standing !== false && !pasting
  const everywhere = always && request.credential?.everywhere === true
  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason="credential" data-credential="values">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            {running > 0 ? <SquareTerminal size={16} strokeWidth={1.9} /> : <KeyRound size={16} strokeWidth={1.9} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-dls-text" data-testid="session-computer-credential-title">
              {use ? (sent ? <>Send {one ? "a private value" : `${fields} private values`} in this request?</> : <>Run this command with {one ? "a private value" : `${fields} private values`}?</>) : (
                <>{running > 0 && !pastingField
                  ? <>Run {one ? "this command" : `these ${fields} commands`} and fill what {one ? "it prints" : "they print"}</>
                  : <>Fill {one ? "this field" : `these ${fields} fields`}</>}
                {where ? <> on <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="wrap-anywhere font-mono" data-testid="session-computer-credential-site">{where.parts}</span></> : null}?</>)}
            </div>
            {use && where ? <code dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="mt-1 block whitespace-pre-wrap wrap-anywhere rounded-lg border border-dls-border bg-dls-hover px-2 py-1 font-mono text-[12px] leading-5 text-dls-text" data-testid="session-computer-credential-use" data-use={use.kind}>{where.parts}</code> : null}
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{explained}</div>
            {sealed.length ? (
              <div className="mt-2 rounded-lg border border-dls-border bg-dls-hover p-2 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-seal">
                <div className="font-medium text-dls-text">Keeps from the answer, hidden from the agent, for this chat</div>
                <ul className="mt-1 flex flex-col gap-1">
                  {sealed.map((entry) => (
                    <li key={entry.name} data-testid="session-computer-credential-seal-row">
                      <span className="font-mono text-dls-text">{entry.name}</span> from <span className="font-mono">{entry.from}</span>, sent only to <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="wrap-anywhere font-mono">{entry.for.parts}</span> when you approve
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <ul className="mt-2 flex max-h-72 flex-col gap-3 overflow-auto rounded-lg border border-dls-border bg-dls-hover p-2" data-testid="session-computer-credential-fills">
              {fills.map((fill, index) => {
                const row = shown[index]
                if (!row) return null
                const asked = fill.ask !== undefined
                const keptHere = asked && fill.kept === true
                const key = fill.unlock !== undefined
                if (key && needed[index] !== true) return null
                return (
                  <li key={index} className="flex min-w-0 flex-col gap-1" data-testid="session-computer-credential-fill" data-row={key ? "key" : "field"} data-source={typed[index] ? "paste" : asked ? "kept" : "command"}>
                    {asked
                      ? <div dir="auto" style={{ unicodeBidi: "isolate" }} className="break-words text-[12px] font-medium leading-5 text-dls-text" data-testid="session-computer-credential-ask">{row.source.parts}</div>
                      : <code dir="ltr" style={{ unicodeBidi: "bidi-override" }} className={`block whitespace-pre-wrap wrap-anywhere font-mono text-[12px] leading-5 ${typed[index] ? "text-dls-secondary line-through" : "text-dls-text"}`} data-testid="session-computer-credential-command">{row.source.parts}</code>}
                    {key
                      ? <div className="text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-field">Given to <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="wrap-anywhere font-mono">{row.program?.parts}</span> as <span className="font-mono">{fill.unlock}</span>, for this run only{keptHere && !typed[index] ? ", from what you kept for this chat" : ""}</div>
                      : <div className="text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-field">{use ? row.field : <>Into {row.field}</>}{keptHere && !typed[index] ? ", from what you kept for this chat" : ""}{fill.needs !== undefined && !typed[index] ? <>, with <span className="font-mono">{fill.needs}</span> set</> : null}</div>}
                    {pasteControl(fill, index)}
                    {!asked && !key && fill.remembered === true && !typed[index] ? (
                      <div className="text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-remembered">You asked OpenWork to remember this command. You are still asked before each use.</div>
                    ) : null}
                    {where && canRemember && !asked && !key && fill.remembered !== true && !typed[index] ? (
                      <label className="flex items-center gap-2 text-[12px] leading-5 text-dls-secondary">
                        <Checkbox checked={remember[index] === true} disabled={busy !== null} data-testid="session-computer-credential-remember" onCheckedChange={(checked) => setRemember(at(index, checked === true))} />
                        Remember this command for other chats. It is listed in Settings, and you are still asked each time.
                      </label>
                    ) : null}
                    {where && typed[index] && asked && canKeep ? (
                      <label className="flex items-center gap-2 text-[12px] leading-5 text-dls-secondary">
                        <Checkbox checked={keep[index] === true} disabled={busy !== null} data-testid="session-computer-credential-keep" onCheckedChange={(checked) => setKeep(at(index, checked === true))} />
                        Keep for this chat, in memory only
                      </label>
                    ) : null}
                    {switchControl(fill, index)}
                  </li>
                )
              })}
            </ul>
            {where ? (
              <div className="mt-2 flex items-start gap-1.5 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-unseen">
                <EyeOff size={14} strokeWidth={1.9} className="mt-[3px] shrink-0" aria-hidden="true" />
                <span>
                  The model never sees {fills.length === 1 ? "this value" : "these values"}.
                  {always ? <span data-testid="session-computer-credential-covered"> Always covers exactly {use ? (sent ? "this request" : "this command") : one ? "this source into this field on this site" : "these sources into these fields on this site"}{keptUse ? (fields === 1 ? " with the value you kept" : " with the values you kept") : ""}, and nothing else.{everywhere ? " In every chat, it is kept on this computer until you remove it in Settings." : ""}</span> : null}
                </span>
              </div>
            ) : null}
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-credential-hidden">This request has {hidden === 1 ? "1 hidden character" : `${hidden} hidden characters`}, shown as &lt;U+…&gt;. Don't {running > 0 ? "run" : "fill"} it unless you expected that.</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>{use ? (sent ? "Don't send" : "Don't run") : running > 0 && !pastingField ? "Don't run" : "Don't fill"}</Button>
          {everywhere ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always_everywhere"} data-testid="session-computer-credential-always-everywhere" onClick={() => void answer("always_everywhere")}>Always, in every chat</Button> : null}
          {always ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always"} data-testid="session-computer-credential-always" onClick={() => void answer("always")}>{!use ? "Always for this site in this chat" : sent ? "Always for this request in this chat" : "Always for this command in this chat"}</Button> : null}
          {where ? <Button type="button" size="sm" disabled={busy !== null || !ready} aria-busy={busy === "allow"} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>{use ? (sent ? "Send" : "Run") : running > 0 ? "Run and fill" : "Fill"}</Button> : null}
        </div>
      </div>
    </div>
  )
}

export function ComputerRequestPanel({ sessionId, request }: { sessionId: string; request: ComputerRequest }) {
  const cleared = usePrivateInputCleared(sessionId)
  const key = JSON.stringify([sessionId, request.id])
  if (request.reason === "script" && request.script) {
    return <PublicPart key={key} path="computers.request.script" value={{}}>
      <ScriptRequest sessionId={sessionId} request={request} script={request.script} />
    </PublicPart>
  }
  if (request.reason === "files" && request.files) {
    const { names, save } = request.files
    return <PublicPart key={key} path="computers.request.files" value={{ operation: save && names.length === 1 ? "save" : names.length ? "share" : "browse" }}>
      <FilesRequest sessionId={sessionId} request={request} files={request.files} />
    </PublicPart>
  }
  if (request.reason === "credential" && request.credential?.fills) {
    return <PublicPart key={`${key}\n${cleared}`} path="computers.request.privateInputs" value={{}}>
      <ValuesRequest sessionId={sessionId} request={request} site={request.credential.site} use={request.credential.use} fills={request.credential.fills} />
    </PublicPart>
  }
  if (request.reason === "credential" && request.credential?.secret) {
    return <PublicPart key={key} path="computers.request.savedSecret" value={{}}>
      <SecretRequest sessionId={sessionId} request={request} site={request.credential.site} secret={request.credential.secret} />
    </PublicPart>
  }
  if (request.reason === "credential" && request.credential) {
    return <PublicPart key={key} path="computers.request.credential" value={{}}>
      <CredentialRequest sessionId={sessionId} request={request} credential={request.credential} />
    </PublicPart>
  }
  return <SetupRequest key={key} sessionId={sessionId} request={request} />
}

function SetupRequest({ sessionId, request }: { sessionId: string; request: ComputerRequest }) {
  const remote = request.placement === "remote"
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const openSetup = () => {
    const target = settingsNavigationFromPathname(pathname, "computer")
    navigate(target.to, { state: target.state })
  }
  const [busy, setBusy] = useState<"dismiss" | null>(null)
  const [error, setError] = useState("")

  async function answer(next: "dismiss") {
    if (busy) return
    setBusy(next)
    setError("")
    try {
      await desktopBridge.computerAnswerRequest({ sessionId, answer: next })
    } catch (cause) {
      setError(`That wasn't saved. ${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason={request.reason}>
      <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            <Monitor size={16} strokeWidth={1.9} />
          </div>
          <div className="min-w-0">
            <PublicPart path="computers.request.setup.heading" value={{ label: "Set up computer use", remote }}>
              {({ label }) => <div className="text-[13px] font-medium leading-5 text-dls-text">{label}</div>}
            </PublicPart>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">
              {remote ? request.detail || `${request.computer} needs a desktop connection.` : <>Turn on the macOS permissions to continue working in {appLabel(request.appId)}.</>}
            </div>
            {request.purpose ? <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-dls-secondary">{request.purpose}</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          <PublicPart path="computers.request.setup.dismiss" value={{ disabled: busy !== null }}>
            <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-request-dismiss" onClick={() => void answer("dismiss")}>
              Not now
            </Button>
          </PublicPart>
          <PublicPart path="computers.request.setup.settings" value={{ label: "Set up" }}>
            {({ label }) => <Button type="button" size="sm" data-testid="session-computer-request-setup" onClick={openSetup}>{label}</Button>}
          </PublicPart>
        </div>
      </div>
    </div>
  )
}
