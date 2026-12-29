/** @jsxImportSource react */
import { useMemo, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { featureAnalytics } from "@/app/lib/analytics"
import { skipToken, useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeft,
  CalendarClock,
  Clock3,
  Cloud,
  History,
  Monitor,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
} from "lucide-react"
import { useNavigate, useSearchParams } from "react-router"
import { globalSettingsRoute, workspaceSettingsRoute } from "@/react-app/shell/workspace-routes"
import { AgentFace } from "@/react-app/design-system/agent-face"
import type {
  AutomationDetail,
  AutomationRun,
  AutomationState,
  CreateAutomation,
} from "@openwork/types/automations"
import { AUTOMATION_FREE_MODEL, automationScheduleSchema } from "@openwork/types/automations"

import { readDenSettings } from "@/app/lib/den"
import type { OpenworkServerClient } from "@/app/lib/openwork-server"
import type { ModelRef } from "@/app/types"
import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/sonner"
import { CloudSignInEmptyState } from "@/react-app/domains/cloud/cloud-sign-in-banner"
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { AutomationListView } from "./automation-list"
import { AutomationOverview } from "./automation-overview"
import { usePlatform } from "@/react-app/kernel/platform"
import { t } from "../../../i18n"
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal"
import { automationCreationPlacement } from "./automation-availability"
import { resolveAutomationPlacement } from "./automation-placement"
import { AutomationEditor } from "./automation-editor"
import { AutomationShareButton } from "./automation-share-button"
import { LocalAutomationsNotice } from "./local-automations-notice"
import { SharedAutomationsSection } from "./shared-automations-section"
import { automationEditChoices, useAutomationEditorSetup } from "./use-automation-editor-setup"
import {
  ACTIVE_RUN_STATUSES,
  AUTOMATIONS_FAST_POLL_MS,
  describeAutomationError,
  useAutomationActions,
  useAutomationArchiveRestoreEnabled,
  useAutomationDetailQuery,
  useAutomationListQuery,
  useAutomationRunsQuery,
  useAutomationsDenContext,
  useAutomationSharingEnabled,
  useLocalAutomationsContext,
} from "./use-automations"
import { automationExecutionThreadRoute, automationExecutionIdentity, automationLocalSessionRoute } from "./automation-cloud-thread"
import { automationRunConnectionFix, formatAutomationSchedule, formatAutomationTime, runStatusLabel } from "./automation-format"
import type { AutomationModelOption, AutomationProviderCatalog } from "./automation-model-options"
import { describeAutomationModel, preferAutomationModel } from "./automation-model-options"

import { AutomationReceiptCard } from "./automation-receipt-card"
import { AutomationRunDetails } from "./automation-run-details"
import { automationRunMessages, showsAutomationExecutionTranscript } from "@/react-app/kernel/automation-run-messages"
import { AutomationRunTranscript } from "@/react-app/design-system/automation-run-transcript"
import { runResultData, runUsageLabel } from "./automation-run-summary"

const AUTOMATIONS_PAGE_FAST_POLL_MS = AUTOMATIONS_FAST_POLL_MS

function stateLabel(state: AutomationState) {
  if (state === "needs_attention") return "Needs attention"
  return state.slice(0, 1).toUpperCase() + state.slice(1)
}

function stateVariant(state: AutomationState): "default" | "secondary" | "destructive" | "outline" {
  if (state === "active") return "default"
  if (state === "needs_attention") return "destructive"
  return state === "inactive" ? "secondary" : "outline"
}

function runVariant(status: AutomationRun["status"]): "default" | "secondary" | "destructive" | "outline" {
  if (status === "succeeded") return "default"
  if (status === "failed") return "destructive"
  if (ACTIVE_RUN_STATUSES.has(status)) return "secondary"
  return "outline"
}

function ExecutionIcon({ run }: { run: AutomationRun }) {
  return run.executionThread?.executionLocation === "desktop"
    ? <Monitor className="size-3" />
    : <Cloud className="size-3" />
}

const describeError = describeAutomationError

function inputDefaults(models: readonly AutomationModelOption[]): CreateAutomation {
  const first = models[0] ?? AUTOMATION_FREE_MODEL
  return {
    name: "",
    instructions: "",
    schedule: { kind: "daily", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, hour: 9, minute: 0 },
    model: { providerId: first.providerId, modelId: first.modelId, variant: null },
  }
}

function calendarPrefill(params: URLSearchParams): Pick<CreateAutomation, "name" | "instructions" | "schedule"> | null {
  const schedule = automationScheduleSchema.safeParse(safeJson(params.get("schedule")))
  const name = params.get("name")?.trim() ?? ""
  const instructions = params.get("instructions")?.trim() ?? ""
  if (!schedule.success && !name && !instructions) return null
  return {
    name,
    instructions,
    schedule: schedule.success ? schedule.data : inputDefaults([]).schedule,
  }
}

function safeJson(value: string | null): unknown {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function inputFromDetail(detail: AutomationDetail): CreateAutomation {
  return {
    name: detail.automation.name,
    instructions: detail.revision.instructions,
    schedule: detail.revision.schedule,
    model: detail.revision.model,
  }
}

type AutomationApprovals = {
  pending: readonly { automationId: string; runId: string | null; toolName: string; connectionName: string }[]
  renderForRun: (input: {
    automationId: string
    selectedRunId: string | null
    placement: { runId: string; executionTarget: AutomationRun["executionTarget"] } | { knownRunIds: readonly string[] }
    onOpenRun: (runId: string) => void
  }) => ReactNode
  renderStatus: (completedAt: number) => ReactNode
}

function NeedsYesBadge() {
  return <Badge variant="outline" data-run-needs-yes>Needs your yes</Badge>
}

function LoadingState() {
  return (
    <div className="space-y-4 p-6" role="status" aria-label="Loading Automations">
      <Skeleton className="h-14 rounded-2xl" />
      <Skeleton className="h-40 rounded-2xl" />
      <Skeleton className="h-40 rounded-2xl" />
    </div>
  )
}

export function AutomationsPage(props: {
  groupDesktop?: boolean
  providerCatalog?: AutomationProviderCatalog
  executionTranscriptEnabled?: boolean
  agentNames?: ReadonlyMap<string, string>
  approvals?: AutomationApprovals
  workspaceId?: string | null
  serverClient?: OpenworkServerClient | null
  chatModel?: ModelRef | null
  withoutAccount?: boolean
  headerActionsTarget?: HTMLElement | null
  onSignIn?: () => void
} = {}) {
  const denAuth = useDenAuth()
  const platform = usePlatform()
  const navigate = useNavigate()
  const openProviderSettings = () => navigate(props.workspaceId?.trim() ? workspaceSettingsRoute(props.workspaceId.trim(), "ai") : globalSettingsRoute("ai"))
  const [searchParams, setSearchParams] = useSearchParams()
  const [query, setQuery] = useState("")
  const [editing, setEditing] = useState(false)
  const [repairingModel, setRepairingModel] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)

  const denContext = useAutomationsDenContext()
  const localContext = useLocalAutomationsContext(props.serverClient ?? null)
  const context = localContext ?? denContext
  const localAutomationsEnabled = props.withoutAccount === true
  const canCreate = !localContext || localAutomationsEnabled
  const sharingEnabled = useAutomationSharingEnabled(denContext)
  const onboardingImprovement = props.groupDesktop === true
  const archiveRestoreEnabled = useAutomationArchiveRestoreEnabled(context)
  const [archivedFilter, setArchivedFilter] = useState(false)
  const [desktopExpanded, setDesktopExpanded] = useState(false)
  const showArchived = archiveRestoreEnabled && archivedFilter
  const { client, organizationId, ready, queryRoot } = context
  const { client: denClient, ready: denReady } = denContext
  const { busyAction, setBusyAction, refresh, act } = useAutomationActions(context)
  const selectedId = searchParams.get("automation")?.trim() || null
  const selectedRunId = searchParams.get("run")?.trim() || null
  const selectedThreadId = searchParams.get("thread")?.trim() || null
  const creating = canCreate && searchParams.get("create") === "1"
  const workflowId = searchParams.get("workflow")?.trim() || null
  const workflowVersionId = searchParams.get("version")?.trim() || null
  const prefill = calendarPrefill(searchParams)
  const placement = localContext ? "desktop" : automationCreationPlacement()

  const listQuery = useAutomationListQuery(context)
  const { placementChoices, cloudRunAvailable, cloudOptions, connectedAccounts, modelsByPlacement, modelsByPlacementFor, modelsFor } = useAutomationEditorSetup(denContext, props.providerCatalog, props.workspaceId)
  const runnerPresenceQuery = useQuery({
    queryKey: [...queryRoot, "runner-presence"],
    queryFn: denReady && denClient && organizationId
      ? () => denClient.getAutomationDesktopRunnerPresence(organizationId)
      : skipToken,
    retry: false,
    refetchInterval: (queryState) => (queryState.state.data === null ? false : 60_000),
  })
  const noDesktopConnected = runnerPresenceQuery.data?.connected === false
  const detailQuery = useAutomationDetailQuery(context, selectedId)
  const runsQuery = useAutomationRunsQuery(context, selectedId)
  const workflowQuery = useQuery({
    queryKey: [...queryRoot, "workflow", workflowId],
    queryFn: denReady && denClient && organizationId && creating && placement === "cloud" && workflowId
      ? () => denClient.getWorkflow(organizationId, workflowId)
      : skipToken,
  })
  const receiptQuery = useQuery({
    queryKey: [...queryRoot, "receipt", selectedRunId],
    queryFn: () => client!.getAutomationRun(organizationId!, selectedRunId!),
    enabled: ready && Boolean(selectedRunId),
    refetchInterval: (queryState) => {
      const run = queryState.state.data?.run
      return run && ACTIVE_RUN_STATUSES.has(run.status) ? AUTOMATIONS_PAGE_FAST_POLL_MS : false
    },
  })

  const approvalsStatus = props.approvals?.renderStatus(Math.max(0,
    ...(listQuery.data?.items.map((item) => item.latestRun?.finishedAt ?? 0) ?? []),
    ...(runsQuery.data?.items.map((run) => run.finishedAt ?? 0) ?? []),
    receiptQuery.data?.run.finishedAt ?? 0,
    detailQuery.data?.latestRun?.finishedAt ?? 0,
  ))
  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    const items = listQuery.data?.items.filter((item) => (item.automation.state === "archived") === showArchived) ?? []
    if (!normalized) return items
    return items.filter((item) => (
      item.automation.name.toLowerCase().includes(normalized)
      || item.revision.instructions.toLowerCase().includes(normalized)
    ))
  }, [listQuery.data, query, showArchived])

  const openAutomation = (automationId: string | null) => {
    const next = new URLSearchParams()
    if (automationId) next.set("automation", automationId)
    setSearchParams(next)
    setEditing(false)
    setRepairingModel(false)
  }

  if (denAuth.status === "checking") return <LoadingState />
  if (localContext && localAutomationsEnabled && listQuery.isLoading) return <LoadingState />
  if (!denAuth.isSignedIn && (!localContext || listQuery.isError || (!creating && !listQuery.data?.items.length))) {
    return (
      <div className="h-full w-full" data-automations-signed-out>
        <CloudSignInEmptyState
          testId="automations-sign-in"
          icon={<Clock3 />}
          title={t("automations.signed_out_title")}
          onSignIn={props.onSignIn}
        >
          {localContext && localAutomationsEnabled && listQuery.isSuccess ? <>
            <Button variant="outline" onClick={() => setSearchParams(new URLSearchParams({ create: "1" }))}>{t("automations.use_without_account")}</Button>
            <p className="text-xs text-muted-foreground">{t("automations.use_without_account_hint")}</p>
          </> : null}
        </CloudSignInEmptyState>
      </div>
    )
  }
  if (!organizationId || !client) {
    return (
      <div className="mx-auto max-w-xl p-6 pt-16">
        <Alert variant="warning">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Select a Den organization</AlertTitle>
          <AlertDescription>Automations belong to your active Den organization.</AlertDescription>
        </Alert>
      </div>
    )
  }
  if (listQuery.isLoading) return <LoadingState />
  if (listQuery.error) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center gap-4 p-6 pt-16 text-center" role="alert">
        <AlertCircle className="size-8 text-destructive" aria-hidden="true" />
        <div>
          <h2 className="font-medium">Automations unavailable</h2>
          <p className="mt-2 text-sm text-muted-foreground">{describeError(listQuery.error)}</p>
        </div>
        <Button variant="outline" onClick={() => void listQuery.refetch()}><RefreshCw />Retry</Button>
      </div>
    )
  }

  if (creating) {
    const workflow = placement === "cloud" && workflowId && workflowQuery.data?.canSchedule ? workflowQuery.data : undefined
    const workflowVersion = workflow
      ? workflow.versions.find((version) => version.id === workflowVersionId) ?? workflow.currentVersion
      : undefined
    if (placement === "cloud" && workflowId && workflowQuery.isLoading) return <LoadingState />
    const createChoices = workflowId ? [] : placementChoices
    const createPlacement = resolveAutomationPlacement(placement, createChoices)
    const createModels = localContext
      ? { ...modelsByPlacement, desktop: preferAutomationModel(modelsByPlacement.desktop, props.chatModel) }
      : modelsByPlacement
    return (
      <div className="mx-auto max-w-3xl space-y-5 p-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" aria-label="Back to Automations" onClick={() => openAutomation(null)}>
            <ArrowLeft />
          </Button>
          <div>
            <h2 className="text-xl font-semibold">Create Automation</h2>
            <p className="text-sm text-muted-foreground">
              {createChoices.length > 1
                ? "The schedule starts as soon as you create it."
                : createPlacement === "cloud" ? "Runs on your cloud computer. The schedule starts as soon as you create it." : "Runs on your desktop computer. Keep OpenWork open and connected at the scheduled time."}
            </p>
          </div>
        </div>
        {placement === "cloud" && workflowId && workflowQuery.error ? (
          <Alert variant="warning"><AlertCircle /><AlertTitle>Workflow unavailable</AlertTitle><AlertDescription>{describeError(workflowQuery.error)}</AlertDescription></Alert>
        ) : placement === "cloud" && workflowId && workflowQuery.data && !workflowQuery.data.canSchedule ? (
          <Alert variant="warning"><AlertCircle /><AlertTitle>You can run this Workflow manually, but not schedule it</AlertTitle><AlertDescription>Ask a Workflow manager for scheduling access. You can still create an ordinary Automation below.</AlertDescription></Alert>
        ) : null}
        <AutomationEditor
          key={workflowVersion?.id ?? "agent"}
          onOpenProviderSettings={openProviderSettings}
          placement={createPlacement}
          placementChoices={createChoices}
          cloudOptions={cloudOptions}
          onThisComputer={isDesktopRuntime()}
          connectedAccounts={connectedAccounts}
          initial={workflow && workflowVersion
            ? { ...inputDefaults(modelsFor(createPlacement)), name: `${workflow.title} refresh` }
            : prefill ? { ...inputDefaults(createModels[createPlacement]), ...prefill } : undefined}
          initialKey={workflowVersion?.id ?? (prefill ? "calendar" : undefined)}
          pinnedWorkflow={workflow && workflowVersion ? { title: workflow.title, configObjectVersionId: workflowVersion.id } : undefined}
          busy={busyAction === "create"}
          modelOptions={createModels[createPlacement]}
          modelOptionsByPlacement={createModels}
          providerCatalog={props.providerCatalog}
          submitLabel="Create and activate"
          onCancel={() => openAutomation(null)}
          onSave={async (input, chosenPlacement) => {
            setBusyAction("create")
            try {
              const workspaceId = localContext || isDesktopRuntime() ? props.workspaceId?.trim() || null : null
              const detail = chosenPlacement === "cloud" && denClient
                ? await denClient.createCloudAutomation(organizationId, {
                    name: input.name,
                    schedule: input.schedule,
                    action: workflow && workflowVersion
                      ? {
                          kind: "saved_script",
                          script: { pluginId: workflow.pluginId, configObjectId: workflow.configObjectId, configObjectVersionId: workflowVersion.id },
                          input: workflowVersion.exampleInput ?? {},
                        }
                      : { kind: "agent", instructions: input.instructions, model: input.model },
                  })
                : await client.createAutomation(organizationId, {
                    ...input,
                    ...(workspaceId ? { workspaceId } : {}),
                  })
              featureAnalytics.automationCreated(chosenPlacement)
              await refresh()
              openAutomation(detail.automation.id)
              toast.success("Automation created and active")
            } catch (error) {
              toast.error(describeError(error))
            } finally {
              setBusyAction(null)
            }
          }}
        />
      </div>
    )
  }

  if (selectedId) {
    if (detailQuery.isLoading) return <LoadingState />
    if (detailQuery.error || !detailQuery.data) {
      return (
        <div className="mx-auto max-w-xl space-y-4 p-6 pt-16 text-center">
          <AlertCircle className="mx-auto size-8 text-destructive" />
          <p>{describeError(detailQuery.error)}</p>
          <Button variant="outline" onClick={() => openAutomation(null)}>Back to Automations</Button>
        </div>
      )
    }
    const detail = detailQuery.data
    const task = detail.automation
    const modelNeedsAttention = task.needsAttentionReason?.code === "model_access_lost"
      || task.needsAttentionReason?.code === "provider_unavailable"
    const runs = runsQuery.data?.items ?? []
    const selectRun = (runId: string) => setSearchParams(new URLSearchParams({ automation: task.id, run: runId }))
    const pendingForAutomation = props.approvals?.pending.filter((approval) => approval.automationId === task.id)
    const pendingForRun = pendingForAutomation?.filter((approval) => approval.runId === selectedRunId)
    const selectedReceipt = receiptQuery.data?.run.id === selectedRunId && receiptQuery.data.run.automationId === task.id ? receiptQuery.data : undefined
    const connectionFix = selectedReceipt ? automationRunConnectionFix(selectedReceipt.run, selectedReceipt.events, readDenSettings().baseUrl) : null
    const receiptIsLoading = receiptQuery.isLoading || (receiptQuery.isFetching && !selectedReceipt)
    const threadMatches = !selectedThreadId || selectedReceipt?.run.executionThread?.id === selectedThreadId
    const transcriptMessages = selectedReceipt && threadMatches && showsAutomationExecutionTranscript(props.executionTranscriptEnabled === true, {
      actionKind: selectedReceipt.revision.action?.kind,
      hasExecutionThread: Boolean(selectedReceipt.run.executionThread),
      agentId: selectedReceipt.automation.agentId,
    }) ? automationRunMessages(selectedReceipt) : []
    const knownRunIds = runs.map((run) => run.id)
    if (selectedReceipt && threadMatches) knownRunIds.push(selectedReceipt.run.id)
    const localSessionRoute = selectedReceipt?.run.executionThread
      ? automationLocalSessionRoute(selectedReceipt.run.executionThread)
      : null

    const editable = task.state !== "archived" && detail.revision.action?.kind !== "saved_script"
    const detailPlacement = detail.revision.executionTarget ?? "desktop"

    if (editing && editable) {
      const editChoices = automationEditChoices(detailPlacement, placementChoices)
      return (
        <div className="mx-auto max-w-3xl space-y-5 p-6">
          <div>
            <h2 className="text-xl font-semibold">Edit Automation</h2>
            <p className="text-sm text-muted-foreground">Saving creates an immutable revision for future runs.</p>
          </div>
          <AutomationEditor
            onOpenProviderSettings={openProviderSettings}
            placement={detailPlacement}
            placementChoices={editChoices}
            cloudOptions={cloudOptions}
            onThisComputer={isDesktopRuntime()}
            connectedAccounts={connectedAccounts}
            initial={inputFromDetail(detail)}
            initialKey={detail.revision.id}
            busy={busyAction === "update"}
            openModelPickerOnMount={repairingModel}
            modelOptions={modelsFor(detailPlacement, detail.revision.workspaceId)}
            modelOptionsByPlacement={modelsByPlacementFor(detail.revision.workspaceId)}
            providerCatalog={props.providerCatalog}
            submitLabel="Save changes"
            onCancel={() => {
              setEditing(false)
              setRepairingModel(false)
            }}
            onSave={async (input, chosenPlacement) => {
              setBusyAction("update")
              try {
                const localWorkspaceId = isDesktopRuntime() ? props.workspaceId?.trim() || null : null
                await client.updateAutomation(organizationId, task.id, chosenPlacement === detailPlacement ? input : {
                  ...input,
                  executionTarget: chosenPlacement,
                  ...(chosenPlacement === "desktop" && localWorkspaceId ? { workspaceId: localWorkspaceId } : {}),
                })
                await refresh()
                setEditing(false)
                setRepairingModel(false)
                toast.success("Automation updated")
              } catch (error) {
                toast.error(describeError(error))
              } finally {
                setBusyAction(null)
              }
            }}
          />
        </div>
      )
    }

    const edit = () => {
      setRepairingModel(false)
      setEditing(true)
    }
    const deactivate = () => void act("deactivate", async () => {
      await client.deactivateAutomation(organizationId, task.id)
    }, "Automation deactivated. A run already in progress will continue.")
    const activate = () => void act("activate", async () => {
      await client.activateAutomation(organizationId, task.id)
    }, "Automation activated")
    const restore = () => void act("restore", async () => {
      await client.deactivateAutomation(organizationId, task.id)
    }, t("automations.restored"))
    const runNow = () => void act("run", async () => {
      const run = await client.runAutomationNow(organizationId, task.id)
      selectRun(run.id)
    }, "Automation queued")
    const runInCloud = () => void act("run-cloud", async () => {
      const run = await client.runAutomationNow(organizationId, task.id, { executionTarget: "cloud" })
      selectRun(run.id)
    }, "Automation queued in the cloud")
    const cancelRun = (runId: string) => void act(`cancel:${runId}`, async () => {
      await client.cancelAutomationRun(organizationId, runId)
    }, "Run cancellation requested")
    const openRun = (run: AutomationRun) => {
      if (run.executionThread) navigate(automationExecutionThreadRoute(run.executionThread))
      else selectRun(run.id)
    }
    const share = sharingEnabled && task.state !== "archived" ? (
      <AutomationShareButton key={`${organizationId}:${task.id}`} context={denContext} automation={task} refresh={refresh} />
    ) : null
    const notices = <>
      {(detail.revision.executionTarget ?? "desktop") === "desktop"
        && task.state === "active"
        && noDesktopConnected ? (
        <Alert variant="warning" data-automation-runner-offline>
          <AlertCircle />
          <AlertTitle>No desktop connected</AlertTitle>
          <AlertDescription>
            <p>
              This Automation runs on your desktop, and Den cannot see one right now. Occurrences that
              come due are recorded as missed unless a signed-in desktop is running by then.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {task.needsAttentionReason ? (
        <Alert variant={onboardingImprovement ? "default" : "warning"} className={onboardingImprovement ? "rounded-xl border-0 bg-muted/60 text-foreground [&>svg]:text-warning" : undefined} data-automation-model-attention={modelNeedsAttention || undefined}>
          {modelNeedsAttention ? <AlertTriangle /> : <AlertCircle />}
          <AlertTitle>{modelNeedsAttention ? "Model needs attention" : "Action required"}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{task.needsAttentionReason.message}</p>
            {modelNeedsAttention && editable ? (
              <>
                <p>This Automation is paused. Its instructions, schedule, and run history are unchanged.</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setRepairingModel(true)
                    setEditing(true)
                  }}
                >
                  Select a supported model
                </Button>
              </>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
    const runApprovals = selectedReceipt && selectedRunId && !receiptIsLoading && threadMatches
      ? props.approvals?.renderForRun({ automationId: task.id, selectedRunId, placement: { runId: selectedRunId, executionTarget: selectedReceipt.run.executionTarget }, onOpenRun: selectRun })
      : null
    const runDetails = selectedReceipt ? (
      <AutomationRunDetails
        key={selectedRunId}
        events={selectedReceipt.events.filter(({ type }) => type !== "user")}
        pending={pendingForRun}
        result={transcriptMessages.length > 0 && selectedReceipt.run.status === "succeeded" && runResultData(selectedReceipt.run.resultSummary) === null
          ? null : selectedReceipt.run.resultSummary}
        transcript={transcriptMessages.length > 0 ? <AutomationRunTranscript
          scope={JSON.stringify([readDenSettings().baseUrl, organizationId, denAuth.verifiedIdentity?.principalId, selectedReceipt.run.executionThread?.id ?? selectedRunId])}
          messages={transcriptMessages}
          running={ACTIVE_RUN_STATUSES.has(selectedReceipt.run.status)}
          waiting={Boolean(pendingForRun?.length)}
        /> : undefined}
      />
    ) : null
    const receipt = <>
      {!selectedRunId ? null : receiptIsLoading ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : !selectedReceipt ? (
        <Alert variant="warning"><AlertCircle /><AlertDescription>{describeError(receiptQuery.error)}</AlertDescription></Alert>
      ) : !threadMatches ? (
        <Alert variant="warning"><AlertCircle /><AlertDescription>This Cloud thread no longer matches the selected run.</AlertDescription></Alert>
      ) : (
        <div className="space-y-4">
          <AutomationReceiptCard key={selectedRunId} receipt={selectedReceipt} connectionFix={connectionFix} openLink={(url) => platform.openLink(url)}>
            {runDetails}
          </AutomationReceiptCard>
          {receiptQuery.isRefetchError && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <p role="status">Couldn’t refresh this run. Showing the last loaded details.</p>
            <Button size="xs" variant="ghost" disabled={receiptQuery.isFetching} onClick={() => void receiptQuery.refetch()}>Try again</Button>
          </div>}
          <div className="flex flex-wrap items-center gap-2">
            {selectedReceipt.run.executionThread ? (
              <Badge variant="outline"><ExecutionIcon run={selectedReceipt.run} />{automationExecutionIdentity(selectedReceipt.run.executionThread).label}</Badge>
            ) : selectedReceipt.run.status === "queued" ? (
              <Badge variant="outline">{selectedReceipt.run.executionTarget === "cloud" ? "Waiting for cloud computer" : "Waiting for desktop computer"}</Badge>
            ) : (
              <Badge variant="outline">{selectedReceipt.run.executionTarget === "cloud" ? <Cloud className="mr-1 h-3 w-3" /> : <Monitor className="mr-1 h-3 w-3" />}{selectedReceipt.run.executionTarget === "cloud" ? "Cloud computer" : "Desktop computer"}</Badge>
            )}
            {localSessionRoute ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-automation-run-id={selectedReceipt.run.id}
                onClick={() => navigate(localSessionRoute)}
              >
                Open local thread
              </Button>
            ) : null}
          </div>
          {runApprovals}
        </div>
      )}
    </>
    const archiveDialog = (
      <ConfirmModal
        open={archiveOpen}
        variant="danger"
        title="Archive Automation?"
        message="Future runs will stop. Durable run history will remain available in Den."
        confirmLabel="Archive"
        cancelLabel="Cancel"
        onCancel={() => setArchiveOpen(false)}
        onConfirm={() => {
          setArchiveOpen(false)
          void act("archive", async () => {
            await client.archiveAutomation(organizationId, task.id)
            openAutomation(null)
          }, "Automation archived")
        }}
      />
    )
    const approvals = props.approvals?.renderForRun({ automationId: task.id, selectedRunId, placement: { knownRunIds }, onOpenRun: selectRun })
    if (onboardingImprovement) {
      return <>
        <AutomationOverview
          key={task.id}
          detail={detail}
          model={describeAutomationModel(detail.revision.model, modelsFor(detailPlacement, detail.revision.workspaceId))}
          alerts={notices}
          actions={{
            back: () => openAutomation(null),
            edit: editable ? edit : undefined,
            archive: () => setArchiveOpen(true),
            toggle: task.state === "active" ? deactivate : activate,
            restore: archiveRestoreEnabled ? restore : undefined,
            run: runNow,
            runInCloud: detailPlacement === "desktop" && cloudRunAvailable ? runInCloud : undefined,
            busy: busyAction !== null,
            share,
          }}
          history={{
            runs,
            loading: runsQuery.isLoading,
            failed: runsQuery.isError,
            retry: () => void runsQuery.refetch(),
            busy: busyAction !== null,
            activeId: selectedRunId,
            onOpen: openRun,
            onClose: () => openAutomation(task.id),
            onCancel: cancelRun,
            approvals,
            pending: pendingForAutomation,
            receipt,
          }}
        />
        {approvalsStatus}
        {archiveDialog}
      </>
    }

    return (
      <div className="mx-auto max-w-5xl space-y-5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <Button variant="ghost" size="icon" aria-label="Back to Automations" onClick={() => openAutomation(null)}>
              <ArrowLeft />
            </Button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-xl font-semibold">{task.name}</h2>
                <Badge variant={stateVariant(task.state)}>{stateLabel(task.state)}</Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{formatAutomationSchedule(detail.revision.schedule)}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {share}
            {editable ? <Button variant="outline" onClick={edit}><Pencil />Edit</Button> : null}
            {task.state === "active" ? (
              <Button variant="outline" disabled={busyAction !== null} onClick={deactivate}><Square />Deactivate</Button>
            ) : task.state === "inactive" ? (
              <Button variant="outline" disabled={busyAction !== null} onClick={activate}><Play />Activate</Button>
            ) : task.state === "archived" && archiveRestoreEnabled ? (
              <Button variant="outline" disabled={busyAction !== null} onClick={restore}>{t("automations.restore")}</Button>
            ) : null}
            {task.state !== "archived" && detailPlacement === "desktop" && cloudRunAvailable ? (
              <Button variant="outline" data-automation-run-in-cloud disabled={busyAction !== null || task.state === "needs_attention"} onClick={runInCloud}>
                <Cloud />Run in cloud
              </Button>
            ) : null}
            {task.state !== "archived" ? (
              <>
                <Button disabled={busyAction !== null || task.state === "needs_attention"} onClick={runNow}><Play />Run now</Button>
                <Button variant="ghost" size="icon" aria-label="Archive Automation" onClick={() => setArchiveOpen(true)}>
                  <Archive />
                </Button>
              </>
            ) : null}
          </div>
        </div>

        {notices}
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(20rem,0.9fr)]">
          <div className="space-y-5">
            <Card variant="outline">
              <CardHeader>
                <CardTitle>Instructions</CardTitle>
                <CardDescription>Revision {detail.revision.version}</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-wrap text-sm leading-6">{detail.revision.instructions}</p>
              </CardContent>
            </Card>

            <Card variant="outline">
              <CardHeader>
                <CardTitle>{detail.revision.executionTarget === "cloud" ? "Cloud computer" : "Desktop computer"}</CardTitle>
                <CardDescription>{detail.revision.executionTarget === "cloud" ? "Runs on your cloud computer, even when your desktop is offline." : "Runs on your desktop computer. Keep OpenWork open and connected at the scheduled time."}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
                <div className="min-w-0"><span className="text-muted-foreground">Model</span><p className="break-words">{describeAutomationModel(detail.revision.model, modelsFor(detailPlacement, detail.revision.workspaceId))}</p></div>
                <div className="min-w-0"><span className="text-muted-foreground">Next run</span><p className="break-words">{task.state === "needs_attention" ? "No future run scheduled" : formatAutomationTime(task.nextDueAt)}</p></div>
                <div className="min-w-0"><span className="text-muted-foreground">Runtime limit</span><p className="break-words">{Math.round(detail.revision.maximumRuntimeMs / 60_000)} minutes</p></div>
                <div className="min-w-0"><span className="text-muted-foreground">Integrations</span><p className="break-words">Your available OpenWork Connect tools</p></div>
              </CardContent>
            </Card>

            <Card variant="outline">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><History className="size-4" />Run history</CardTitle>
                <CardDescription>Manual and scheduled runs, newest first.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {approvals}
                {runsQuery.isLoading ? <Skeleton className="h-24 rounded-xl" /> : null}
                {!runsQuery.isLoading && runs.length === 0 ? <p className="text-sm text-muted-foreground">No runs yet.</p> : null}
                {runs.map((run) => {
                  const needsYes = pendingForAutomation?.some((approval) => approval.runId === run.id)
                  const usage = ACTIVE_RUN_STATUSES.has(run.status) ? null : runUsageLabel(run.usage, true)
                  return (
                    <div
                      key={run.id}
                      className="flex w-full items-center justify-between gap-3 rounded-xl border border-border p-3 text-left"
                    >
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <Badge variant={runVariant(run.status)}>{runStatusLabel(run)}</Badge>
                          {needsYes && <NeedsYesBadge />}
                          <span className="text-xs text-muted-foreground">{run.trigger}</span>
                          {run.executionThread ? (
                            <span className="flex items-center gap-1 text-xs text-muted-foreground">
                              <ExecutionIcon run={run} />{automationExecutionIdentity(run.executionThread).label}
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-1 block truncate text-xs text-muted-foreground">{formatAutomationTime(run.startedAt ?? run.createdAt)}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        {usage && <span className="text-xs text-muted-foreground">{usage}</span>}
                        {ACTIVE_RUN_STATUSES.has(run.status) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyAction !== null}
                            onClick={() => cancelRun(run.id)}
                          >Cancel</Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => openRun(run)}
                        >Open</Button>
                      </span>
                    </div>
                  )
                })}
              </CardContent>
            </Card>
          </div>

          <Card variant="outline" className="h-fit">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Monitor className="size-4" />Run</CardTitle>
              <CardDescription>{selectedRunId ? "What this run did." : "Select a run to see what it did."}</CardDescription>
            </CardHeader>
            <CardContent>
              {receipt}
            </CardContent>
          </Card>
        </div>
        {approvalsStatus}

        {archiveDialog}
      </div>
    )
  }

  const localNotice = localContext ? null : <LocalAutomationsNotice server={props.serverClient ?? null} />
  const newAutomation = canCreate ? <Button onClick={() => setSearchParams(new URLSearchParams({ create: "1" }))}><Plus />New Automation</Button> : null
  return (
    <div className={onboardingImprovement ? "mx-auto w-full max-w-[980px] space-y-6 px-4 py-6 sm:px-8" : "mx-auto w-full max-w-5xl space-y-5 px-6 py-8 sm:px-8"}>
      {props.headerActionsTarget
        ? createPortal(newAutomation, props.headerActionsTarget)
        : props.headerActionsTarget === undefined ? <div className="flex justify-end">{newAutomation}</div> : null}
      {localNotice}
      <div className={onboardingImprovement ? "flex items-center justify-between gap-3" : "flex max-w-md items-center gap-2"}>
        <div className={onboardingImprovement ? "relative min-w-0 flex-1 sm:max-w-xs" : "relative flex-1"}>
          <Search className={`pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground ${onboardingImprovement ? "z-10" : ""}`} aria-hidden="true" />
          <Input className="pl-9" type={onboardingImprovement ? "search" : undefined} value={query} aria-label="Search Automations" placeholder="Search Automations" onChange={(event) => setQuery(event.currentTarget.value)} />
        </div>
        {archiveRestoreEnabled ? (
          <Button variant={showArchived ? "secondary" : onboardingImprovement ? "ghost" : "outline"} aria-pressed={showArchived} onClick={() => setArchivedFilter(!showArchived)}>
            <Archive />{t("automations.archived")}
          </Button>
        ) : null}
      </div>
      {filteredItems.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><CalendarClock /></EmptyMedia>
            <EmptyTitle>{query ? "No matching Automations" : showArchived ? t("automations.no_archived") : "No Automations yet"}</EmptyTitle>
            {query || !showArchived ? (
              <EmptyDescription>
                {query
                  ? "Try a different search."
                  : placementChoices.length > 1
                    ? "Create a task that runs on your desktops or in the cloud."
                    : placement === "cloud"
                      ? "Create a task that runs on your cloud computer, even when your desktop is offline."
                      : "Create a task for this desktop computer. For tasks that run while it’s offline, create a cloud automation in OpenWork Web."}
              </EmptyDescription>
            ) : null}
          </EmptyHeader>
          {!query && !showArchived && canCreate ? <EmptyContent><Button onClick={() => setSearchParams(new URLSearchParams({ create: "1" }))}><Plus />New Automation</Button></EmptyContent> : null}
        </Empty>
      ) : onboardingImprovement ? (
        <AutomationListView
          items={filteredItems}
          grouped={!query.trim() && !showArchived}
          expanded={desktopExpanded}
          onExpandedChange={setDesktopExpanded}
          onOpen={openAutomation}
          pending={props.approvals?.pending}
          agentNames={props.agentNames}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {filteredItems.map((item) => {
            const agentName = item.automation.agentId ? props.agentNames?.get(item.automation.agentId) : undefined;
            const pending = props.approvals?.pending.filter((approval) => approval.automationId === item.automation.id)
            return <button
              key={item.automation.id}
              type="button"
              data-automation-id={item.automation.id}
              {...(item.automation.state === "needs_attention" ? { "data-automation-needs-attention": true } : {})}
              className="rounded-2xl border border-border bg-card p-4 text-left transition-colors hover:bg-muted/40"
              onClick={() => openAutomation(item.automation.id)}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="flex items-center gap-2 truncate font-medium">
                    {item.automation.state === "needs_attention" ? (
                      <AlertTriangle className="size-4 shrink-0 text-warning" aria-label="Automation needs attention" />
                    ) : null}
                    <span className="truncate">{item.automation.name}</span>
                  </h3>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{item.revision.instructions}</p>
                </div>
                <Badge variant={stateVariant(item.automation.state)}>{stateLabel(item.automation.state)}</Badge>
              </div>
              {agentName && <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground"><AgentFace name={agentName} /><span className="truncate">{agentName}</span></p>}
              <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground" data-automation-computer={item.revision.executionTarget ?? "desktop"}>
                {item.revision.executionTarget === "cloud" ? <Cloud className="size-3.5" aria-hidden="true" /> : <Monitor className="size-3.5" aria-hidden="true" />}
                <span>{item.revision.executionTarget === "cloud" ? "Cloud computer" : "Desktop computer"}</span>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{formatAutomationSchedule(item.revision.schedule)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <span>{item.latestRun ? `Last run: ${runStatusLabel(item.latestRun)}` : `Next: ${formatAutomationTime(item.automation.nextDueAt)}`}</span>
                  {pending && pending.length > 0 && <NeedsYesBadge />}
                </span>
              </div>
            </button>
          })}
        </div>
      )}
      {sharingEnabled && !showArchived ? (
        <SharedAutomationsSection key={organizationId} context={denContext} search={query} refresh={refresh} openAutomation={openAutomation} />
      ) : null}
      {approvalsStatus}
    </div>
  )
}
