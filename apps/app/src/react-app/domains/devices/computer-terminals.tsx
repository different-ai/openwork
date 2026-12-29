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
import { computerTerminalsEnabled, terminalApi } from "./computer-terminal-api"
import { isThisComputer, useThisDeviceId } from "./this-device-store"
import { useRemoteDevicesQuery } from "./use-remote-devices"

const ComputerTerminalViewer = lazy(() => import("./computer-terminal-viewer").then(module => ({ default: module.ComputerTerminalViewer })))
const rowClass = "flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
const accessCodePattern = /^[0-9a-f]{32}$/
const sourceIdPattern = /^rdv_[0-7][0-9a-hjkmnp-tv-z]{25}$/
const platformLabels = new Map([["darwin", "macOS"], ["linux", "Linux"], ["win32", "Windows"]])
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
  return <TerminalSection scope={scope} client={client} organizationId={organizationId} />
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
  const listError = status === 401 ? t("devices.terminals_sign_in")
    : status === 403 ? t("devices.terminals_blocked")
    : status === 404 ? t("devices.terminals_not_enabled")
    : list.dataUpdatedAt ? t("devices.terminals_refresh_failed", { time: formatRelativeTime(list.dataUpdatedAt) })
    : t("devices.terminals_check_failed")
  const computers = blocked ? [] : list.data?.computers ?? []
  const targetAvailable = list.isSuccess && computers.some(computer => computer.id === target?.id)

  return <section aria-labelledby={titleId} className="flex flex-col gap-4">
    <h3 id={titleId} className="text-base font-medium text-foreground">{t("devices.terminals")}</h3>
    {isTerminalBridge(bridge) ? <DesktopTerminalSharing bridge={bridge} client={client} organizationId={organizationId} allowed={list.isSuccess} onChange={() => {
      if (list.isSuccess) void list.refetch()
    }} /> : null}
    <div className="grid gap-2">
      <h4 className="text-sm font-medium">{t("devices.terminals_sharing")}</h4>
      {list.isPending ? <Skeleton aria-label={t("devices.terminals_checking")} className="h-12 w-full" /> : null}
      {list.isError ? <div className={rowClass}>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {blocked ? <Lock aria-hidden className="size-4 shrink-0" strokeWidth={1.5} /> : null}
          {listError}
        </p>
        <Button size="sm" variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>{t("common.try_again")}</Button>
      </div> : null}
      {list.isSuccess && !computers.length ? <p className="text-sm text-muted-foreground">{t("devices.terminals_none")}</p> : null}
      {computers.length ? <ul className="divide-y divide-border border-y border-border">
        {computers.map(computer => <li key={computer.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium" title={computer.label}>{computer.label}</div>
            <div className="text-xs text-muted-foreground">{computer.platform === "unknown" ? t("devices.unknown_platform") : platformLabels.get(computer.platform) ?? computer.platform}</div>
          </div>
          <Button size="sm" variant="outline" disabled={!list.isSuccess || Boolean(viewer)} aria-label={t("devices.terminal_open_on", { computer: computer.label })} onClick={() => setTarget(computer)}>{t("devices.terminal_open")}</Button>
        </li>)}
      </ul> : null}
    </div>
    {!blocked ? <details className="group">
      <summary className="flex w-fit cursor-pointer items-center gap-1 text-sm text-muted-foreground">
        <ChevronRight aria-hidden className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" strokeWidth={1.5} />{t("devices.terminal_command_line")}
      </summary>
      <p className="mt-2 break-words text-sm text-muted-foreground">{t("devices.terminal_command_line_steps")} <code className="font-mono text-foreground">openwork computers join --name "My computer"</code>.</p>
    </details> : null}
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
      setActionError(chatSourceId ? t("settings.devices.native_shell_start_failed") : action === "start" ? t("devices.terminal_start_failed") : t("devices.terminal_stop_failed"))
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
      {share === undefined && !statusFailed ? <Skeleton aria-label={t("devices.terminal_checking_this_computer")} className="h-24 w-full" /> : <>
        <div className={`${rowClass} border-b border-border`}>
          <div>
            <div className="text-sm font-medium">{t("devices.terminal_this_computer")}</div>
            <p role="status" className="text-xs text-muted-foreground">{statusFailed ? t("devices.terminal_unverified") : share ? t("devices.terminal_sharing_on") : t("devices.terminal_sharing_off")}</p>
          </div>
          {canStop ? <Button ref={stopButton} size="sm" variant="outline" disabled={busy} aria-busy={busy}
            aria-describedby={activeSourceId ? nativeStatusId : undefined} onClick={() => void change("stop")}>{t("devices.terminal_stop_sharing")}</Button>
            : <Button size="sm" variant="outline" disabled={!canStart} aria-busy={busy} onClick={() => void change("start")}>{t("devices.terminal_start_sharing")}</Button>}
        </div>
        <div className={`${rowClass} border-b border-border`}>
          <div className="min-w-0">
            <div className="text-sm font-medium">{t("settings.devices.native_shell_label")}</div>
            <p id={nativeStatusId} role="status" className="break-words text-xs text-muted-foreground">{nativeStatus}</p>
          </div>
          {!activeSourceId ? <DialogTrigger disabled={!canStart} render={<Button ref={setupButton} size="sm" variant="outline" aria-describedby={nativeStatusId} />}>
            {t("settings.devices.native_shell_setup")}
          </DialogTrigger> : null}
        </div>
      </>}
      {share && allowed && !statusFailed && !busy ? <SharedAccessCode code={share.code} /> : null}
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
        <div className="text-sm font-medium">{t("devices.terminal_code")}</div>
        <code className="break-all font-mono text-xs text-muted-foreground" aria-hidden={!revealed}>{revealed ? code : "••••••••••••••••"}</code>
        {!revealed ? <span className="sr-only">{t("devices.terminal_code_hidden")}</span> : null}
      </div>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" onClick={() => setRevealedCode(revealed ? null : code)}>{revealed ? t("devices.terminal_code_hide") : t("devices.terminal_code_show")}</Button>
        <Button size="sm" variant="outline" onClick={() => void copy()}>{t("devices.terminal_code_copy")}</Button>
      </div>
    </div>
    {copyResult?.code === code ? copyResult.copied
      ? <p role="status" className="text-xs text-muted-foreground">{t("devices.terminal_code_copied")}</p>
      : <p role="alert" className="text-xs text-destructive">{t("devices.terminal_code_copy_failed")}</p> : null}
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
      <DialogHeader><DialogTitle className="break-words">{t("devices.terminal_open_on", { computer: computer.label })}</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={connect}>
        <div className="grid gap-2">
          <Label htmlFor={inputId}>{t("devices.terminal_code")}</Label>
          <Input id={inputId} ref={input} type="password" autoComplete="off" spellCheck={false} required disabled={!available}
            aria-invalid={invalid} aria-describedby={`${inputId}-hint`} onChange={() => setInvalid(false)} />
          <p id={`${inputId}-hint`} className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={invalid ? "alert" : undefined}>
            {!available ? t("devices.terminal_unavailable") : invalid ? t("devices.terminal_code_invalid") : t("devices.terminal_code_hint")}
          </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!available}>{t("devices.terminal_open")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
