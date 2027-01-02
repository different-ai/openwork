"use client"

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { DynamicToolUIPart } from "ai"
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge"
import type { McpUiStyles, McpUiStyleVariableKey } from "@modelcontextprotocol/ext-apps"
import { JSONRPCMessageSchema, type JSONRPCMessage, type CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"

import { PublicPart } from "@openwork/ui/modules"
import { connectionActionAppResourceUri, legacyConnectionActionAppResourceUri } from "@openwork/types/connection-action-app"
import { mcpAppResourceIdentity, parseMcpAppResourceUri } from "@openwork/types/mcp-app"
import { appToolResultConnectionToolName, connectionCardFromMcpToolResult, isConnectionDiscoveryTool } from "@/components/tools/error-attribution"
import { DashboardConnectionCard } from "@/react-app/domains/dashboard/dashboard-connection-card"
import { memberAccessConfirmed } from "@/react-app/domains/dashboard/mcp-app-member-access"
import { AppChatArtifact } from "@/react-app/domains/apps/app-chat-artifact"
import { createConnectionActionController, hasHostConnectionActions, standardMcpToolResult } from "./mcp-connection-action"
import { openDesktopUrl } from "@/app/lib/desktop"
import { mcpAppDiscoverySignature } from "@/app/lib/mcp-app-discovery-scheduler"
import { scheduleCachedMcpAppDiscovery } from "@/app/lib/mcp-app-presentation-cache"
import { cachedMcpAppResult, forgetMcpAppResult, MCP_APP_CACHE_REQUEST_META, MCP_APP_CACHED_RESULT_META, rememberMcpAppResult } from "@/app/lib/mcp-app-result-cache"
import { createMcpAppOpenLoads } from "@/app/lib/mcp-app-open-loads"
import { onCloudCredentialRefreshed, readCloudCredentialRevision } from "@/react-app/domains/connections/cloud-credential-revision"
import {
  OpenworkServerError,
  type OpenworkMcpAppLaunchReference,
  type OpenworkMcpAppResource,
} from "@/app/lib/openwork-server"
import { useOptionalMessageList } from "./message-list-provider"
import { McpAppDeviceContext, type MediaView, createMcpAppActions, type McpAppOrigin } from "./mcp-app-origin"
import { McpAppSignInPrompts, signInPromptFromToolResult, useMcpAppSignIn } from "./mcp-app-sign-in"
import { changedMcpAppTool, McpAppChangedToolPrompt } from "./mcp-app-tool-change"
import { cn } from "@/lib/utils"
import { McpAppLoading } from "./mcp-app-loading"
import { Button } from "@/components/ui/button"
import { Handoff } from "@/components/ui/handoff"
import {
  formatMcpAppDiagnostic,
  safeMcpAppDiagnosticMessage,
  type McpAppDiagnostic,
  type McpAppDiagnosticStage,
} from "./mcp-app-diagnostics"

export type ArtifactHostWindow = Window & typeof globalThis & {
  __openworkArtifactPostMessage?: (frame: HTMLIFrameElement, message: JSONRPCMessage, origin: string) => void;
};

function isMcpAppWindowMessage(event: MessageEvent, frame: HTMLIFrameElement, origin: string) {
  return event.isTrusted && event.source === frame.contentWindow && event.origin === origin;
}

export class McpAppWindowTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  constructor(private host: ArtifactHostWindow, private frame: HTMLIFrameElement, private origin: string) {}

  private receive = (event: MessageEvent) => {
    if (!isMcpAppWindowMessage(event, this.frame, this.origin) || event.data?.jsonrpc !== "2.0") return
    const result = JSONRPCMessageSchema.safeParse(event.data)
    if (result.success) this.onmessage?.(result.data)
    else this.onerror?.(result.error)
  }

  async start() {
    if (!this.host.__openworkArtifactPostMessage) throw new Error("The artifact window is not ready.")
    this.host.addEventListener("message", this.receive)
  }

  async send(message: JSONRPCMessage) {
    this.host.__openworkArtifactPostMessage?.(this.frame, message, this.origin === "null" ? "*" : this.origin)
  }

  async close() {
    this.host.removeEventListener("message", this.receive)
    this.onclose?.()
  }
}

const MIN_HEIGHT = 1
const MAX_HEIGHT = 800
const DEFAULT_HEIGHT = 320
const SIZE_EVENT_INTERVAL_MS = 100
const SANDBOX_READY_TIMEOUT_MS = 10_000
const RESOURCE_ACCEPT_TIMEOUT_MS = 1_000
const MAX_RESOURCE_SEND_ATTEMPTS = 2
const INITIALIZE_TIMEOUT_MS = 10_000
const MAX_CONCURRENT_APP_STARTUPS = 4
const SETTLE_MS = 100
const MAX_KNOWN_HEIGHTS = 200
const knownHeights = new Map<string, number>()
const pendingAppStartups = new Set<() => void>()
let activeAppStartups = 0

function drainAppStartups() {
  while (activeAppStartups < MAX_CONCURRENT_APP_STARTUPS) {
    const start = pendingAppStartups.values().next().value
    if (!start) return
    pendingAppStartups.delete(start)
    start()
  }
}

function enqueueAppStartup(start: (release: () => void) => void): () => void {
  let active = false
  let released = false
  const release = () => {
    if (released) return
    released = true
    pendingAppStartups.delete(run)
    if (active) activeAppStartups -= 1
    queueMicrotask(drainAppStartups)
  }
  const run = () => {
    active = true
    activeAppStartups += 1
    start(release)
  }
  pendingAppStartups.add(run)
  drainAppStartups()
  return release
}

const ACTIONABLE_MCP_APP_RESOLUTION_CODES = new Set([
  "ambiguous_tool",
  "invalid_resource",
  "invalid_resource_csp",
  "invalid_resource_mime",
  "invalid_resource_uri",
  "invalid_launch_reference",
  "mcp_unreachable",
  "mcp_auth_required",
  "mcp_access_denied",
  "resource_read_failed",
  "resource_too_large",
  "server_unavailable",
  "tool_denied",
  "tool_not_found",
  "tool_not_visible",
  "tool_resource_mismatch",
  "unsupported_resource_permissions",
])

export type PreservedMcpAppResult = {
  content: Array<Record<string, unknown>>
  isError?: boolean
  structuredContent?: Record<string, unknown>
  _meta?: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function sameMcpAppValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => sameMcpAppValue(value, right[index]))
  }
  if (!isRecord(left) || !isRecord(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && sameMcpAppValue(left[key], right[key]))
}

const CSP_KEYS: ReadonlyArray<keyof OpenworkMcpAppResource["csp"]> = ["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"]

export function sameMcpAppDocument(saved: OpenworkMcpAppResource, live: OpenworkMcpAppResource) {
  return saved.serverName === live.serverName && saved.toolName === live.toolName && saved.resourceUri === live.resourceUri
    && sameMcpAppValue(saved.access, live.access)
    && saved.html === live.html && saved.prefersBorder === live.prefersBorder
    && CSP_KEYS.every(key => JSON.stringify(saved.csp[key]) === JSON.stringify(live.csp[key]))
}

function normalizeMcpAppHeight(height: number, minimum: number): number {
  return Math.min(MAX_HEIGHT, Math.max(minimum, Math.ceil(Number.isFinite(height) ? height : DEFAULT_HEIGHT)))
}

function rememberMcpAppHeight(subject: string, height: number) {
  knownHeights.delete(subject)
  knownHeights.set(subject, height)
  const [oldest] = knownHeights.keys()
  if (knownHeights.size > MAX_KNOWN_HEIGHTS && oldest !== undefined) knownHeights.delete(oldest)
}

