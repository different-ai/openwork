/** @jsxImportSource react */
import { useMemo, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { featureAnalytics } from "@/app/lib/analytics"
import { useQuery } from "@tanstack/react-query"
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
} from "./use-automations"
import { automationExecutionThreadRoute, automationExecutionIdentity, automationLocalSessionRoute } from "./automation-cloud-thread"
import { automationRunConnectionFix, automationRunNotice, formatAutomationSchedule, formatAutomationTime, runStatusLabel } from "./automation-format"
import type { AutomationModelOption, AutomationProviderCatalog } from "./automation-model-options"
import { describeAutomationModel } from "./automation-model-options"

import { AutomationRunDetails } from "./automation-run-details"
import { automationRunMessages, showsAutomationExecutionTranscript } from "@/react-app/kernel/automation-run-messages"
import { AutomationRunTranscript } from "@/react-app/design-system/automation-run-transcript"
import { runResultData, runUsageLabel } from "./automation-run-summary"

const AUTOMATIONS_PAGE_FAST_POLL_MS = AUTOMATIONS_FAST_POLL_MS

function stateLabel(state: AutomationState) {
  if (state === "needs_attention") return t("connect.state_unavailable_label")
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
  return <Badge variant="outline" data-run-needs-yes>{t("automations.needs_your_yes")}</Badge>
}

