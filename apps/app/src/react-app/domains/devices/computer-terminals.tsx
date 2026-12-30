/** @jsxImportSource react */
import { lazy, Suspense, use, useCallback, useId, useMemo, useRef, useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight, Lock } from "lucide-react"
import { pickerComputerIdSuffix } from "@openwork/computers/picker"
import { CLOUD_CHAT_SOURCE_ID } from "@openwork/types/den/computers"
import { createDenClient, DenApiError, readDenSettings, type DenClient } from "@/app/lib/den"
import type { ComputerTerminalBridge, ComputerTerminalShare } from "@/app/lib/desktop"
import { formatRelativeTime } from "@/app/utils"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { t } from "@/i18n"
import { useOrgFeatureInvalidation } from "@/react-app/infra/org-feature-polling"
import { ORG_FEATURES_QUERY_PREFIX, useCurrentOrgFeatures } from "@/react-app/infra/org-feature-query"
import { DenAuthContext } from "@/react-app/kernel/den-auth-context"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { computerTerminalsEnabled, terminalApi } from "./computer-terminal-api"
import { isThisComputer, useThisDeviceId } from "./this-device-store"
import { useRemoteDevicesQuery } from "./use-remote-devices"

const ComputerTerminalViewer = lazy(() => import("./computer-terminal-viewer").then(module => ({ default: module.ComputerTerminalViewer })))
const rowClass = "flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
const accessCodePattern = /^[0-9a-f]{32}$/
const sourceIdPattern = /^rdv_[0-7][0-9a-hjkmnp-tv-z]{25}$/
const platformLabels = new Map([["darwin", "macOS"], ["linux", "Linux"], ["win32", "Windows"], ["unknown", "Unknown platform"]])
const refreshMs = 5_000

type TerminalComputer = Awaited<ReturnType<typeof terminalApi.list>>["computers"][number]
type TerminalScope = { scope: readonly unknown[]; organizationId: string | null }

function isTerminalBridge(value: unknown): value is ComputerTerminalBridge {
  return typeof value === "object" && value !== null
    && "start" in value && typeof value.start === "function"
    && "stop" in value && typeof value.stop === "function"
    && "status" in value && typeof value.status === "function"
}

export function ComputerTerminals({ scope, organizationId }: TerminalScope) {
  const auth = use(DenAuthContext)
  if (auth?.status !== "signed_in" || !auth.verifiedIdentity || auth.verifiedIdentity.organizationId !== organizationId
    || auth.verifiedIdentity.principalId !== auth.user?.id) return null
  return <VerifiedTerminals key={`${organizationId}:${auth.verifiedIdentity.principalId}`} organizationId={organizationId} scope={[...scope, auth.verifiedIdentity.principalId]} />
}

function VerifiedTerminals({ scope, organizationId }: { scope: readonly unknown[]; organizationId: string }) {
  const { baseUrl, apiBaseUrl, authToken, activeOrgId } = readDenSettings()
  const client = useMemo(() => authToken ? createDenClient({ baseUrl, apiBaseUrl, token: authToken }) : null, [baseUrl, apiBaseUrl, authToken])
  const ready = Boolean(client) && activeOrgId === organizationId
  useOrgFeatureInvalidation(ORG_FEATURES_QUERY_PREFIX)
  const features = useCurrentOrgFeatures({ client, organizationId }, { enabled: ready, poll: true })
  if (!client || !ready || !features.isSuccess || !features.data.computerTerminals || !computerTerminalsEnabled()) return null
  return <PublicPart path="computers.terminals" value={{}}>
    <TerminalSection scope={scope} client={client} organizationId={organizationId} />
  </PublicPart>
}