function preservedResult(part: DynamicToolUIPart): PreservedMcpAppResult | null {
  if (isConnectionDiscoveryTool(part.toolName) && (!isRecord(part.input) || (part.input.intent !== "connect" && part.input.type !== "connectors"))) return null
  const openwork = isRecord(part.callProviderMetadata?.openwork) ? part.callProviderMetadata.openwork : null
  const result = openwork && isRecord(openwork.mcpResult)
    ? openwork.mcpResult
    : openwork && isRecord(openwork.mcpApp)
      ? openwork.mcpApp
      : null
  if (!result || !Array.isArray(result.content)) return null
  const content = result.content.filter(isRecord) as Array<Record<string, unknown>>
  if (content.length !== result.content.length) return null
  return {
    content,
    ...(typeof result.isError === "boolean" ? { isError: result.isError } : {}),
    ...(isRecord(result.structuredContent) ? { structuredContent: result.structuredContent } : {}),
    ...(isRecord(result._meta) ? { _meta: result._meta } : {}),
  }
}

export function hasPreservedMcpAppResult(part: DynamicToolUIPart): boolean {
  return preservedResult(part) !== null
}

export function inlineMcpAppLaunch(part: DynamicToolUIPart) {
  const result = preservedResult(part)
  return part.state !== "output-available" || result?.isError ? null : gatewayMcpAppLaunch(result?._meta)
}

export function cloudArtifactReference(part: DynamicToolUIPart) {
  if (preservedResult(part)?._meta?.["openwork/cloudArtifact"] !== true) return null
  const launch = inlineMcpAppLaunch(part)
  if (!launch || launch.toolName !== "open_app" || !isRecord(launch.arguments.input)) return null
  const app = parseMcpAppResourceUri(launch.resourceUri)
  return app && launch.connectionId === app.appId ? app : null
}

export function builtMcpAppId(part: DynamicToolUIPart): string | null {
  const launch = inlineMcpAppLaunch(part)
  const app = launch ? parseMcpAppResourceUri(launch.resourceUri) : null
  return app && launch?.connectionId === app.appId && launch.toolName === "open_app" ? app.appId : null
}

export function gatewayMcpAppLaunch(meta: unknown): OpenworkMcpAppLaunchReference | null {
  if (!isRecord(meta) || !isRecord(meta["openwork/mcpApp"])) return null
  const launch = meta["openwork/mcpApp"]
  if ((launch.connectionId !== undefined && typeof launch.connectionId !== "string")
    || typeof launch.toolName !== "string"
    || typeof launch.resourceUri !== "string"
    || !isRecord(launch.arguments)) return null
  return {
    ...(typeof launch.connectionId === "string" ? { connectionId: launch.connectionId } : {}),
    toolName: launch.toolName,
    resourceUri: launch.resourceUri,
    arguments: launch.arguments,
  }
}

export function buildMcpAppCsp(app: OpenworkMcpAppResource): string {
  const resources = app.csp.resourceDomains.join(" ")
  const withResources = (source: string) => resources ? `${source} ${resources}` : source
  const sourceList = (values: string[]) => values.length ? values.join(" ") : "'none'"
  return [
    "default-src 'none'",
    `script-src ${withResources("'unsafe-inline'")}`,
    `style-src ${withResources("'unsafe-inline'")}`,
    `img-src ${withResources("data: blob:")}`,
    `font-src ${withResources("data:")}`,
    `media-src ${withResources("blob:")}`,
    `connect-src ${sourceList(app.csp.connectDomains)}`,
    `frame-src ${sourceList(app.csp.frameDomains)}`,
    `base-uri ${sourceList(app.csp.baseUriDomains)}`,
    "object-src 'none'",
    "form-action 'none'",
  ].join("; ")
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
}

export function secureMcpAppHtml(app: OpenworkMcpAppResource): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(buildMcpAppCsp(app))}">`
  const html = /<html(?:\s[^>]*)?>/i.exec(app.html)
  if (html?.index !== undefined) {
    const prefix = app.html.slice(0, html.index).replace(/^\uFEFF/, "")
    if (!/^\s*(?:<!doctype\s+html\s*>)?\s*$/i.test(prefix)) {
      throw new Error("The MCP App document contains executable markup before its HTML root.")
    }
    const htmlEnd = html.index + html[0].length
    const head = /<head(?:\s[^>]*)?>/i.exec(app.html)
    if (head?.index !== undefined) {
      if (head.index < htmlEnd || app.html.slice(htmlEnd, head.index).trim()) {
        throw new Error("The MCP App document contains markup before its policy-bearing head.")
      }
      const headEnd = head.index + head[0].length
      return `${app.html.slice(0, headEnd)}${meta}${app.html.slice(headEnd)}`
    }
    const body = /<body(?:\s[^>]*)?>/i.exec(app.html)
    if (body?.index !== undefined && (body.index < htmlEnd || app.html.slice(htmlEnd, body.index).trim())) {
      throw new Error("The MCP App document contains markup before its policy-bearing head.")
    }
    return `${app.html.slice(0, htmlEnd)}<head>${meta}</head>${app.html.slice(htmlEnd)}`
  }
  return `<!doctype html><html><head>${meta}</head><body>${app.html}</body></html>`
}

const HOST_STYLE_SOURCES: Partial<Record<McpUiStyleVariableKey, string>> = {
  "--color-background-primary": "--dls-surface",
  "--color-background-secondary": "--dls-surface-muted",
  "--color-background-tertiary": "--dls-hover",
  "--color-background-inverse": "--dls-accent",
  "--color-background-success": "--green-3",
  "--color-background-warning": "--amber-3",
  "--color-background-danger": "--red-3",
  "--color-background-info": "--blue-3",
  "--color-text-primary": "--dls-text-primary",
  "--color-text-secondary": "--dls-text-secondary",
  "--color-text-inverse": "--dls-accent-fg",
  "--color-text-success": "--green-11",
  "--color-text-warning": "--amber-11",
  "--color-text-danger": "--red-11",
  "--color-text-info": "--blue-11",
  "--color-border-primary": "--dls-border",
  "--color-border-secondary": "--dls-border",
  "--color-border-success": "--green-a6",
  "--color-border-warning": "--amber-a6",
  "--color-border-danger": "--red-a6",
  "--color-border-info": "--blue-a6",
  "--border-radius-lg": "--dls-radius",
  "--shadow-sm": "--dls-card-shadow",
}

function hostStyleVariables(document: Document): McpUiStyles {
  const computed = document.defaultView?.getComputedStyle(document.documentElement)
  const entries: Array<[string, string]> = []
  for (const [target, source] of Object.entries(HOST_STYLE_SOURCES)) {
    const value = computed?.getPropertyValue(source).trim()
    if (value) entries.push([target, value])
  }
  const bodyFont = document.defaultView?.getComputedStyle(document.body).fontFamily
  if (bodyFont) entries.push(["--font-sans", bodyFont])
  return Object.fromEntries(entries) as McpUiStyles
}

export function isActionableMcpAppResolutionError(cause: unknown): boolean {
  return cause instanceof OpenworkServerError && ACTIONABLE_MCP_APP_RESOLUTION_CODES.has(cause.code)
}

function isRetiredFirstPartyConfirmation(toolName: string, result: PreservedMcpAppResult | null): boolean {
  const launch = gatewayMcpAppLaunch(result?._meta)
  if (result?._meta?.["openwork/mcpApp"] !== undefined && !launch) return false
  if (launch?.connectionId !== undefined) return false
  if (/^(?:openwork_|openwork-cloud_)(?:create_skill|update_skill|plugin_flow)$/.test(toolName)) return true
  return /^(?:openwork_|openwork-cloud_)execute_capability$/.test(toolName)
    && (launch?.resourceUri === "ui://openwork/skill-created/v1/view.html"
      || launch?.resourceUri === "ui://openwork/plugin-flow/v1/view.html")
}