function LoadingState() {
  return (
    <div className="space-y-4 p-6" role="status" aria-label={t("automations.loading_automations")}>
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
  const sharingEnabled = useAutomationSharingEnabled(denContext)
  const onboardingImprovement = props.groupDesktop === true
  const archiveRestoreEnabled = useAutomationArchiveRestoreEnabled(denContext)
  const [archivedFilter, setArchivedFilter] = useState(false)
  const [desktopExpanded, setDesktopExpanded] = useState(false)
  const showArchived = archiveRestoreEnabled && archivedFilter
  const { client, organizationId, ready, queryRoot } = denContext
  const { busyAction, setBusyAction, refresh, act } = useAutomationActions(denContext)
  const selectedId = searchParams.get("automation")?.trim() || null
  const selectedRunId = searchParams.get("run")?.trim() || null
  const selectedThreadId = searchParams.get("thread")?.trim() || null
  const creating = searchParams.get("create") === "1"
  const workflowId = searchParams.get("workflow")?.trim() || null
  const workflowVersionId = searchParams.get("version")?.trim() || null
  const prefill = calendarPrefill(searchParams)
  const placement = automationCreationPlacement()

  const listQuery = useAutomationListQuery(denContext)
  const { placementChoices, cloudRunAvailable, cloudOptions, connectedAccounts, modelsByPlacement, modelsByPlacementFor, modelsFor } = useAutomationEditorSetup(denContext, props.providerCatalog, props.workspaceId)
  const runnerPresenceQuery = useQuery({
    queryKey: [...queryRoot, "runner-presence"],
    queryFn: () => client!.getAutomationDesktopRunnerPresence(organizationId!),
    enabled: ready,
    retry: false,
    refetchInterval: (queryState) => (queryState.state.data === null ? false : 60_000),
  })
  const noDesktopConnected = runnerPresenceQuery.data?.connected === false
  const detailQuery = useAutomationDetailQuery(denContext, selectedId)
  const runsQuery = useAutomationRunsQuery(denContext, selectedId)
  const workflowQuery = useQuery({
    queryKey: [...queryRoot, "workflow", workflowId],
    queryFn: () => client!.getWorkflow(organizationId!, workflowId!),
    enabled: ready && creating && placement === "cloud" && Boolean(workflowId),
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
  if (!denAuth.isSignedIn) {
    return (
      <div className="h-full w-full" data-automations-signed-out>
        <CloudSignInEmptyState
          testId="automations-sign-in"
          icon={<Clock3 />}
          title={t("automations.signed_out_title")}
          onSignIn={props.onSignIn}
        />
      </div>
    )
  }
  if (!organizationId || !client) {
    return (
      <div className="mx-auto max-w-xl p-6 pt-16">
        <Alert variant="warning">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>{t("automations.select_a_den_organization")}</AlertTitle>
          <AlertDescription>{t("automations.automations_belong_to_your_active_den")}</AlertDescription>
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
          <h2 className="font-medium">{t("automations.automations_unavailable")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{describeError(listQuery.error)}</p>
        </div>
        <Button variant="outline" onClick={() => void listQuery.refetch()}><RefreshCw />{t("common.retry")}</Button>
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
    return (
      <div className="mx-auto max-w-3xl space-y-5 p-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" aria-label={t("automations.back_to_automations")} onClick={() => openAutomation(null)}>
            <ArrowLeft />
          </Button>
          <div>
            <h2 className="text-xl font-semibold">{t("common.create_automation")}</h2>
            <p className="text-sm text-muted-foreground">
              {createChoices.length > 1
                ? t("automations.the_schedule_starts_as_soon_as_you")
                : createPlacement === "cloud" ? t("automations.runs_on_your_cloud_computer_the_schedule") : t("automations.runs_on_your_desktop_computer_keep_openwork")}
            </p>
          </div>
        </div>
        {placement === "cloud" && workflowId && workflowQuery.error ? (
          <Alert variant="warning"><AlertCircle /><AlertTitle>{t("automations.workflow_unavailable")}</AlertTitle><AlertDescription>{describeError(workflowQuery.error)}</AlertDescription></Alert>
        ) : placement === "cloud" && workflowId && workflowQuery.data && !workflowQuery.data.canSchedule ? (
          <Alert variant="warning"><AlertCircle /><AlertTitle>{t("automations.you_can_run_this_workflow_manually_but")}</AlertTitle><AlertDescription>{t("automations.ask_a_workflow_manager_for_scheduling_access")}</AlertDescription></Alert>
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
            ? { ...inputDefaults(modelsFor(createPlacement)), name: t("automations.refresh", { title: workflow.title }) }
            : prefill ? { ...inputDefaults(modelsFor(createPlacement)), ...prefill } : undefined}
          initialKey={workflowVersion?.id ?? (prefill ? "calendar" : undefined)}
          pinnedWorkflow={workflow && workflowVersion ? { title: workflow.title, configObjectVersionId: workflowVersion.id } : undefined}
          busy={busyAction === "create"}
          modelOptions={modelsFor(createPlacement)}
          modelOptionsByPlacement={modelsByPlacement}
          providerCatalog={props.providerCatalog}
          submitLabel={t("automations.create_and_activate")}
          onCancel={() => openAutomation(null)}
          onSave={async (input, chosenPlacement) => {
            setBusyAction("create")
            try {
              const workspaceId = isDesktopRuntime() ? props.workspaceId?.trim() || null : null
              const detail = chosenPlacement === "cloud"
                ? await client.createCloudAutomation(organizationId, {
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
              toast.success(t("common.automation_created_and_active"))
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
          <Button variant="outline" onClick={() => openAutomation(null)}>{t("automations.back_to_automations")}</Button>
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
    const runNotice = selectedReceipt ? automationRunNotice(selectedReceipt.run) : null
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
            <h2 className="text-xl font-semibold">{t("automations.edit_automation")}</h2>
            <p className="text-sm text-muted-foreground">{t("automations.saving_creates_an_immutable_revision_for")}</p>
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
            submitLabel={t("common.save_changes")}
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
                toast.success(t("automations.automation_updated"))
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
    }, t("automations.automation_deactivated_a_run_already_in"))
    const activate = () => void act("activate", async () => {
      await client.activateAutomation(organizationId, task.id)
    }, t("automations.automation_activated"))
    const restore = () => void act("restore", async () => {
      await client.deactivateAutomation(organizationId, task.id)
    }, t("automations.restored"))
    const runNow = () => void act("run", async () => {
      const run = await client.runAutomationNow(organizationId, task.id)
      selectRun(run.id)
    }, t("automations.automation_queued"))
    const runInCloud = () => void act("run-cloud", async () => {
      const run = await client.runAutomationNow(organizationId, task.id, { executionTarget: "cloud" })
      selectRun(run.id)
    }, t("automations.automation_queued_in_the_cloud"))
    const cancelRun = (runId: string) => void act(`cancel:${runId}`, async () => {
      await client.cancelAutomationRun(organizationId, runId)
    }, t("automations.run_cancellation_requested"))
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
          <AlertTitle>{t("automations.no_desktop_connected")}</AlertTitle>
          <AlertDescription>
            <p>
              {t("automations.this_automation_runs_on_your_desktop_and")}
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {task.needsAttentionReason ? (
        <Alert variant={onboardingImprovement ? "default" : "warning"} className={onboardingImprovement ? "rounded-xl border-0 bg-muted/60 text-foreground [&>svg]:text-warning" : undefined} data-automation-model-attention={modelNeedsAttention || undefined}>
          {modelNeedsAttention ? <AlertTriangle /> : <AlertCircle />}
          <AlertTitle>{modelNeedsAttention ? t("automations.model_needs_attention") : t("automations.action_required")}</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{task.needsAttentionReason.message}</p>
            {modelNeedsAttention && editable ? (
              <>
                <p>{t("automations.this_automation_is_paused_its_instructions")}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setRepairingModel(true)
                    setEditing(true)
                  }}
                >
                  {t("automations.select_a_supported_model")}
                </Button>
              </>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
    const receipt = <>
      {!selectedRunId ? null : receiptIsLoading ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : !selectedReceipt ? (
        <Alert variant="warning"><AlertCircle /><AlertDescription>{describeError(receiptQuery.error)}</AlertDescription></Alert>
      ) : !threadMatches ? (
        <Alert variant="warning"><AlertCircle /><AlertDescription>{t("automations.this_cloud_thread_no_longer_matches_the")}</AlertDescription></Alert>
      ) : (
        <div className="space-y-4">
          {receiptQuery.isRefetchError && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <p role="status">{t("automations.couldnt_refresh_this_run_showing_the_last")}</p>
            <Button size="xs" variant="ghost" disabled={receiptQuery.isFetching} onClick={() => void receiptQuery.refetch()}>{t("common.try_again")}</Button>
          </div>}
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={onboardingImprovement ? "outline" : runVariant(selectedReceipt.run.status)}>{runStatusLabel(selectedReceipt.run)}</Badge>
            {selectedReceipt.run.executionThread ? (
              <Badge variant="outline"><ExecutionIcon run={selectedReceipt.run} />{automationExecutionIdentity(selectedReceipt.run.executionThread).label}</Badge>
            ) : selectedReceipt.run.status === "queued" ? (
              <Badge variant="outline">{selectedReceipt.run.executionTarget === "cloud" ? t("automations.waiting_for_cloud_computer") : t("automations.waiting_for_desktop_computer")}</Badge>
            ) : (
              <Badge variant="outline">{selectedReceipt.run.executionTarget === "cloud" ? <Cloud className="mr-1 h-3 w-3" /> : <Monitor className="mr-1 h-3 w-3" />}{selectedReceipt.run.executionTarget === "cloud" ? t("composer.computer_type_cloud") : t("automations.desktop_computer")}</Badge>
            )}
            {localSessionRoute ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-automation-run-id={selectedReceipt.run.id}
                onClick={() => navigate(localSessionRoute)}
              >
                {t("automations.open_local_thread")}
              </Button>
            ) : null}
          </div>
          {runNotice ? (
            <Alert variant={runNotice.variant} data-automation-run-notice={selectedReceipt.run.id} data-variant={runNotice.variant}>
              <AlertCircle />
              <AlertTitle>{runNotice.title}</AlertTitle>
              <AlertDescription>
                <p>{runNotice.message}</p>
                {connectionFix ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    data-automation-connection-fix={selectedReceipt.run.id}
                    onClick={() => platform.openLink(connectionFix.url)}
                  >{connectionFix.label}</Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          <AutomationRunDetails
            key={selectedRunId}
            events={selectedReceipt.events}
            pending={pendingForRun}
            result={transcriptMessages.length > 0 && selectedReceipt.run.status === "succeeded" && runResultData(selectedReceipt.run.resultSummary) === null
              ? null : selectedReceipt.run.resultSummary}
            transcript={transcriptMessages.length > 0 ? <AutomationRunTranscript
              scope={JSON.stringify([readDenSettings().baseUrl, organizationId, denAuth.verifiedIdentity?.principalId, selectedReceipt.run.executionThread?.id ?? selectedRunId])}
              messages={transcriptMessages}
              running={ACTIVE_RUN_STATUSES.has(selectedReceipt.run.status)}
              waiting={Boolean(pendingForRun?.length)}
            /> : undefined}
          >
            {props.approvals?.renderForRun({ automationId: task.id, selectedRunId, placement: { runId: selectedRunId, executionTarget: selectedReceipt.run.executionTarget }, onOpenRun: selectRun })}
          </AutomationRunDetails>
        </div>
      )}
    </>
    const archiveDialog = (
      <ConfirmModal
        open={archiveOpen}
        variant="danger"
        title={t("automations.archive_automation_2")}
        message={t("automations.future_runs_will_stop_durable_run_history")}
        confirmLabel={t("session_management.archive_side_chat")}
        cancelLabel={t("common.cancel")}
        onCancel={() => setArchiveOpen(false)}
        onConfirm={() => {
          setArchiveOpen(false)
          void act("archive", async () => {
            await client.archiveAutomation(organizationId, task.id)
            openAutomation(null)
          }, t("automations.automation_archived"))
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
            <Button variant="ghost" size="icon" aria-label={t("automations.back_to_automations")} onClick={() => openAutomation(null)}>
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
            {editable ? <Button variant="outline" onClick={edit}><Pencil />{t("common.edit")}</Button> : null}
            {task.state === "active" ? (
              <Button variant="outline" disabled={busyAction !== null} onClick={deactivate}><Square />{t("automations.deactivate")}</Button>
            ) : task.state === "inactive" ? (
              <Button variant="outline" disabled={busyAction !== null} onClick={activate}><Play />{t("automations.activate")}</Button>
            ) : task.state === "archived" && archiveRestoreEnabled ? (
              <Button variant="outline" disabled={busyAction !== null} onClick={restore}>{t("automations.restore")}</Button>
            ) : null}
            {task.state !== "archived" && detailPlacement === "desktop" && cloudRunAvailable ? (
              <Button variant="outline" data-automation-run-in-cloud disabled={busyAction !== null || task.state === "needs_attention"} onClick={runInCloud}>
                <Cloud />{t("automations.run_in_cloud")}
              </Button>
            ) : null}
            {task.state !== "archived" ? (
              <>
                <Button disabled={busyAction !== null || task.state === "needs_attention"} onClick={runNow}><Play />{t("agents.panel_run_now")}</Button>
                <Button variant="ghost" size="icon" aria-label={t("automations.archive_automation_3")} onClick={() => setArchiveOpen(true)}>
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
                <CardTitle>{t("extensions.add_instructions_label")}</CardTitle>
                <CardDescription>{t("automations.revision_2", { version: detail.revision.version })}</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-wrap text-sm leading-6">{detail.revision.instructions}</p>
              </CardContent>
            </Card>

            <Card variant="outline">
              <CardHeader>
                <CardTitle>{detail.revision.executionTarget === "cloud" ? t("composer.computer_type_cloud") : t("automations.desktop_computer")}</CardTitle>
                <CardDescription>{detail.revision.executionTarget === "cloud" ? t("automations.runs_on_your_cloud_computer_even_when") : t("automations.runs_on_your_desktop_computer_keep_openwork")}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
                <div className="min-w-0"><span className="text-muted-foreground">{t("extensions.badge_model")}</span><p className="break-words">{describeAutomationModel(detail.revision.model, modelsFor(detailPlacement, detail.revision.workspaceId))}</p></div>
                <div className="min-w-0"><span className="text-muted-foreground">{t("automations.next_run")}</span><p className="break-words">{task.state === "needs_attention" ? t("automations.no_future_run_scheduled") : formatAutomationTime(task.nextDueAt)}</p></div>
                <div className="min-w-0"><span className="text-muted-foreground">{t("automations.runtime_limit")}</span><p className="break-words">{t("automations.minutes", { round: Math.round(detail.revision.maximumRuntimeMs / 60_000) })}</p></div>
                <div className="min-w-0"><span className="text-muted-foreground">{t("automations.integrations")}</span><p className="break-words">{t("automations.your_available_openwork_connect_tools")}</p></div>
              </CardContent>
            </Card>

            <Card variant="outline">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><History className="size-4" />{t("common.run_history")}</CardTitle>
                <CardDescription>{t("automations.manual_and_scheduled_runs_newest_first")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {approvals}
                {runsQuery.isLoading ? <Skeleton className="h-24 rounded-xl" /> : null}
                {!runsQuery.isLoading && runs.length === 0 ? <p className="text-sm text-muted-foreground">{t("automations.no_runs_yet")}</p> : null}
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
                          >{t("common.cancel")}</Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => openRun(run)}
                        >{t("den.open")}</Button>
                      </span>
                    </div>
                  )
                })}
              </CardContent>
            </Card>
          </div>

          <Card variant="outline" className="h-fit">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Monitor className="size-4" />{t("common.run")}</CardTitle>
              <CardDescription>{selectedRunId ? t("automations.what_this_run_did") : t("automations.select_a_run_to_see_what_it")}</CardDescription>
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

  const newAutomation = <Button onClick={() => setSearchParams(new URLSearchParams({ create: "1" }))}><Plus />{t("automations.new_automation")}</Button>
  return (
    <div className={onboardingImprovement ? "mx-auto w-full max-w-[980px] space-y-6 px-4 py-6 sm:px-8" : "mx-auto w-full max-w-5xl space-y-5 px-6 py-8 sm:px-8"}>
      {props.headerActionsTarget
        ? createPortal(newAutomation, props.headerActionsTarget)
        : props.headerActionsTarget === undefined ? <div className="flex justify-end">{newAutomation}</div> : null}
      <div className={onboardingImprovement ? "flex items-center justify-between gap-3" : "flex max-w-md items-center gap-2"}>
        <div className={onboardingImprovement ? "relative min-w-0 flex-1 sm:max-w-xs" : "relative flex-1"}>
          <Search className={`pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground ${onboardingImprovement ? "z-10" : ""}`} aria-hidden="true" />
          <Input className="pl-9" type={onboardingImprovement ? "search" : undefined} value={query} aria-label={t("automations.search_automations")} placeholder={t("automations.search_automations")} onChange={(event) => setQuery(event.currentTarget.value)} />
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
            <EmptyTitle>{query ? t("automations.no_matching_automations") : showArchived ? t("automations.no_archived") : t("automations.no_automations_yet")}</EmptyTitle>
            {query || !showArchived ? (
              <EmptyDescription>
                {query
                  ? t("automations.try_a_different_search")
                  : placementChoices.length > 1
                    ? t("automations.create_a_task_that_runs_on_your")
                    : placement === "cloud"
                      ? t("automations.create_a_task_that_runs_on_your_2")
                      : t("automations.create_a_task_for_this_desktop_computer")}
              </EmptyDescription>
            ) : null}
          </EmptyHeader>
          {!query && !showArchived ? <EmptyContent><Button onClick={() => setSearchParams(new URLSearchParams({ create: "1" }))}><Plus />{t("automations.new_automation")}</Button></EmptyContent> : null}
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
                      <AlertTriangle className="size-4 shrink-0 text-warning" aria-label={t("automations.automation_needs_attention")} />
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
                <span>{item.revision.executionTarget === "cloud" ? t("composer.computer_type_cloud") : t("automations.desktop_computer")}</span>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{formatAutomationSchedule(item.revision.schedule)}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <span>{item.latestRun ? t("automations.last_run_2", { run_status_label: runStatusLabel(item.latestRun) }) : t("automations.next", { next_due_at: formatAutomationTime(item.automation.nextDueAt) })}</span>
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
