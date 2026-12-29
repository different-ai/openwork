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
import { settingsNavigationFromPathname } from "@/react-app/shell/workspace-routes"

import { browserSecretKindLabel } from "../panel/browser-secrets"
import { usePrivateInputCleared } from "./computer-store"
import { t } from "@/i18n"

function appLabel(appId: string | undefined) {
  const name = appId?.split(".").filter(Boolean).at(-1)
  return name && name.length <= 48 ? name : t("session.a_mac_app")
}

const SCRIPT_APPS = { applescript: "AppleScript", jxa: "JavaScript for Automation", blender: "Blender" } as const

const revealHidden = (text: string) => revealPrivateText(text, false)

function ScriptCode({ code, label }: { code: string; label: string }) {
  const { parts, hidden } = revealHidden(code)
  return (
    <>
      {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-script-hidden">{t("session.this_script_has_hidden_characters_shown_as", { count: hidden })}</div> : null}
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
      setError(t("session.that_wasnt_saved", { value: cause instanceof Error ? cause.message : String(cause) }))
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
            <div className="text-[13px] font-medium leading-5 text-dls-text">{t("session.run_a_script", { name })}</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{t("session.it_runs_on_as_you_and_can", { computer: request.computer })}</div>
            <ScriptCode code={script.code} label={t("session.script", { name })} />
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-script-dismiss" onClick={() => void answer("dismiss")}>{t("session.dont_run")}</Button>
          <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-script-run" onClick={() => void answer("allow")}>{t("common.run")}</Button>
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
      setError(t("session.that_wasnt_saved", { value: cause instanceof Error ? cause.message : String(cause) }))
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
            <div className="text-[13px] font-medium leading-5 text-dls-text" title={saving ?? undefined}>{saving ? t("session.save_to_from", { saving_name: String(savingName), saving_folder: String(savingFolder), app: files.app }) : count ? t("session.give_these_files_to", { count: count, app: files.app }) : t("session.let_the_agent_look_through_your_files", { app: files.app })}</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{saving
              ? t("session.the_agent_chose_where_saves_on", { app: files.app, computer: request.computer })
              : count
              ? t("session.the_agent_chose_them_on_can_upload", { count: count, computer: request.computer, app: files.app })
              : t("session.opened_a_file_panel_on_the_agent", { app: files.app, computer: request.computer })}</div>
            {files.canRemember && files.site ? <div className="mt-1 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-files-remember-scope">{t("session.choosing_a_folder_remembers_file_sharing_with", { site: files.site })}</div> : null}
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-files-hidden">{t("session.these_names_have_hidden_characters_shown_as", { count: hidden })}</div> : null}
            {count ? <ul dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="mt-2 max-h-32 overflow-auto rounded-lg border border-dls-border bg-dls-hover p-2 font-mono text-[12px] leading-5 text-dls-text" data-testid="session-computer-files">
              {shown.map((name, index) => <li key={index} className="break-all">{name.parts}</li>)}
            </ul> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-files-dismiss" onClick={() => void answer("dismiss")}>{saving ? t("session.dont_save") : count ? t("session.dont_give") : t("session.dont_allow")}</Button>
          {count && !saving && request.standing !== false ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always"} data-testid="session-computer-files-always" onClick={() => void answer("always")}>{t("session.always_give_files_to_in_this_chat", { app: files.app })}</Button> : null}
          {files.canRemember ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "remember"} data-testid="session-computer-files-remember" onClick={() => void answer("remember")}>{t("session.choose_folder_and_remember")}</Button> : null}
          <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-files-allow" onClick={() => void answer("allow")}>{saving ? t("common.save") : count ? t("session.give_files", { count: count }) : t("agents.permissions_allow")}</Button>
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
      setError(t("session.that_wasnt_saved", { value: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setBusy(null)
    }
  }

  const site = credential.site?.replace(/^https:\/\//, "")
  const name = !site && credential.app && credential.app !== credential.appId ? revealHidden(credential.app) : null
  const id = revealHidden(site ?? credential.appId ?? credential.app ?? t("session.this_app"))
  const hidden = id.hidden + (name?.hidden ?? 0)
  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent" data-testid="session-computer-request" data-reason="credential">
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-dls-secondary">
            <Monitor size={16} strokeWidth={1.9} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-dls-text">{site ? t("session.enter_your_password_or_code_on") : t("session.enter_your_password_or_code_in")} <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="break-all font-mono" data-testid="session-computer-credential-site">{name ? <>{name.parts} (</> : null}{id.parts}{name ? ")" : null}</span>?</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{site
              ? t("session.the_agent_types_what_you_gave_it_2")
              : t("session.the_agent_types_what_you_gave_it", { computer: request.computer })}</div>
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-credential-hidden">{t("session.this_name_has_hidden_characters_shown_as", { count: hidden })}</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>{t("session.dont_enter")}</Button>
          {request.standing !== false ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always"} data-testid="session-computer-credential-always" onClick={() => void answer("always")}>{t("session.always_for_this_site_in_this_chat")}</Button> : null}
          <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>{t("session.enter")}</Button>
        </div>
      </div>
    </div>
  )
}

const SECRET_FIELDS = new Map([
  ["password", "session.field_kind_password"],
  ["text", "session.field_kind_text"],
  ["email", "session.field_kind_email"],
  ["tel", "session.field_kind_tel"],
  ["url", "session.field_kind_url"],
  ["search", "session.field_kind_search"],
  ["textarea", "session.field_kind_textarea"],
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
      setError(t("session.that_wasnt_saved", { value: cause instanceof Error ? cause.message : String(cause) }))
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
              {t("session.fill")}<span dir="auto" style={{ unicodeBidi: "isolate" }} className="break-words" data-testid="session-computer-credential-secret-label">{label.parts}</span>”
              {where ? <> {t("session.on")} <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="break-all font-mono" data-testid="session-computer-credential-site">{where.parts}</span></> : null}?
            </div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-field">{t("session.into", { browser_secret_kind_label: browserSecretKindLabel(secret.kind), get: t(SECRET_FIELDS.get(secret.field) ?? "session.a_field_on_this_page") })}</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{where
              ? t("session.openwork_fills_it_without_showing_it_to")
              : t("session.openwork_cant_tell_which_site_this_is")}</div>
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-credential-hidden">{t("session.this_request_has_hidden_characters_shown_as", { count: hidden })}</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>{t("session.dont_fill")}</Button>
          {where ? <Button type="button" size="sm" disabled={busy !== null} aria-busy={busy === "allow"} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>{t("session.fill_2")}</Button> : null}
        </div>
      </div>
    </div>
  )
}

const VALUE_FIELDS = new Map([...SECRET_FIELDS, ["number", "session.field_kind_number"]])

function shellQuotedLine(command: string[]) {
  return command.map((part) => part !== "" && /^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`).join(" ")
}

function valuePlace(field: string) {
  if (field.startsWith("file in $")) return t("session.in_a_private_file_its_path_in", { field: field.slice("file in ".length) })
  if (field.startsWith("$")) return t("session.as", { field })
  if (field.startsWith("header ")) return t("session.in_the_header", { field: field.slice("header ".length) })
  return t("session.in_the_request_body")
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
      setError(decision ? t("session.that_wasnt_saved_2") : t("session.that_wasnt_saved", { value: cause instanceof Error ? cause.message : String(cause) }))
    } finally {
      setBusy(null)
    }
  }

  const where = use ? revealHidden(use.kind === "run" ? shellQuotedLine(use.command) : `${use.method} ${use.url}`) : site ? revealHidden(site.replace(/^https:\/\//, "")) : null
  const shown = fills.map((fill) => ({
    source: revealHidden(fill.ask === undefined ? shellQuotedLine(fill.command) : fill.ask),
    field: fill.field === undefined ? "" : use ? valuePlace(fill.field) : t(VALUE_FIELDS.get(fill.field) ?? "session.a_field_on_this_page"),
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
    const label = fill.ask === undefined ? t("session.paste_the_value_for", { field: shown[index]?.field }) : t("session.paste", { ask: fill.ask })
    return <SecretField id={`${formId}-${index}`} label={visiblePrivateValueText(label)} labelHidden placeholder={fill.unlock ? t("session.paste_the_key_here") : t("session.paste_it_here")} multiline={fill.field === "textarea"}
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
    }}>{fill.ask !== undefined ? (typed[index] ? t("session.use_the_one_you_kept") : t("session.paste_a_different_one_text")) : (typed[index] ? t("session.run_the_command_instead") : t("session.paste_it_instead"))}</Button></div>
  }

  if (manualInput) {
    return <section data-testid="session-computer-request" data-reason="credential" data-credential="values" aria-labelledby={`${formId}-title`} className="space-y-3 border-b border-dls-border px-4 py-3" onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      void answer("dismiss")
    }}>
      <div className="space-y-1 wrap-anywhere">
        <h3 id={`${formId}-title`} data-testid="session-computer-credential-title" className="text-sm font-medium">{one ? shown[0]?.source.parts : t("session.private_inputs")}</h3>
        <p dir="ltr" data-testid="session-computer-credential-site" className="max-h-24 overflow-auto text-xs text-dls-secondary">{use?.kind === "run" ? `${t("session.run_once")} ` : use ? `${t("session.send_once")} ` : `${t("session.fill_once_on")} `}{where.parts}</p>
      </div>
      {fills.map((fill, index) => <div key={index} className="space-y-1 text-xs wrap-anywhere">
        {!one && <label htmlFor={`${formId}-${index}`}>{shown[index]?.source.parts}</label>}
        {use && <p className="text-dls-secondary">{shown[index]?.field}</p>}
        {pasteControl(fill, index)}
      </div>)}
      {decision.lock && <p className="text-xs text-dls-secondary">{revealHidden(decision.lock).parts}</p>}
      {error && <p role="alert" className="text-xs text-red-11">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto flex items-center gap-1.5 text-xs text-dls-secondary"><Lock className="size-3.5" aria-hidden="true" />{t("session.hidden_from_the_agent")}</span>
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>{t("common.cancel")}</Button>
        <Button type="button" size="sm" disabled={!ready || busy !== null} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>{use?.kind === "run" ? t("session.run_once_2") : use ? t("session.send_once_2") : t("extensions.add_picker_continue")}</Button>
      </div>
    </section>
  }

  if (decision) {
    const { title, suggested, notice, lock } = decision
    const offers = swapped.some(Boolean)
      ? decision.offers.map((offer) => offer.scope === "once" ? offer : { ...offer, available: false, lockedReason: t("session.a_value_pasted_in_place_of_a") })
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
            {t("session.use")} {title.secrets.length > 2 ? t("session.private_values", { total: title.secrets.length }) : title.secrets.map((name, i) => <span key={i}>{i > 0 && ` ${t("session.and")} `}<code>{revealHidden(name).parts}</code></span>)} {t("session.to")} {title.action === "run" ? t("session.run_verb") : title.action === "send" ? t("session.send_a_request_to") : title.field ? <>{t("session.fill_the")} {revealHidden(title.field).parts} {t("session.field_on")}</> : t("session.fill_a_field_on")} <code dir="ltr" data-testid="session-computer-credential-site">{revealHidden(title.place).parts}</code>?
          </h3>
          {one ? <p>{revealHidden(decision.state).parts}</p> : <ul className="grid grid-cols-2 gap-x-3 divide-y divide-dls-border @sm:grid-cols-[repeat(3,minmax(0,1fr))_max-content]" data-testid="session-computer-credential-fills">
            {entries.map(({ fill, index }, order) => <li key={index} data-testid="session-computer-credential-fill" className="col-span-full grid grid-cols-subgrid items-baseline py-1">
              <code className="text-dls-text">{revealHidden(title.secrets[order] ?? "").parts}</code>
              <span>{typed[index] ? t("session.a_value_you_paste") : fill.command ? <>{t("common.from")} {revealHidden(fill.command[0]?.split(/[\\/]/).at(-1) ?? "").parts}</> : t("session.kept_in_this_chat")}</span>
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
                {key && <p>{t("session.given_to")} <code>{revealHidden(fill.program).parts}</code> {t("session.as_2")} <code>{revealHidden(fill.unlock).parts}</code></p>}
                {field}{toggle}
              </li>
            })}
          </ul>
          <Collapsible>
            <CollapsibleTrigger data-testid="session-computer-credential-details" className="group inline-flex items-center gap-1 rounded-sm hover:text-dls-text focus-visible:ring-2 focus-visible:ring-ring"><ChevronRight className="size-3.5 group-data-panel-open:rotate-90" aria-hidden="true" />{t("mcp.technical_details")}</CollapsibleTrigger>
            <CollapsibleContent><div className="my-1 space-y-1.5 border-l border-dls-border pl-3">
              <code className="block whitespace-pre-wrap text-dls-text" dir="ltr">{where?.parts}</code>
              {fills.map((fill, index) => <div key={index}>{fill.command && <code className="block whitespace-pre-wrap" dir="ltr">{shown[index]?.source.parts}</code>}
                {fill.field !== undefined && <p>{revealHidden(`${use ? "" : `${t("session.into_2")} `}${shown[index]?.field ?? ""}`).parts}</p>}
                {fill.needs && <p>{t("session.unlock_with")} <code>{revealHidden(fill.needs).parts}</code></p>}
              </div>)}
              {sealed.map((entry) => <p key={entry.name}>{t("session.keep")} <code>{revealHidden(entry.name).parts}</code> {t("session.from")} <code>{revealHidden(entry.from).parts}</code> {t("session.for_2")} <code>{entry.for.parts}</code> {t("session.in_this_chat")}</p>)}
            </div></CollapsibleContent>
          </Collapsible>
          <div className="flex flex-wrap items-center justify-between gap-x-3"><p className="flex items-center gap-1.5" data-testid="session-computer-credential-unseen"><EyeOff className="size-3.5" aria-hidden="true" />{one && !keyed ? t("session.the_model_never_sees_this_value") : t("session.the_model_never_sees_these_values")}</p><PrivateValueWhy trace={decision.trace} changedBy={decision.changedBy} /></div>
          {error && <p role="alert" className="text-red-11">{error}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} data-testid="session-computer-credential-dismiss" className="text-dls-secondary" onClick={() => void answer("dismiss")}>{t("session.dont_allow")} <kbd aria-hidden="true" className="font-mono text-xs opacity-65">esc</kbd></Button>
        <PrivateValueSplitButton offers={offers} suggested={suggested} lock={lock} busy={busy !== null} disabled={!ready || !where} onChoose={choose} />
      </div>
    </section>
  }
  const sent = use?.kind === "request"
  const explained = use ? (sent
      ? (running > 0 ? t("session.openwork_gets_each_value_running_the_commands", { count: running, computer: request.computer }) : t("session.openwork_gets_each_value_and_sends_this"))
      : (running > 0 ? t("session.openwork_gets_each_value_running_the_commands_2", { count: running, computer: request.computer }) : t("session.openwork_gets_each_value_and_runs_this", { computer: request.computer })))
    : !where ? t("session.openwork_cant_tell_which_site_this_is_2")
    : running > 0 && keyed && !pastingField ? (one ? (pasting ? t("session.openwork_runs_it_on_as_you_with", { computer: request.computer }) : t("session.openwork_runs_it_on_as_you_with_2", { computer: request.computer })) : (pasting ? t("session.openwork_runs_each_one_on_as_you", { computer: request.computer }) : t("session.openwork_runs_each_one_on_as_you_2", { computer: request.computer })))
    : !pasting && running > 0 ? (one ? t("session.openwork_runs_it_on_as_you_and", { computer: request.computer }) : t("session.openwork_runs_each_one_on_as_you_3", { computer: request.computer }))
    : running > 0 ? t("session.openwork_runs_each_command_on_as_you", { computer: request.computer })
    : pasting ? (one ? (one ? t("session.paste_it_here_openwork_types_it_into") : t("session.paste_it_here_openwork_types_them_into")) : (one ? t("session.paste_each_one_here_openwork_types_it") : t("session.paste_each_one_here_openwork_types_them")))
    : t("session.openwork_types_what_you_kept_for_this")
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
              {use ? (sent ? <>{one ? t("session.send_a_private_value_in_this_request") : t("session.send_private_values_in_this_request", { fields })}</> : <>{one ? t("session.run_this_command_with_a_private_value") : t("session.run_this_command_with_private_values", { fields })}</>) : (
                <>{running > 0 && !pastingField
                  ? <>{one ? (one ? t("session.run_this_command_and_fill_what_it") : t("session.run_this_command_and_fill_what_they")) : (one ? t("session.run_these_commands_and_fill_what_it", { fields }) : t("session.run_these_commands_and_fill_what_they", { fields }))}</>
                  : <>{one ? t("session.fill_this_field") : t("session.fill_these_fields", { fields })}</>}
                {where ? <> {t("session.on")} <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="wrap-anywhere font-mono" data-testid="session-computer-credential-site">{where.parts}</span></> : null}?</>)}
            </div>
            {use && where ? <code dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="mt-1 block whitespace-pre-wrap wrap-anywhere rounded-lg border border-dls-border bg-dls-hover px-2 py-1 font-mono text-[12px] leading-5 text-dls-text" data-testid="session-computer-credential-use" data-use={use.kind}>{where.parts}</code> : null}
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">{explained}</div>
            {sealed.length ? (
              <div className="mt-2 rounded-lg border border-dls-border bg-dls-hover p-2 text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-seal">
                <div className="font-medium text-dls-text">{t("session.keeps_from_the_answer_hidden_from_the")}</div>
                <ul className="mt-1 flex flex-col gap-1">
                  {sealed.map((entry) => (
                    <li key={entry.name} data-testid="session-computer-credential-seal-row">
                      <span className="font-mono text-dls-text">{entry.name}</span> {t("session.from")} <span className="font-mono">{entry.from}</span>{t("session.sent_only_to")} <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="wrap-anywhere font-mono">{entry.for.parts}</span> {t("session.when_you_approve")}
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
                      ? <div className="text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-field">{t("session.given_to")} <span dir="ltr" style={{ unicodeBidi: "bidi-override" }} className="wrap-anywhere font-mono">{row.program?.parts}</span> {t("session.as_2")} <span className="font-mono">{fill.unlock}</span>{keptHere && !typed[index] ? t("session.for_this_run_only_from_what_you") : t("session.for_this_run_only")}</div>
                      : <div className="text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-field">{use ? row.field : <>{t("session.into_3", { field: row.field })}</>}{keptHere && !typed[index] ? t("session.from_what_you_kept_for_this_chat") : ""}{fill.needs !== undefined && !typed[index] ? <>{t("common.with")} <span className="font-mono">{fill.needs}</span> {t("session.set")}</> : null}</div>}
                    {pasteControl(fill, index)}
                    {!asked && !key && fill.remembered === true && !typed[index] ? (
                      <div className="text-[12px] leading-5 text-dls-secondary" data-testid="session-computer-credential-remembered">{t("session.you_asked_openwork_to_remember_this_command")}</div>
                    ) : null}
                    {where && canRemember && !asked && !key && fill.remembered !== true && !typed[index] ? (
                      <label className="flex items-center gap-2 text-[12px] leading-5 text-dls-secondary">
                        <Checkbox checked={remember[index] === true} disabled={busy !== null} data-testid="session-computer-credential-remember" onCheckedChange={(checked) => setRemember(at(index, checked === true))} />
                        {t("session.remember_this_command_for_other_chats_it")}
                      </label>
                    ) : null}
                    {where && typed[index] && asked && canKeep ? (
                      <label className="flex items-center gap-2 text-[12px] leading-5 text-dls-secondary">
                        <Checkbox checked={keep[index] === true} disabled={busy !== null} data-testid="session-computer-credential-keep" onCheckedChange={(checked) => setKeep(at(index, checked === true))} />
                        {t("session.keep_for_this_chat_in_memory_only")}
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
                  {t("session.the_model_never_sees_these_values_2", { count: fills.length })}
                  {always ? <span data-testid="session-computer-credential-covered"> {everywhere ? t("session.always_covers_exactly_and_nothing_else_in", { value: use ? (sent ? t("session.this_request") : t("session.this_command")) : one ? t("session.this_source_into_this_field_on_this") : t("session.these_sources_into_these_fields_on_this"), value_b: keptUse ? (fields === 1 ? ` ${t("session.with_the_value_you_kept")}` : ` ${t("session.with_the_values_you_kept")}`) : "" }) : t("session.always_covers_exactly_and_nothing_else", { value: use ? (sent ? t("session.this_request") : t("session.this_command")) : one ? t("session.this_source_into_this_field_on_this") : t("session.these_sources_into_these_fields_on_this"), value_b: keptUse ? (fields === 1 ? ` ${t("session.with_the_value_you_kept")}` : ` ${t("session.with_the_values_you_kept")}`) : "" })}</span> : null}
                </span>
              </div>
            ) : null}
            {hidden ? <div className="mt-2 text-[12px] font-medium leading-5 text-amber-11" data-testid="session-computer-credential-hidden">{running > 0 ? t("session.this_request_has_hidden_characters_shown_as_2", { count: hidden }) : t("session.this_request_has_hidden_characters_shown_as", { count: hidden })}</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-credential-dismiss" onClick={() => void answer("dismiss")}>{use ? (sent ? t("session.dont_send") : t("session.dont_run")) : running > 0 && !pastingField ? t("session.dont_run") : t("session.dont_fill")}</Button>
          {everywhere ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always_everywhere"} data-testid="session-computer-credential-always-everywhere" onClick={() => void answer("always_everywhere")}>{t("session.always_in_every_chat")}</Button> : null}
          {always ? <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={busy === "always"} data-testid="session-computer-credential-always" onClick={() => void answer("always")}>{!use ? t("session.always_for_this_site_in_this_chat") : sent ? t("session.always_for_this_request_in_this_chat") : t("session.always_for_this_command_in_this_chat")}</Button> : null}
          {where ? <Button type="button" size="sm" disabled={busy !== null || !ready} aria-busy={busy === "allow"} data-testid="session-computer-credential-allow" onClick={() => void answer("allow")}>{use ? (sent ? t("composer.steer") : t("common.run")) : running > 0 ? t("session.run_and_fill") : t("session.fill_2")}</Button> : null}
        </div>
      </div>
    </div>
  )
}

export function ComputerRequestPanel({ sessionId, request }: { sessionId: string; request: ComputerRequest }) {
  const cleared = usePrivateInputCleared(sessionId)
  if (request.reason === "script" && request.script) return <ScriptRequest sessionId={sessionId} request={request} script={request.script} />
  if (request.reason === "files" && request.files) return <FilesRequest sessionId={sessionId} request={request} files={request.files} />
  if (request.reason === "credential" && request.credential?.fills) return <ValuesRequest key={`${sessionId}\n${request.id}\n${cleared}`} sessionId={sessionId} request={request} site={request.credential.site} use={request.credential.use} fills={request.credential.fills} />
  if (request.reason === "credential" && request.credential?.secret) return <SecretRequest sessionId={sessionId} request={request} site={request.credential.site} secret={request.credential.secret} />
  if (request.reason === "credential" && request.credential) return <CredentialRequest sessionId={sessionId} request={request} credential={request.credential} />
  return <SetupRequest sessionId={sessionId} request={request} />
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
      setError(t("session.that_wasnt_saved", { value: cause instanceof Error ? cause.message : String(cause) }))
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
            <div className="text-[13px] font-medium leading-5 text-dls-text">{t("session.set_up_computer_use")}</div>
            <div className="mt-0.5 text-[12px] leading-5 text-dls-secondary">
              {remote ? request.detail || t("session.needs_a_desktop_connection", { computer: request.computer }) : <>{t("session.turn_on_the_macos_permissions_to_continue", { app_label: appLabel(request.appId) })}</>}
            </div>
            {request.purpose ? <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-dls-secondary">{request.purpose}</div> : null}
            {error ? <div role="alert" className="mt-1 text-[12px] leading-5 text-red-11">{error}</div> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "dismiss"} data-testid="session-computer-request-dismiss" onClick={() => void answer("dismiss")}>
            {t("projects.later")}
          </Button>
          <Button type="button" size="sm" data-testid="session-computer-request-setup" onClick={openSetup}>{t("extensions.row_chip_set_up")}</Button>
        </div>
      </div>
    </div>
  )
}