const CHAT_MCP_APP_UNAVAILABLE_NOTICE = "Interactive view unavailable. The normal tool result is still available."
const REPLACEMENT_UNAVAILABLE_NOTICE = "The latest version could not open, so the earlier one is still shown."

type Recovery = { onRetry?: () => void; resolveView?: never } | { resolveView: () => void; onRetry?: never }
export function McpAppDiagnosticNotice({ error, notice, onRetry, resolveView, engine }: {
  error: McpAppDiagnostic; notice: string; engine?: "v1" | "v2"
} & Recovery) {
  const compact = engine === "v2" && (error.causeCode === "server_unavailable" || error.causeCode === "mcp_unreachable")
  const [detailsCopied, setDetailsCopied] = useState(false)
  const details = formatMcpAppDiagnostic(error)
  const label = "Retry view"
  const actionClass = compact ? "px-0" : "mt-1 px-0"
  const resolve = error.stage === "resource-resolution" ? resolveView : undefined
  const action = resolve ?? onRetry
  const retry = action ? (
    <PublicPart path="tools.view.retry" active={Boolean(resolve)} value={{ label, invoke: action }}>
      {({ label, invoke }) => <Button type="button" variant="link" size="xs" className={actionClass} onClick={invoke}>{label}</Button>}
    </PublicPart>
  ) : null
  return (
    <div className="mt-2 text-xs text-muted-foreground" role="status">
      {compact ? (
        <div className="flex items-center gap-2">
          <p>View unavailable</p>
          {retry}
        </div>
      ) : <p>{notice} {error.message}</p>}
      {!compact && (error.causeCode === "server_unavailable" || error.causeCode === "mcp_unreachable") ? (
        <p className="mt-1">The connection was not ready. Retry, or check the connection under Settings &gt; Library.</p>
      ) : null}
      {compact ? null : retry}
      <details className="mt-1">
        <summary className="cursor-pointer select-none">Technical details{compact ? null : ` (${error.code})`}</summary>
        <p className="mt-1">Copy these details when reporting the rendering problem.</p>
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-[11px] text-foreground">{details}</pre>
        <button
          type="button"
          className="mt-1 underline underline-offset-2"
          onClick={() => {
            if (!navigator.clipboard) return
            void navigator.clipboard.writeText(details)
              .then(() => setDetailsCopied(true))
              .catch(() => setDetailsCopied(false))
          }}
        >
          {detailsCopied ? "Copied" : "Copy details"}
        </button>
      </details>
    </div>
  )
}

export type McpAppSandboxViewProps = {
  origin: McpAppOrigin
  app: OpenworkMcpAppResource
  resolveLiveActions?: (staleLaunchId?: string, need?: "lease") => Promise<{ origin: McpAppOrigin; app: OpenworkMcpAppResource }>
  goesLiveInPlace?: boolean
  liveReady?: boolean
  renewsLease?: boolean
  toolName: string
  inputArguments: Record<string, unknown>
  result: PreservedMcpAppResult
  connectionController?: ReturnType<typeof createConnectionActionController> | null
  updateMode?: "replace" | "notify"
  onReady?: () => void
  unavailableNotice: string
  onRequestTeardown?: () => void
  initialHeight?: number
  onHeightChange?: (height: number) => void
  presentation?: "inline" | "dashboard"
  onError?: () => void
  onRetry?: () => void
  onRetryLaunch?: () => void
  onAppToolResult?: (result: unknown) => void
  onFixChangedTool?: (tool: string) => Promise<void>
  onKeptRead?: (read: { name: string; arguments: Record<string, unknown> }, result: CallToolResult | null) => void
  openKey?: string
}

function sameMcpAppView(left: McpAppSandboxViewProps, right: McpAppSandboxViewProps) {
  return left.app === right.app && left.origin === right.origin && left.toolName === right.toolName
    && left.presentation === right.presentation && left.updateMode === right.updateMode && left.openKey === right.openKey
    && left.connectionController === right.connectionController && left.resolveLiveActions === right.resolveLiveActions
    && (right.updateMode === "notify" || (left.inputArguments === right.inputArguments && left.result === right.result))
}

export function McpAppSurface({ view, placeholder }: { view: McpAppSandboxViewProps | null; placeholder?: ReactNode }) {
  const measured = useRef(new Map<number, number>())
  const shownHeight = useRef<number | undefined>(undefined)
  return (
    <Handoff item={view} same={sameMcpAppView} placeholder={placeholder}>
      {(shown, layer) => {
        const reportHeight = () => {
          const height = measured.current.get(layer.id)
          if (height === undefined || height === shownHeight.current) return
          shownHeight.current = height
          shown.onHeightChange?.(height)
        }
        return <McpAppSandboxView
          {...shown}
          superseded={!layer.current}
          initialHeight={shownHeight.current ?? shown.initialHeight}
          openKey={shown.openKey === undefined ? undefined : JSON.stringify([shown.openKey, layer.attempt])}
          unavailableNotice={layer.replacing ? REPLACEMENT_UNAVAILABLE_NOTICE : shown.unavailableNotice}
          onRetry={shown.onRetry ?? layer.retry}
          onSettled={() => {
            layer.ready()
            reportHeight()
          }}
          onError={() => {
            layer.failed()
            shown.onError?.()
          }}
          onHeightChange={(height) => {
            measured.current.set(layer.id, height)
            if (layer.visible && layer.current) reportHeight()
          }}
        />
      }}
    </Handoff>
  )
}