function TerminalSection({ scope, client, organizationId }: { scope: readonly unknown[]; client: DenClient; organizationId: string }) {
  const titleId = useId()
  const bridge = window.__OPENWORK_ELECTRON__?.computerTerminal
  const list = useQuery({
    queryKey: ["den", "computer-terminals", ...scope],
    queryFn: ({ signal }) => terminalApi.list(signal),
    gcTime: 0,
    retry: false,
    refetchInterval: query => query.state.status === "error" ? false : refreshMs,
    refetchIntervalInBackground: false,
    refetchOnReconnect: query => query.state.status !== "error",
    refetchOnWindowFocus: query => query.state.status !== "error",
  })
  const [target, setTarget] = useState<TerminalComputer | null>(null)
  const [viewer, setViewer] = useState<{ computerId: string; label: string; code: string } | null>(null)
  const status = list.error instanceof DenApiError ? list.error.status : undefined
  const blocked = status === 401 || status === 403 || status === 404
  const listError = status === 401 ? "Sign in again to check shared terminals."
    : status === 403 ? "Terminal access is blocked. An organization admin can turn on “Allow native terminals”."
    : status === 404 ? "Computer terminals aren’t enabled for this organization."
    : list.dataUpdatedAt ? `Couldn’t refresh shared terminals. Last checked ${formatRelativeTime(list.dataUpdatedAt)}.`
    : "Couldn’t check shared terminals."
  const computers = blocked ? [] : list.data?.computers ?? []
  const targetAvailable = list.isSuccess && computers.some(computer => computer.id === target?.id)
  const openDisabled = !list.isSuccess || Boolean(viewer)

  return <section aria-labelledby={titleId} className="flex flex-col gap-4">
    <PublicPart path="computers.terminals.heading" value={{ label: "Computer terminals" }}>
      {({ label }) => <h3 id={titleId} className="text-base font-medium text-foreground">{label}</h3>}
    </PublicPart>
    {isTerminalBridge(bridge) ? <DesktopTerminalSharing bridge={bridge} client={client} organizationId={organizationId} allowed={list.isSuccess} onChange={() => {
      if (list.isSuccess) void list.refetch()
    }} /> : null}
    <div className="grid gap-2">
      <PublicPart path="computers.terminals.list.heading" value={{ label: "Computers sharing a terminal" }}>
        {({ label }) => <h4 className="text-sm font-medium">{label}</h4>}
      </PublicPart>
      {list.isPending ? <Skeleton aria-label="Checking shared terminals" className="h-12 w-full" /> : null}
      {list.isError ? <div className={rowClass}>
        <PublicPart path="computers.terminals.list.error" value={{ blocked }}>
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            {blocked ? <Lock aria-hidden className="size-4 shrink-0" strokeWidth={1.5} /> : null}
            {listError}
          </p>
        </PublicPart>
        <PublicPart path="computers.terminals.list.retry" value={{ label: "Try again", disabled: list.isFetching }}>
          {({ label }) => <Button size="sm" variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>{label}</Button>}
        </PublicPart>
      </div> : null}
      {list.isSuccess && !computers.length ? <PublicPart path="computers.terminals.list.empty" value={{ label: "None of your computers are sharing a terminal." }}>
        {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
      </PublicPart> : null}
      {computers.length ? <ul className="divide-y divide-border border-y border-border">
        {computers.map(computer => <li key={computer.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium" title={computer.label}>{computer.label}</div>
            <div className="text-xs text-muted-foreground">{platformLabels.get(computer.platform) ?? computer.platform}</div>
          </div>
          <PublicPart path="computers.terminals.list.open" value={{ disabled: openDisabled }}>
            <Button size="sm" variant="outline" disabled={openDisabled} aria-label={`Open terminal on ${computer.label}`} onClick={() => setTarget(computer)}>Open terminal</Button>
          </PublicPart>
        </li>)}
      </ul> : null}
    </div>
    {!blocked ? <PublicPart path="computers.terminals.commandLine" value={{}}><details className="group">
      <summary className="flex w-fit cursor-pointer items-center gap-1 text-sm text-muted-foreground">
        <ChevronRight aria-hidden className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" strokeWidth={1.5} />Share from the command line
      </summary>
      <p className="mt-2 break-words text-sm text-muted-foreground">On the computer you want to share, run <code className="font-mono text-foreground">openwork computers join --name "My computer"</code>.</p>
    </details></PublicPart> : null}
    {target ? <AccessCodeDialog key={target.id} computer={target} available={targetAvailable} onClose={() => setTarget(null)} onConnect={code => {
      if (!targetAvailable || !computerTerminalsEnabled()) return
      setViewer({ computerId: target.id, label: target.label, code })
      setTarget(null)
    }} /> : null}
    {viewer ? <Suspense fallback={null}><ComputerTerminalViewer {...viewer} onClose={() => setViewer(null)} /></Suspense> : null}
  </section>
}

function DesktopTerminalSharing({ bridge, client, organizationId, allowed, onChange }: {
  bridge: ComputerTerminalBridge; client: DenClient; organizationId: string; allowed: boolean; onChange: () => void;
}) {
  const [share, setShare] = useState<ComputerTerminalShare | null>()
  const [statusFailed, setStatusFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState("")
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null)
  const sourceId = useId()
  const nativeStatusId = useId()
  const setupButton = useRef<HTMLButtonElement>(null)
  const stopButton = useRef<HTMLButtonElement>(null)
  const thisDeviceId = useThisDeviceId(organizationId)
  const activeSourceId = share?.chatSourceId
  const canStart = share === null && allowed && !statusFailed && !busy
  const canStop = Boolean(share) || statusFailed
  const devices = useRemoteDevicesQuery({
    client, organizationId, queryRoot: ["den", "automations", organizationId],
    ready: allowed && ((sourcePickerOpen && share === null) || Boolean(activeSourceId)),
  })
  const sources = (devices.data ?? []).filter(device => device.kind === "desktop" && device.provider === "openwork_desktop"
    && device.access === "mine" && device.disconnectedAt === null
    && sourceIdPattern.test(device.id) && device.id !== CLOUD_CHAT_SOURCE_ID && device.label.trim()
    && (thisDeviceId !== null || device.computerId !== null) && !isThisComputer(device, organizationId, thisDeviceId))
  const options = sources.map(({ id, label }) => {
    const namesakes = sources.filter(device => device.label.trim().toLowerCase() === label.trim().toLowerCase())
    const suffix = namesakes.length > 1 ? pickerComputerIdSuffix(id, namesakes) : null
    return { value: id, label: suffix ? t("settings.devices.native_shell_source_suffix", { computer: label, suffix }) : label }
  })
  const selectedSource = devices.isSuccess ? options.find(option => option.value === selectedSourceId) : undefined
  const activeSource = options.find(option => option.value === activeSourceId)
  const changing = useRef(false)
  const revision = useRef(0)
  const watchSharing = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function refresh() {
      const readAt = revision.current
      if (!changing.current) {
        try {
          const active = await bridge.status()
          if (!closed && readAt === revision.current) {
            setShare(active)
            setStatusFailed(false)
          }
        } catch {
          if (!closed && readAt === revision.current) setStatusFailed(true)
        }
      }
      if (!closed) timer = setTimeout(refresh, refreshMs)
    }
    void refresh()
    return () => {
      closed = true
      revision.current += 1
      clearTimeout(timer)
    }
  }, [bridge])

  async function change(action: "start" | "stop", chatSourceId?: string) {
    if (changing.current || (action === "start" && (!canStart || !computerTerminalsEnabled()))) return
    changing.current = true
    const startedAt = ++revision.current
    setBusy(true)
    setActionError("")
    try {
      let next: ComputerTerminalShare | null = null
      if (action === "start") next = chatSourceId ? await bridge.start(chatSourceId) : await bridge.start()
      else await bridge.stop()
      if (startedAt !== revision.current) return
      setShare(next)
      setStatusFailed(false)
      if (chatSourceId && next?.chatSourceId !== chatSourceId) {
        setActionError(t("settings.devices.native_shell_not_confirmed"))
      }
      setSourcePickerOpen(false)
      setSelectedSourceId(null)
      onChange()
    } catch (error) {
      if (startedAt !== revision.current) return
      if (action === "start" && error instanceof Error && error.message.endsWith("Terminal sharing was cancelled.")) return
      if (action === "stop") setStatusFailed(true)
      setActionError(chatSourceId ? t("settings.devices.native_shell_start_failed") : `Couldn’t ${action} terminal sharing. Try again.`)
    } finally {
      changing.current = false
      setBusy(false)
    }
  }

  const nativeStatus = statusFailed ? t("settings.devices.native_shell_unverified")
    : activeSource ? t("settings.devices.native_shell_from", { computer: activeSource.label })
    : activeSourceId ? t("settings.devices.native_shell_on")
    : share ? t("settings.devices.native_shell_interactive_only") : t("settings.devices.native_shell_off")
  const error = actionError ? <p role="alert" className="mt-2 text-sm text-destructive">{actionError}</p> : null
  return <Dialog open={sourcePickerOpen} onOpenChange={(open, details) => {
    if (changing.current || (open && !canStart)) {
      details.cancel()
      return
    }
    setSelectedSourceId(null)
    setActionError("")
    setSourcePickerOpen(open)
  }}>
    <div ref={watchSharing}>
      {share === undefined && !statusFailed ? <Skeleton aria-label="Checking terminal sharing on this computer" className="h-24 w-full" /> : <>
        <div className={`${rowClass} border-b border-border`}>
          <div>
            <div className="text-sm font-medium">Interactive terminal on this computer</div>
            <PublicPart path="computers.terminals.sharing.status" value={{ verified: !statusFailed }}>
              <p role="status" className="text-xs text-muted-foreground">{statusFailed ? "Couldn’t verify sharing" : share ? "Sharing is on" : "Sharing is off"}</p>
            </PublicPart>
          </div>
          {canStop ? <PublicPart path="computers.terminals.sharing.stop" value={{ disabled: busy }}>
            <Button ref={stopButton} size="sm" variant="outline" disabled={busy} aria-busy={busy}
              aria-describedby={activeSourceId ? nativeStatusId : undefined} onClick={() => void change("stop")}>Stop sharing</Button>
          </PublicPart> : <PublicPart path="computers.terminals.sharing.start" value={{ disabled: !canStart }}>
            <Button size="sm" variant="outline" disabled={!canStart} aria-busy={busy} onClick={() => void change("start")}>Start sharing</Button>
          </PublicPart>}
        </div>
        <div className={`${rowClass} border-b border-border`}>
          <div className="min-w-0">
            <div className="text-sm font-medium">{t("settings.devices.native_shell_label")}</div>
            <p id={nativeStatusId} role="status" className="break-words text-xs text-muted-foreground">{nativeStatus}</p>
          </div>
          {!activeSourceId ? <PublicPart path="computers.terminals.sharing.setup" value={{ disabled: !canStart }}>
            <DialogTrigger disabled={!canStart} render={<Button ref={setupButton} size="sm" variant="outline" aria-describedby={nativeStatusId} />}>
              {t("settings.devices.native_shell_setup")}
            </DialogTrigger>
          </PublicPart> : null}
        </div>
      </>}
      {share && allowed && !statusFailed && !busy ? <PublicPart path="computers.terminals.sharing.code" value={{}}>
        <SharedAccessCode code={share.code} />
      </PublicPart> : null}
      {!sourcePickerOpen ? error : null}
    </div>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto" finalFocus={() => stopButton.current ?? setupButton.current ?? true}>
      <DialogHeader>
        <DialogTitle>{t("settings.devices.native_shell_allow")}</DialogTitle>
        <DialogDescription>{t("settings.devices.native_shell_risk")}</DialogDescription>
        <p className="text-sm text-muted-foreground">{t("settings.devices.native_shell_interactive_notice")}</p>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={sourceId}>{t("settings.devices.native_shell_source")}</Label>
        {devices.isPending && allowed ? <Skeleton aria-label={t("settings.devices.native_shell_sources_checking")} className="h-9 w-full" /> : null}
        {devices.isError && allowed ? <div className={rowClass}>
          <p role="status" className="text-sm text-muted-foreground">{t("settings.devices.native_shell_sources_failed")}</p>
          <Button size="sm" variant="outline" disabled={devices.isFetching} onClick={() => void devices.refetch()}>{t("settings.devices.try_again")}</Button>
        </div> : null}
        {devices.isSuccess && allowed ? options.length > 0 ? (
          <Select items={options} value={selectedSource?.value ?? null} onValueChange={setSelectedSourceId} disabled={!canStart}>
            <SelectTrigger id={sourceId} className="w-full min-w-0">
              <SelectValue className="min-w-0" placeholder={t("settings.devices.native_shell_source_placeholder")}>
                {selectedSource ? <span className="truncate">{selectedSource.label}</span> : undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-w-(--available-width) bg-popover before:hidden">
              {options.map(({ value, label }) => <SelectItem key={value} value={value} label={label} className="*:[span]:min-w-0 *:[span]:shrink">
                <span className="truncate" title={label}>{label}</span>
              </SelectItem>)}
            </SelectContent>
          </Select>
        ) : <p role="status" className="text-sm text-muted-foreground">{t("settings.devices.native_shell_sources_empty")}</p> : null}
        {!allowed || statusFailed || share ? <p role="status" className="text-sm text-muted-foreground">{t("settings.devices.native_shell_blocked")}</p> : null}
        {error}
      </div>
      <DialogFooter>
        <DialogClose disabled={busy} render={<Button variant="outline" />}>{t("common.cancel")}</DialogClose>
        <Button disabled={!canStart || !selectedSource} aria-busy={busy}
          onClick={() => { if (selectedSource) void change("start", selectedSource.value) }}>
          {t("settings.devices.native_shell_allow")}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function SharedAccessCode({ code }: { code: string }) {
  const [revealedCode, setRevealedCode] = useState<string | null>(null)
  const [copyResult, setCopyResult] = useState<{ code: string; copied: boolean } | null>(null)
  const revealed = revealedCode === code
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopyResult({ code, copied: true })
    } catch {
      setCopyResult({ code, copied: false })
    }
  }
  return <>
    <div className={rowClass}>
      <div className="min-w-0">
        <div className="text-sm font-medium">Access code</div>
        <code className="break-all font-mono text-xs text-muted-foreground" aria-hidden={!revealed}>{revealed ? code : "••••••••••••••••"}</code>
        {!revealed ? <span className="sr-only">Code hidden</span> : null}
      </div>
      <div className="flex flex-wrap gap-1">
        <PublicPart path="computers.terminals.sharing.code.reveal" value={{}}>
          <Button size="sm" variant="ghost" onClick={() => setRevealedCode(revealed ? null : code)}>{revealed ? "Hide code" : "Show code"}</Button>
        </PublicPart>
        <PublicPart path="computers.terminals.sharing.code.copy" value={{}}>
          <Button size="sm" variant="outline" onClick={() => void copy()}>Copy code</Button>
        </PublicPart>
      </div>
    </div>
    {copyResult?.code === code ? copyResult.copied
      ? <p role="status" className="text-xs text-muted-foreground">Access code copied.</p>
      : <p role="alert" className="text-xs text-destructive">Couldn’t copy the access code. Show it to copy it manually.</p> : null}
  </>
}

