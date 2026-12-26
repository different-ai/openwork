/** @jsxImportSource react */
import { lazy, Suspense, use, useCallback, useId, useMemo, useRef, useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight, Lock } from "lucide-react"
import { createDenClient, DenApiError, readDenSettings } from "@/app/lib/den"
import { formatRelativeTime } from "@/app/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { useOrgFeatureInvalidation } from "@/react-app/infra/org-feature-polling"
import { ORG_FEATURES_QUERY_PREFIX, useCurrentOrgFeatures } from "@/react-app/infra/org-feature-query"
import { DenAuthContext } from "@/react-app/kernel/den-auth-context"
import { computerTerminalsEnabled, terminalApi } from "./computer-terminal-api"

const ComputerTerminalViewer = lazy(() => import("./computer-terminal-viewer").then(module => ({ default: module.ComputerTerminalViewer })))
const rowClass = "flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
const accessCodePattern = /^[0-9a-f]{32}$/
const platformLabels = new Map([["darwin", "macOS"], ["linux", "Linux"], ["win32", "Windows"], ["unknown", "Unknown platform"]])
const refreshMs = 5_000

type TerminalComputer = Awaited<ReturnType<typeof terminalApi.list>>["computers"][number]
type TerminalShare = { code: string; computerId: string }
type TerminalBridge = {
  start(): Promise<TerminalShare>
  stop(): Promise<void>
  status(): Promise<TerminalShare | null>
}
type TerminalScope = { scope: readonly unknown[]; organizationId: string | null }

function isTerminalBridge(value: unknown): value is TerminalBridge {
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
  if (!ready || !features.isSuccess || !features.data.computerTerminals || !computerTerminalsEnabled()) return null
  return <TerminalSection scope={scope} />
}

function TerminalSection({ scope }: { scope: readonly unknown[] }) {
  const titleId = useId()
  const electron = window.__OPENWORK_ELECTRON__
  const bridge = electron && "computerTerminal" in electron && isTerminalBridge(electron.computerTerminal) ? electron.computerTerminal : null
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

  return <section aria-labelledby={titleId} className="flex flex-col gap-4">
    <h3 id={titleId} className="text-base font-medium text-foreground">Computer terminals</h3>
    {bridge ? <DesktopTerminalSharing bridge={bridge} allowed={list.isSuccess} onChange={() => {
      if (list.isSuccess) void list.refetch()
    }} /> : null}
    <div className="grid gap-2">
      <h4 className="text-sm font-medium">Computers sharing a terminal</h4>
      {list.isPending ? <Skeleton aria-label="Checking shared terminals" className="h-12 w-full" /> : null}
      {list.isError ? <div className={rowClass}>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {blocked ? <Lock aria-hidden className="size-4 shrink-0" strokeWidth={1.5} /> : null}
          {listError}
        </p>
        <Button size="sm" variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>Try again</Button>
      </div> : null}
      {list.isSuccess && !computers.length ? <p className="text-sm text-muted-foreground">None of your computers are sharing a terminal.</p> : null}
      {computers.length ? <ul className="divide-y divide-border border-y border-border">
        {computers.map(computer => <li key={computer.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium" title={computer.label}>{computer.label}</div>
            <div className="text-xs text-muted-foreground">{platformLabels.get(computer.platform) ?? computer.platform}</div>
          </div>
          <Button size="sm" variant="outline" disabled={!list.isSuccess || Boolean(viewer)} aria-label={`Open terminal on ${computer.label}`} onClick={() => setTarget(computer)}>Open terminal</Button>
        </li>)}
      </ul> : null}
    </div>
    {!blocked ? <details className="group">
      <summary className="flex w-fit cursor-pointer items-center gap-1 text-sm text-muted-foreground">
        <ChevronRight aria-hidden className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" strokeWidth={1.5} />Share from the command line
      </summary>
      <p className="mt-2 break-words text-sm text-muted-foreground">On the computer you want to share, run <code className="font-mono text-foreground">openwork computers join --name "My computer"</code>.</p>
    </details> : null}
    {target ? <AccessCodeDialog key={target.id} computer={target} available={targetAvailable} onClose={() => setTarget(null)} onConnect={code => {
      if (!targetAvailable || !computerTerminalsEnabled()) return
      setViewer({ computerId: target.id, label: target.label, code })
      setTarget(null)
    }} /> : null}
    {viewer ? <Suspense fallback={null}><ComputerTerminalViewer {...viewer} onClose={() => setViewer(null)} /></Suspense> : null}
  </section>
}

function DesktopTerminalSharing({ bridge, allowed, onChange }: { bridge: TerminalBridge; allowed: boolean; onChange: () => void }) {
  const [share, setShare] = useState<TerminalShare | null>()
  const [statusFailed, setStatusFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState("")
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

  async function change(action: "start" | "stop") {
    if (changing.current || (action === "start" && (!allowed || !computerTerminalsEnabled()))) return
    changing.current = true
    const startedAt = ++revision.current
    setBusy(true)
    setActionError("")
    try {
      let next: TerminalShare | null = null
      if (action === "start") next = await bridge.start()
      else await bridge.stop()
      if (startedAt !== revision.current) return
      setShare(next)
      setStatusFailed(false)
      onChange()
    } catch (error) {
      if (startedAt !== revision.current) return
      if (action === "start" && error instanceof Error && error.message.endsWith("Terminal sharing was cancelled.")) return
      if (action === "stop") setStatusFailed(true)
      setActionError(`Couldn’t ${action} terminal sharing. Try again.`)
    } finally {
      changing.current = false
      setBusy(false)
    }
  }

  const canStop = Boolean(share) || statusFailed
  return <div ref={watchSharing}>
    {share === undefined && !statusFailed ? <Skeleton aria-label="Checking terminal sharing on this computer" className="h-12 w-full" /> :
      <div className={`${rowClass} border-b border-border`}>
        <div>
          <div className="text-sm font-medium">Share from this computer</div>
          <p role="status" className="text-xs text-muted-foreground">{statusFailed ? "Couldn’t verify sharing" : share ? "Sharing is on" : "Sharing is off"}</p>
        </div>
        {canStop ? <Button size="sm" variant="outline" disabled={busy} aria-busy={busy} onClick={() => void change("stop")}>Stop sharing</Button>
          : <Button size="sm" variant="outline" disabled={busy || !allowed} aria-busy={busy} onClick={() => void change("start")}>Start sharing</Button>}
      </div>}
    {share && allowed && !statusFailed && !busy ? <SharedAccessCode code={share.code} /> : null}
    {actionError ? <p role="alert" className="mt-2 text-sm text-destructive">{actionError}</p> : null}
  </div>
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
        <Button size="sm" variant="ghost" onClick={() => setRevealedCode(revealed ? null : code)}>{revealed ? "Hide code" : "Show code"}</Button>
        <Button size="sm" variant="outline" onClick={() => void copy()}>Copy code</Button>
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
    </DialogContent>
  </Dialog>
}