function McpAppSandboxView({ origin, app, resolveLiveActions, goesLiveInPlace = false, liveReady = false, renewsLease = true, toolName, inputArguments, result, connectionController, updateMode = "replace", onReady, unavailableNotice, onRequestTeardown, initialHeight, onHeightChange, presentation = "inline", onError, onRetry, onRetryLaunch, onAppToolResult, onFixChangedTool, onKeptRead, openKey, superseded, onSettled }: McpAppSandboxViewProps & { superseded: boolean; onRetry: () => void; onSettled: () => void }) {
  const policy = useContext(McpAppDeviceContext)
  const storageKey = app.access && app.provider && app.launchId && !origin.readOnly
    ? policy?.storageKey(app.provider.connectionId ?? app.provider.id, Boolean(app.provider.connectionId)) : undefined
  const [media, setMedia] = useState<MediaView | null>(null)
  const devices = storageKey && !app.csp.frameDomains.length ? app.access?.devices : undefined
  const openworkServerClient = origin.client
  const workspaceId = origin.workspaceId
  const readOnly = origin.readOnly
  const savedLive = readOnly && Boolean(resolveLiveActions) && goesLiveInPlace
  const renewsStaleLease = savedLive && renewsLease
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeightState] = useState(() => normalizeMcpAppHeight(initialHeight ?? DEFAULT_HEIGHT, MIN_HEIGHT))
  const heightRef = useRef(height)
  const reportedHeightRef = useRef<number | null>(null)
  const [error, setError] = useState<McpAppDiagnostic | null>(null)
  const supersededRef = useRef(superseded)
  supersededRef.current = superseded
  const heldCalls = useRef<Array<() => void>>([])
  const teardownRef = useRef(onRequestTeardown)
  teardownRef.current = onRequestTeardown
  const onHeightChangeRef = useRef(onHeightChange)
  onHeightChangeRef.current = onHeightChange
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const onSettledRef = useRef(onSettled)
  onSettledRef.current = onSettled
  const signIn = useMcpAppSignIn(result)
  const reportToolResultRef = useRef(signIn.reportToolResult)
  reportToolResultRef.current = signIn.reportToolResult
  const onAppToolResultRef = useRef(onAppToolResult)
  onAppToolResultRef.current = onAppToolResult
  const [changedTool, setChangedTool] = useState<string | null>(null)
  const onKeptReadRef = useRef(onKeptRead)
  onKeptReadRef.current = onKeptRead
  const toolDeliveryRef = useRef({ inputArguments, result })
  const deliverToolDataRef = useRef<(() => Promise<void>) | null>(null)
  const replacementInput = updateMode === "replace" ? inputArguments : null
  const replacementResult = updateMode === "replace" ? result : null
  const setHeight = (next: number) => {
    if (heightRef.current !== next) {
      heightRef.current = next
      setHeightState(next)
    }
    if (reportedHeightRef.current !== next && onHeightChangeRef.current) {
      reportedHeightRef.current = next
      onHeightChangeRef.current(next)
    }
  }

  useLayoutEffect(() => {
    if (superseded) return
    for (const release of heldCalls.current.splice(0)) release()
    const next = { inputArguments, result }
    if (sameMcpAppValue(toolDeliveryRef.current, next)) return
    toolDeliveryRef.current = next
    void deliverToolDataRef.current?.()
  }, [inputArguments, result, superseded])

  useLayoutEffect(() => {
    const iframe = iframeRef.current
    const hostDocument = iframe?.ownerDocument
    const hostWindow: ArtifactHostWindow | null | undefined = hostDocument?.defaultView
    if (!iframe || !iframe.contentWindow || !hostDocument || !hostWindow || !openworkServerClient || !workspaceId) return
    let disposed = false
    let actions = createMcpAppActions(origin, app)
    const loads = createMcpAppOpenLoads(openKey)
    let liveLaunchId: string | undefined
    const bindLiveActions = async (staleLaunchId?: string, need?: "lease") => {
      if (!resolveLiveActions) return
      const live = await resolveLiveActions(staleLaunchId, need)
      if (disposed || failed) throw new Error("This artifact view has closed or changed.")
      if (live.origin.readOnly || !live.app.launchId || live.app.serverName !== app.serverName
        || live.app.toolName !== app.toolName || live.app.resourceUri !== app.resourceUri) {
        throw new Error("This artifact view needs a new live binding.")
      }
      if (live.app.launchId === liveLaunchId) return
      actions.dispose()
      actions = createMcpAppActions(live.origin, live.app)
      liveLaunchId = live.app.launchId
    }
    let lastSizeEventAt = 0
    const startedAt = performance.now()
    const checkpoints: string[] = []
    let sandboxDocument: McpAppDiagnostic["sandboxDocument"]
    let failed = false
    let stopSandbox: (() => void) | undefined
    let stopHostContextSync: (() => void) | undefined
    let stopWaitingForVisibility: (() => void) | undefined
    const checkpoint = (name: string) => checkpoints.push(`${name}+${Math.round(performance.now() - startedAt)}ms`)
    const fail = (
      code: string,
      stage: McpAppDiagnosticStage,
      cause: unknown,
      fallback: string,
      sandboxOrigin?: string,
    ) => {
      if (disposed || failed || supersededRef.current) return
      failed = true
      actions.dispose()
      stopSandbox?.()
      const diagnostic: McpAppDiagnostic = {
        code,
        stage,
        message: safeMcpAppDiagnosticMessage(cause, fallback),
        toolName,
        resourceUri: app.resourceUri,
        ...(sandboxOrigin ? { sandboxOrigin } : {}),
        elapsedMs: Math.round(performance.now() - startedAt),
        checkpoints: [...checkpoints],
        ...(sandboxDocument ? { sandboxDocument } : {}),
      }
      console.error(`[OpenWork MCP App] ${code}`, diagnostic)
      setError(diagnostic)
      onErrorRef.current?.()
    }
    checkpoint("resource-resolved")
    if (!readOnly && !app.launchId) {
      fail("MCP_APP_LAUNCH_CONTEXT_MISSING", "resource-resolution", null,
        "This artifact has no live launch context. Update OpenWork and reopen the artifact before using its actions.")
      return
    }
    const sandbox = openworkServerClient.mcpAppSandbox(app, window.location.origin)
    const proxy = new URL(sandbox.url)
    if (devices?.length) {
      proxy.searchParams.set("capture", "1")
      sandbox.url = proxy.href
    }
    const provider = app.provider
    if (hostWindow === window && storageKey && app.access?.dedicated && provider?.viewKey && /^[a-f0-9]{32}$/.test(provider.id)
      && /^[-a-f0-9]{36}$/.test(provider.viewKey) && proxy.protocol === "http:"
      && ["127.0.0.1", "localhost", "[::1]"].includes(proxy.hostname) && sandbox.expectedOrigin !== "null") {
      proxy.searchParams.set("view", provider.id)
      proxy.hash = provider.viewKey
      const dedicated = `http://mcp-${provider.id}.localhost:${proxy.port}`
      proxy.searchParams.set("csp", JSON.stringify({ ...app.csp, frameDomains: [dedicated] }))
      sandbox.url = proxy.href
    }
    let closeMedia: (() => void) | undefined
    if (sandbox.expectedOrigin === window.location.origin) {
      fail(
        "MCP_APP_SANDBOX_ORIGIN_INVALID",
        "sandbox-proxy",
        null,
        "The sandbox resolved to the same origin as the OpenWork host.",
        sandbox.expectedOrigin,
      )
      return
    }
    const currentHostContext = () => ({
      theme: hostDocument.documentElement.dataset.theme === "dark" || hostDocument.documentElement.classList.contains("dark") ? "dark" as const : "light" as const,
      displayMode: "inline" as const,
      availableDisplayModes: ["inline" as const],
      styles: { variables: hostStyleVariables(hostDocument) },
      containerDimensions: { maxHeight: MAX_HEIGHT, width: Math.round(iframe.getBoundingClientRect().width) },
      ...(!readOnly || savedLive ? { experimental: {
        "openwork/result-cache": true,
        ...(!readOnly && connectionController && hasHostConnectionActions(app) ? { "openwork/connection-actions": true } : {}),
      } } : {}),
    })
    const bridge = new AppBridge(
      null,
      { name: "OpenWork", version: "1.0.0" },
      readOnly && !savedLive ? (resolveLiveActions ? { serverTools: {} } : {}) : { serverTools: {}, openLinks: {} },
      { hostContext: currentHostContext() },
    )
    if (!readOnly || savedLive) bridge.onopenlink = async ({ url }) => {
      try {
        await bindLiveActions()
        actions.assertActive()
        await openDesktopUrl(url)
        return {}
      } catch (cause) {
        console.error("[OpenWork MCP App] MCP_APP_OPEN_LINK_BLOCKED", {
          toolName,
          message: safeMcpAppDiagnosticMessage(cause, "The link could not be opened."),
        })
        return { isError: true }
      }
    }
    let resourceDeliveryTimer: number | undefined
    let initializeTimer: number | undefined
    let initialized = false
    let resourceAccepted = false
    let resourceSendAttempts = 0
    let sandboxReadyTimer: number | undefined
    let releaseStartup: (() => void) | undefined
    let navigationStarted = false
    let connected = false

    let pendingHeight: number | null = null
    let sizeSettleTimer: number | undefined
    let settleTimer: number | undefined
    let ready = false
    let settled = false
    const settle = () => {
      window.clearTimeout(settleTimer)
      if (settled || disposed || failed) return
      settled = true
      onSettledRef.current()
    }
    const applyHeight = (requestedHeight: number) => {
      if (sizeSettleTimer !== undefined) window.clearTimeout(sizeSettleTimer)
      sizeSettleTimer = undefined
      pendingHeight = null
      lastSizeEventAt = Date.now()
      setHeight(normalizeMcpAppHeight(requestedHeight, MIN_HEIGHT))
      if (ready) settle()
    }
    bridge.onsizechange = ({ height: requestedHeight }) => {
      if (disposed || failed) return
      if (!Number.isFinite(requestedHeight) || requestedHeight === undefined || requestedHeight <= 0) return
      if (!initialized && requestedHeight < heightRef.current) return
      if (Date.now() - lastSizeEventAt >= SIZE_EVENT_INTERVAL_MS) {
        applyHeight(requestedHeight)
        return
      }
      pendingHeight = requestedHeight
      sizeSettleTimer ??= window.setTimeout(() => {
        sizeSettleTimer = undefined
        if (pendingHeight !== null && !disposed && !failed) applyHeight(pendingHeight)
        pendingHeight = null
      }, SIZE_EVENT_INTERVAL_MS)
    }
    bridge.onrequestteardown = () => {
      if (disposed || failed || supersededRef.current) return
      disposed = true
      stopSandbox?.()
      teardownRef.current?.()
    }
    if (!readOnly || resolveLiveActions) bridge.oncalltool = async ({ name, arguments: args, _meta }) => {
      await untilCurrent()
      const cacheRequest = _meta?.[MCP_APP_CACHE_REQUEST_META]
      const call = { serverName: app.serverName, resourceUri: app.resourceUri, name, args: args ?? {} }
      try {
        if (cacheRequest === "read") {
          const miss = { content: [], isError: true, _meta: { [MCP_APP_CACHED_RESULT_META]: false } }
          const cached = await cachedMcpAppResult(origin, app, name, args ?? {})
          if (!cached) return miss
          const stillAllowed = async () => {
            await bindLiveActions(undefined, "lease")
            const identity = await actions.checkRead(name, args ?? {}).catch(() => null)
            if (disposed || failed) throw new Error("This artifact view has closed or changed.")
            if (identity && identity === cached.providerIdentity) return true
            void forgetMcpAppResult(origin, app, name, args ?? {})
            return false
          }
          if (savedLive && memberAccessConfirmed()) {
            if (disposed || failed) throw new Error("This artifact view has closed or changed.")
            void stillAllowed().catch(() => undefined)
            return cached.result
          }
          return await stillAllowed() ? cached.result : miss
        }
        await bindLiveActions()
        const userInteraction = _meta?.["openwork/userInteraction"] === true
        const callOnce = async () => connectionController
          ? await connectionController.callTool(actions, app, name, args, userInteraction)
          : standardMcpToolResult(await actions.callTool(name, args, userInteraction))
        const callNow = async () => {
          const leaseId = liveLaunchId
          try {
            return await callOnce()
          } catch (cause) {
            if (!renewsStaleLease || !leaseId || !(cause instanceof OpenworkServerError)
              || !["missing_launch_context", "stale_launch_context"].includes(cause.code)) throw cause
            await bindLiveActions(leaseId)
            if (liveLaunchId === leaseId) throw cause
            return await callOnce()
          }
        }
        let toolResult: CallToolResult
        let reused = false
        if (userInteraction) {
          toolResult = await callNow()
          loads.clicked(call, toolResult)
        } else {
          const loaded = await loads.load(call, callNow, async (kept) => {
            const identity = await actions.checkRead(name, args ?? {})
            return identity !== null && identity === kept._meta?.["openwork/providerIdentity"]
          })
          if (disposed || failed) throw new Error("This artifact view has closed or changed.")
          toolResult = loaded.result
          reused = loaded.reused
        }
        if (cacheRequest === "store" && !reused) {
          void rememberMcpAppResult(origin, app, name, args ?? {}, toolResult)
          if (!disposed && !failed) onKeptReadRef.current?.({ name, arguments: args ?? {} }, toolResult)
        }
        if (!disposed && !failed) {
          if (signInPromptFromToolResult(toolResult)) reportToolResultRef.current(toolResult)
          else onAppToolResultRef.current?.(toolResult)
          const changed = changedMcpAppTool(toolResult, name)
          if (changed) setChangedTool(changed)
        }
        return toolResult
      } catch (cause) {
        await untilCurrent()
        if (cacheRequest === "store") {
          void forgetMcpAppResult(origin, app, name, args ?? {})
          onKeptReadRef.current?.({ name, arguments: args ?? {} }, null)
        }
        if (cacheRequest !== "read") loads.failed(call)
        if (!renewsStaleLease && cause instanceof OpenworkServerError && ["missing_launch_context", "stale_launch_context", "inactive_session"].includes(cause.code)) {
          fail("MCP_APP_LAUNCH_CONTEXT_STALE", "resource-resolution", cause, "Reopen the artifact in its original conversation before trying again.")
        }
        throw cause
      }
    }
    const untilCurrent = async () => {
      if (supersededRef.current) await new Promise<void>(resolve => { heldCalls.current.push(resolve) })
    }
    let delivering = false
    let delivered: typeof toolDeliveryRef.current | null = null
    const deliverToolData = async () => {
      if (!initialized || delivering || disposed || failed) return
      delivering = true
      try {
        while (!disposed && !failed) {
          const next = toolDeliveryRef.current
          if (!sameMcpAppValue(delivered, next)) {
            if (delivered !== null) loads.refresh()
            await bridge.sendToolInput({ arguments: next.inputArguments })
            if (disposed || failed) return
            await bridge.sendToolResult({
              content: next.result.content as CallToolResult["content"],
              ...(typeof next.result.isError === "boolean" ? { isError: next.result.isError } : {}),
              ...(next.result.structuredContent ? { structuredContent: next.result.structuredContent } : {}),
              ...(next.result._meta ? { _meta: next.result._meta } : {}),
            })
            if (disposed || failed) return
            delivered = next
          }
          if (next !== toolDeliveryRef.current) continue
          if (!ready) {
            performance.measure("openwork.mcp-app.first-paint", { start: startedAt, duration: performance.now() - startedAt })
            ready = true
            onReadyRef.current?.()
            settleTimer = window.setTimeout(settle, SETTLE_MS)
          }
          if (next === toolDeliveryRef.current) return
        }
      } catch (cause) {
        fail(
          "MCP_APP_TOOL_RESULT_DELIVERY_FAILED",
          "tool-result-delivery",
          cause,
          "The tool result could not be delivered to the initialized view.",
          sandbox.expectedOrigin,
        )
      } finally {
        delivering = false
      }
    }
    deliverToolDataRef.current = deliverToolData
    const syncHostContext = () => {
      if (!disposed && !failed && initialized) bridge.setHostContext(currentHostContext())
    }
    const themeObserver = new hostWindow.MutationObserver(syncHostContext)
    themeObserver.observe(hostDocument.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] })
    const sizeObserver = typeof hostWindow.ResizeObserver === "function" ? new hostWindow.ResizeObserver(syncHostContext) : null
    sizeObserver?.observe(iframe)
    stopHostContextSync = () => {
      themeObserver.disconnect()
      sizeObserver?.disconnect()
    }
    bridge.oninitialized = () => {
      if (disposed || failed || initialized) return
      initialized = true
      syncHostContext()
      releaseStartup?.()
      checkpoint("app-initialized")
      performance.measure("openwork.mcp-app.sandbox-ready", { start: startedAt, duration: performance.now() - startedAt })
      if (resourceDeliveryTimer !== undefined) window.clearTimeout(resourceDeliveryTimer)
      if (initializeTimer !== undefined) window.clearTimeout(initializeTimer)
      void deliverToolData()
    }
    const startInitializeTimer = () => {
      if (initialized || initializeTimer !== undefined) return
      initializeTimer = window.setTimeout(() => {
        const message = sandboxDocument
          ? "The HTML document loaded, but the MCP App did not send ui/notifications/initialized within 10 seconds."
          : "The sandbox accepted the resource, but the MCP App did not complete initialization within 10 seconds."
        fail(
          "MCP_APP_INITIALIZE_TIMEOUT",
          "app-initialization",
          null,
          message,
          sandbox.expectedOrigin,
        )
      }, INITIALIZE_TIMEOUT_MS)
    }
    const markResourceAccepted = () => {
      resourceAccepted = true
      if (resourceDeliveryTimer !== undefined) window.clearTimeout(resourceDeliveryTimer)
      startInitializeTimer()
    }
    const fromSandbox = (event: MessageEvent) => hostWindow === window
      ? event.source === iframe.contentWindow && event.origin === sandbox.expectedOrigin
      : isMcpAppWindowMessage(event, iframe, sandbox.expectedOrigin)
    const handleSandboxDiagnosticMessage = (event: MessageEvent) => {
      if (disposed || failed || !navigationStarted
        || !fromSandbox(event)
        || !isRecord(event.data)) return
      if (event.data.method === "openwork/media-ready" && event.isTrusted && event.ports.length === 1) {
        closeMedia?.()
        if (storageKey && devices?.length && policy) closeMedia = policy.connect(event.ports[0], devices, storageKey, setMedia)
        else event.ports[0].close()
        return
      }
      if (event.data.method === "ui/notifications/sandbox-resource-loaded") {
        const params = isRecord(event.data.params) ? event.data.params : {}
        sandboxDocument = {
          readyState: typeof params.readyState === "string" ? params.readyState : null,
          hasHtmlRoot: typeof params.hasHtmlRoot === "boolean" ? params.hasHtmlRoot : null,
          scriptCount: typeof params.scriptCount === "number" ? params.scriptCount : null,
        }
        checkpoint("resource-document-loaded")
        markResourceAccepted()
        return
      }
      if (event.data.method === "ui/notifications/sandbox-resource-accepted") {
        checkpoint("resource-accepted")
        markResourceAccepted()
        return
      }
      if (event.data.method === "ui/notifications/sandbox-diagnostic") {
        const params = isRecord(event.data.params) ? event.data.params : {}
        const code = typeof params.code === "string" ? params.code : "MCP_APP_SANDBOX_RESOURCE_FAILED"
        checkpoint("sandbox-diagnostic")
        fail(
          code,
          code === "MCP_APP_DOCUMENT_RUNTIME_ERROR" ? "app-initialization" : "resource-delivery",
          typeof params.message === "string" ? params.message : null,
          "The sandbox could not load the MCP App resource.",
          sandbox.expectedOrigin,
        )
      }
    }
    const handleSandboxReady = (event: MessageEvent) => {
      if (disposed || failed || !navigationStarted
        || !fromSandbox(event)
        || !isRecord(event.data)
        || event.data.method !== "ui/notifications/sandbox-proxy-ready") return
      hostWindow.removeEventListener("message", handleSandboxReady)
      checkpoint("sandbox-proxy-ready")
      if (sandboxReadyTimer !== undefined) window.clearTimeout(sandboxReadyTimer)
      const sandboxWindow = iframe.contentWindow
      if (!sandboxWindow) return
      const transport = hostWindow === window
        ? new PostMessageTransport(sandboxWindow, sandboxWindow)
        : new McpAppWindowTransport(hostWindow, iframe, sandbox.expectedOrigin)
      const deliverResource = async () => {
        if (disposed || failed) return
        resourceSendAttempts += 1
        try {
          await bridge.sendSandboxResourceReady({
            html: secureMcpAppHtml(app),
            csp: app.csp,
            sandbox: "allow-scripts",
          })
          checkpoint(resourceSendAttempts === 1 ? "resource-sent" : `resource-resent-${resourceSendAttempts}`)
          if (disposed || failed || resourceAccepted || initialized) return
          resourceDeliveryTimer = window.setTimeout(() => {
            if (disposed || failed || resourceAccepted || initialized) return
            if (resourceSendAttempts < MAX_RESOURCE_SEND_ATTEMPTS) {
              void deliverResource()
              return
            }
            fail(
              "MCP_APP_RESOURCE_ACCEPT_TIMEOUT",
              "resource-delivery",
              null,
              "The sandbox proxy did not acknowledge the MCP App resource after two delivery attempts.",
              sandbox.expectedOrigin,
            )
          }, RESOURCE_ACCEPT_TIMEOUT_MS)
        } catch (cause) {
          fail(
            "MCP_APP_RESOURCE_DELIVERY_FAILED",
            "resource-delivery",
            cause,
            "The host could not deliver the MCP App HTML to the sandbox.",
            sandbox.expectedOrigin,
          )
        }
      }
      void bridge.connect(transport)
        .then(() => {
          if (disposed || failed) return bridge.close().catch(() => undefined)
          connected = true
          checkpoint("bridge-connected")
          return deliverResource()
        })
        .catch((cause) => {
          fail(
            "MCP_APP_RESOURCE_DELIVERY_FAILED",
            "resource-delivery",
            cause,
            "The host could not deliver the MCP App HTML to the sandbox.",
            sandbox.expectedOrigin,
          )
        })
    }
    let stopped = false
    stopSandbox = () => {
      if (stopped) return
      stopped = true
      closeMedia?.()
      stopWaitingForVisibility?.()
      if (deliverToolDataRef.current === deliverToolData) deliverToolDataRef.current = null
      actions.dispose()
      releaseStartup?.()
      hostWindow.removeEventListener("message", handleSandboxDiagnosticMessage)
      hostWindow.removeEventListener("message", handleSandboxReady)
      if (sandboxReadyTimer !== undefined) window.clearTimeout(sandboxReadyTimer)
      if (resourceDeliveryTimer !== undefined) window.clearTimeout(resourceDeliveryTimer)
      if (initializeTimer !== undefined) window.clearTimeout(initializeTimer)
      if (sizeSettleTimer !== undefined) window.clearTimeout(sizeSettleTimer)
      window.clearTimeout(settleTimer)
      if (connected) {
        let teardownTimer: number | undefined
        void Promise.race([
          bridge.teardownResource({}),
          new Promise<void>((resolve) => { teardownTimer = window.setTimeout(resolve, 500) }),
        ]).catch(() => undefined).finally(() => {
          if (teardownTimer !== undefined) window.clearTimeout(teardownTimer)
          return bridge.close().catch(() => undefined)
        })
      } else {
        void bridge.close().catch(() => undefined)
      }
      if (navigationStarted) iframe.removeAttribute("src")
    }
    hostWindow.addEventListener("message", handleSandboxDiagnosticMessage)
    hostWindow.addEventListener("message", handleSandboxReady)
    const startWhenVisible = (start: () => void) => {
      if (presentation === "dashboard" || typeof hostWindow.IntersectionObserver !== "function") return start()
      const observer = new hostWindow.IntersectionObserver((entries) => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer.disconnect()
        stopWaitingForVisibility = undefined
        start()
      }, { rootMargin: "200px 0px" })
      observer.observe(iframe)
      stopWaitingForVisibility = () => observer.disconnect()
    }
    startWhenVisible(() => {
      checkpoint("sandbox-startup-queued")
      releaseStartup = enqueueAppStartup((release) => {
        releaseStartup = release
        navigationStarted = true
        checkpoint("sandbox-navigation-started")
        iframe.setAttribute("sandbox", sandbox.sandbox)
        iframe.src = sandbox.url
        sandboxReadyTimer = window.setTimeout(() => {
          fail(
            "MCP_APP_SANDBOX_PROXY_TIMEOUT",
            "sandbox-proxy",
            null,
            "The sandbox proxy did not report that it was ready within 10 seconds.",
            sandbox.expectedOrigin,
          )
        }, SANDBOX_READY_TIMEOUT_MS)
      })
    })

    return () => {
      disposed = true
      stopHostContextSync?.()
      stopSandbox?.()
    }
  }, [app, replacementInput, openworkServerClient, replacementResult, toolName, workspaceId, readOnly, origin, origin.sessionId, origin.engine, presentation, updateMode, connectionController, resolveLiveActions, openKey, devices, storageKey, policy])

  if (error) return <McpAppDiagnosticNotice error={error} notice={unavailableNotice} onRetry={error.stage === "resource-resolution" && onRetryLaunch ? onRetryLaunch : onRetry} engine={origin.engine} />
  return (
    <>
      {policy && storageKey && app.provider && devices?.length ? <policy.Controls name={app.provider.name} state={media} storageKey={storageKey} devices={devices} /> : null}
      {storageKey && app.access?.devices.length && app.csp.frameDomains.length ? <p role="status" className="mt-2 text-xs text-muted-foreground">Camera and microphone are unavailable in views that embed other sites.</p> : null}
      <McpAppSignInPrompts prompts={signIn.prompts} appTitle={signIn.appTitle} scope={app.resourceUri}
        className={presentation === "dashboard" ? undefined : "mt-3"}
        onSignedIn={(connectionId) => {
          signIn.signedIn(connectionId)
          onRetry()
        }} />
      {changedTool && onFixChangedTool ? <McpAppChangedToolPrompt tool={changedTool} onFix={onFixChangedTool}
        className={presentation === "dashboard" ? "mb-3" : "mt-3"} /> : null}
      <div
        className={cn(
          presentation === "dashboard" ? "overflow-hidden" : "mt-3 overflow-hidden rounded-xl bg-background",
          presentation !== "dashboard" && app.prefersBorder && "border border-border",
        )}
        data-mcp-app-resource={app.resourceUri}
      >
        <iframe
          ref={iframeRef}
          title={`${toolName} interactive view`}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="block w-full border-0 bg-transparent"
          inert={readOnly && Boolean(resolveLiveActions) && !liveReady || undefined}
          aria-busy={readOnly && Boolean(resolveLiveActions) && !liveReady || undefined}
          style={{ height: normalizeMcpAppHeight(height, MIN_HEIGHT) }}
        />
      </div>
    </>
  )
}