function AccessCodeDialog({ computer, available, onClose, onConnect }: {
  computer: TerminalComputer; available: boolean; onClose: () => void; onConnect: (code: string) => void;
}) {
  const inputId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [invalid, setInvalid] = useState(false)
  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!available) return
    const code = input.current?.value.trim() ?? ""
    if (!accessCodePattern.test(code)) {
      setInvalid(true)
      return
    }
    onConnect(code)
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent initialFocus={input}>
      <DialogHeader><DialogTitle className="break-words">Open terminal on {computer.label}</DialogTitle></DialogHeader>
      <PublicPart path="computers.terminals.connect" value={{ disabled: !available }}>
      <form className="grid gap-4" onSubmit={connect}>
        <div className="grid gap-2">
          <Label htmlFor={inputId}>Access code</Label>
          <Input id={inputId} ref={input} type="password" autoComplete="off" spellCheck={false} required disabled={!available}
            aria-invalid={invalid} aria-describedby={`${inputId}-hint`} onChange={() => setInvalid(false)} />
          <p id={`${inputId}-hint`} className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={invalid ? "alert" : undefined}>
            {!available ? "This computer’s terminal is unavailable." : invalid ? "Enter the 32-character access code from the other computer." : "Use the access code shown on the computer sharing its terminal."}
          </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!available}>Open terminal</Button>
        </DialogFooter>
      </form>
      </PublicPart>
    </DialogContent>
  </Dialog>
}