export function isNativeConnectionAppLaunch(part: DynamicToolUIPart): boolean {
  const result = preservedResult(part)
  const launch = gatewayMcpAppLaunch(result?._meta)
  if (!launch) return /^(?:openwork_|openwork-cloud_)connection_action$/.test(part.toolName)
  return /^(?:openwork_|openwork-cloud_)/.test(part.toolName) && !launch.connectionId
    && (launch.resourceUri === connectionActionAppResourceUri || launch.resourceUri === legacyConnectionActionAppResourceUri)
}

export function McpAppFrame({ part, origin, onReady }: { part: DynamicToolUIPart; origin?: McpAppOrigin; onReady?: () => void }) {
  const result = preservedResult(part)
  const launch = gatewayMcpAppLaunch(result?._meta)
  if (launch && parseMcpAppResourceUri(launch.resourceUri) && (result?.isError || part.state !== "output-available")) return null
  if (isRetiredFirstPartyConfirmation(part.toolName, result)) return null
  if (isNativeConnectionAppLaunch(part)) return null
  return <EmbeddedMcpAppFrame part={part} origin={origin} onReady={onReady} />
}

function EmbeddedMcpAppFrame({ part, origin: surfaceOrigin, onReady }: { part: DynamicToolUIPart; origin?: McpAppOrigin; onReady?: () => void }) {
  const context = useOptionalMessageList()
  const nextOrigin = surfaceOrigin ?? context?.mcpAppOrigin ?? null
  const { uiStateOwner, readOnly, getConnectionDecision, onMcpReconnect } = context ?? {}
  const origin = useMemo(() => nextOrigin, [nextOrigin?.client, nextOrigin?.workspaceId, nextOrigin?.sessionId, nextOrigin?.engine, nextOrigin?.readOnly])
  const openworkServerClient = origin?.client
  const workspaceId = origin?.workspaceId
  const nextResult = preservedResult(part)
  const nextResultSignature = mcpAppDiscoverySignature(nextResult)
  const resultCache = useRef<{ signature: string; value: PreservedMcpAppResult | null }>({
    signature: nextResultSignature,
    value: nextResult,
  })
  if (resultCache.current.signature !== nextResultSignature) {
    resultCache.current = { signature: nextResultSignature, value: nextResult }
  }
  const result = resultCache.current.value
  const draft = useMemo(() => {
    if (part.toolName !== "save_artifact_view" && !part.toolName.endsWith("_save_artifact_view")
      && !/^(?:openwork_|openwork-cloud_)?preview_artifact_/.test(part.toolName)) return null
    const reference = result?._meta?.["openwork/appDraft"]
    if (!isRecord(reference) || typeof reference.appId !== "string" || typeof reference.revisionId !== "string"
      || typeof reference.title !== "string" || (reference.receiptId !== undefined && typeof reference.receiptId !== "string")) return null
    return { appId: reference.appId, revisionId: reference.revisionId, title: reference.title, receiptId: reference.receiptId }
  }, [part.toolName, result])
  const launch = useMemo(() => gatewayMcpAppLaunch(result?._meta), [result])
  const scope = uiStateOwner ?? JSON.stringify([origin?.workspaceId, origin?.sessionId])
  const sourceConnectionId = launch?.resourceUri === "ui://openwork/connection-action/v2/view.html"
    && launch.toolName === "connection_action" && !launch.connectionId
    && typeof launch.arguments.connectionId === "string" ? launch.arguments.connectionId : null
  const source = useMemo<{ connectionId: string | null; sessionId: string | null }>(
    () => ({ connectionId: null, sessionId: origin?.sessionId ?? null }),
    [scope, origin?.client, origin?.workspaceId, origin?.sessionId, origin?.engine, part.toolCallId])
  source.connectionId ??= sourceConnectionId
  const initialConnectionId = source.connectionId
  const hostRef = useRef({ scope, blocked: readOnly === true, decision: getConnectionDecision?.(part.toolCallId) ?? null, onReconnect: onMcpReconnect })
  hostRef.current = { scope, blocked: readOnly === true || origin?.readOnly === true || initialConnectionId !== sourceConnectionId,
    decision: getConnectionDecision?.(part.toolCallId) ?? null, onReconnect: onMcpReconnect }
  const connectionController = useMemo(() => initialConnectionId
    ? createConnectionActionController({ scope, sessionId: source.sessionId, toolCallId: part.toolCallId,
      connectionId: initialConnectionId, current: () => hostRef.current }) : null,
  [scope, source, part.toolCallId, initialConnectionId])
  connectionController?.observeBinding()
  const [app, setApp] = useState<OpenworkMcpAppResource | null>(null)
  const [previewActions, setPreviewActions] = useState<(() => Promise<{ origin: McpAppOrigin; app: OpenworkMcpAppResource }>) | undefined>()
  const [liveApp, setLiveApp] = useState<OpenworkMcpAppResource | null>(null)
  const previewOrigin = useMemo(() => origin ? { ...origin, readOnly: true } : origin, [origin])
  const [error, setError] = useState<McpAppDiagnostic | null>(null)
  const [appConnection, setAppConnection] = useState<{ toolName: string; output: unknown } | null>(null)
  const [resolveToken, setResolveToken] = useState(0)
  const consumedRetryToken = useRef(0)
  const subject = JSON.stringify([origin?.client.baseUrl, scope, origin?.workspaceId, origin?.sessionId,
    launch ? mcpAppResourceIdentity(launch.resourceUri, launch.connectionId) : part.toolCallId])
  const nextInputArguments = launch?.arguments ?? (isRecord(part.input) ? part.input : {})
  const nextInputSignature = mcpAppDiscoverySignature(nextInputArguments)
  const inputCache = useRef({ signature: nextInputSignature, value: nextInputArguments })
  if (inputCache.current.signature !== nextInputSignature) {
    inputCache.current = { signature: nextInputSignature, value: nextInputArguments }
  }
  const inputArguments = inputCache.current.value
  const resolution = useMemo(() => ({}), [origin, part.toolName, part.toolCallId, result, inputArguments, resolveToken])
  const resolvedFor = useRef<object | null>(null)

  useEffect(() => {
    let cancelled = false
    const live = Promise.withResolvers<{ origin: McpAppOrigin; app: OpenworkMcpAppResource }>()
    void live.promise.catch(() => undefined)
    let launchId: string | undefined
    const release = () => {
      if (launchId && openworkServerClient && workspaceId) {
        void openworkServerClient.releaseMcpApp(workspaceId, launchId).catch(() => undefined)
      }
    }
    let stopCredentialRetry: (() => void) | undefined
    let previewed: OpenworkMcpAppResource | null = null
    setPreviewActions(undefined)
    setLiveApp(null)
    setError(null)
    if (draft || !result || !openworkServerClient || !workspaceId || !origin) return () => { cancelled = true }
    const startedAt = performance.now()
    const checkpoints = ["resolve-started"]
    const usesCloudCredentials = Boolean(launch) || part.toolName.startsWith("openwork-cloud_")
    const credentialScope = { serverBaseUrl: openworkServerClient.baseUrl, workspaceId }
    const credentialRevision = usesCloudCredentials ? readCloudCredentialRevision(credentialScope) : 0
    const manual = consumedRetryToken.current !== resolveToken
    consumedRetryToken.current = resolveToken
    const cancelDiscovery = scheduleCachedMcpAppDiscovery(origin, part.toolName, launch, manual,
        (resolved) => {
          launchId = resolved?.launchId
          if (cancelled) { release(); return }
          resolvedFor.current = resolution
          if (resolved) live.resolve({ origin, app: resolved })
          else live.reject(new Error("This tool no longer advertises an App."))
          if (resolved && previewed && sameMcpAppDocument(previewed, resolved)) {
            setLiveApp(resolved)
            return
          }
          setApp(resolved)
          setPreviewActions(undefined)
        },
        (cause) => {
          live.reject(cause)
          if (cancelled) return
          checkpoints.push(`resolve-failed+${Math.round(performance.now() - startedAt)}ms`)
          if (launch || isActionableMcpAppResolutionError(cause)) {
            const diagnostic: McpAppDiagnostic = {
              code: "MCP_APP_RESOURCE_RESOLUTION_FAILED",
              ...(cause instanceof OpenworkServerError ? { causeCode: cause.code } : {}),
              stage: "resource-resolution",
              message: safeMcpAppDiagnosticMessage(cause, "The interactive view resource could not be resolved."),
              toolName: part.toolName,
              elapsedMs: Math.round(performance.now() - startedAt),
              checkpoints: [...checkpoints],
            }
            console.error(`[OpenWork MCP App] ${diagnostic.code}`, diagnostic)
            setError(diagnostic)
          } else setApp(null)
          if (usesCloudCredentials && cause instanceof OpenworkServerError && cause.code === "mcp_auth_required") {
            stopCredentialRetry = onCloudCredentialRefreshed([credentialScope], credentialRevision,
              () => { if (!cancelled) setResolveToken(token => token + 1) },
            )
          }
        },
        (cached) => {
          if (cancelled) return
          previewed = cached
          resolvedFor.current = resolution
          setApp(cached)
          setPreviewActions(() => async () => {
            const target = await live.promise
            if (sameMcpAppDocument(cached, target.app)) return target
            return new Promise<never>(() => undefined)
          })
        }, credentialRevision, origin.sessionId === null ? Promise.resolve(null) : undefined)
    return () => {
      cancelled = true
      cancelDiscovery()
      stopCredentialRetry?.()
      release()
    }
  }, [draft, launch, openworkServerClient, part.toolName, result, workspaceId, origin, resolution])

  if (draft) return <AppChatArtifact key={`${draft.appId}:${draft.revisionId}:${draft.receiptId}`} {...draft} />
  const viewId = result?._meta?.artifactViewId
  const revisionId = result?._meta?.viewRevisionId
  if (app && resolvedFor.current === resolution && typeof viewId === "string" && typeof revisionId === "string" && app.resourceUri === `ui://openwork/artifacts/${viewId}/views/${revisionId}/index.html`) {
    const artifact = result?.structuredContent?.artifact
    const title = typeof result?._meta?.appTitle === "string" ? result._meta.appTitle : isRecord(artifact) && typeof artifact.title === "string" ? artifact.title : "Artifact preview"
    const receiptId = isRecord(artifact) && typeof artifact.receiptId === "string" ? artifact.receiptId : undefined
    return <AppChatArtifact key={`${viewId}:${revisionId}:${receiptId}`} appId={viewId} revisionId={revisionId} title={title} receiptId={receiptId} />
  }
  if (!result) return null
  if (!origin) return <p role="status">This artifact is missing its conversation origin. Reopen the conversation to use it.</p>
  const retryLaunch = () => setResolveToken((token) => token + 1)
  const resolved = app && resolvedFor.current === resolution ? app : null
  const unreachable = error?.causeCode === "server_unavailable" || error?.causeCode === "mcp_unreachable"
  const notice = error ? <McpAppDiagnosticNotice error={error} notice={CHAT_MCP_APP_UNAVAILABLE_NOTICE} resolveView={retryLaunch} engine={origin.engine} /> : null
  if (error && !unreachable) return notice
  if (!error && !app && (!launch || resolvedFor.current === resolution)) return null
  if (resolved && !resolved.html.trim()) return null
  if (appConnection) return <DashboardConnectionCard toolName={appConnection.toolName} toolCallId={`${part.toolCallId}:app`}
    output={appConnection.output} onConnected={() => { setAppConnection(null); setResolveToken((token) => token + 1) }} />
  const view: McpAppSandboxViewProps | null = resolved && !error ? {
    origin: previewActions && previewOrigin ? previewOrigin : origin,
    resolveLiveActions: previewActions && !origin.readOnly ? previewActions : undefined,
    goesLiveInPlace: Boolean(previewActions),
    liveReady: liveApp !== null,
    renewsLease: false,
    onRetryLaunch: retryLaunch,
    app: resolved,
    toolName: part.toolName,
    inputArguments,
    result,
    connectionController,
    unavailableNotice: CHAT_MCP_APP_UNAVAILABLE_NOTICE,
    onReady,
    openKey: JSON.stringify([scope, part.toolCallId, resolveToken]),
    onRequestTeardown: () => {
      const launchId = (liveApp ?? resolved).launchId
      if (launchId) void origin.client.releaseMcpApp(origin.workspaceId, launchId).catch(() => undefined)
      setApp(null)
    },
    initialHeight: knownHeights.get(subject) ?? DEFAULT_HEIGHT,
    onHeightChange: (next) => rememberMcpAppHeight(subject, next),
    onAppToolResult: (appResult) => {
      if (!isRecord(appResult) || appResult.isError !== true) return
      const toolName = appToolResultConnectionToolName(resolved, part.toolName)
      const match = connectionCardFromMcpToolResult(toolName, appResult)
      if (match) setAppConnection({ toolName, output: match.output })
    },
  } : null
  return (
    <>
      <McpAppSurface key={subject} view={view}
        placeholder={error ? undefined : <McpAppLoading height={knownHeights.get(subject) ?? DEFAULT_HEIGHT} />} />
      {notice}
    </>
  )
}
