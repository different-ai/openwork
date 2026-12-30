import { skipToken, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { availableWebWorkspace, isWebChatComputer, type CloudChatBinding, type CloudChatComputers } from "@openwork/types/den/remote-sessions"
import { DenApiError, type DenClient } from "@/app/lib/den"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { useCloudChatAccess, useDesktopFeature } from "../status/use-desktop-feature"
import { CloudComputerControl, type CloudDirectoryClient } from "../surface/composer/cloud-computer-control"
import { useRemoteHelperScope } from "./use-remote-helper-scope"
import { cloudComputerDirectory, rememberCloudComputer } from "../chat/cloud-computer-preference"

type PickerProps = { sessionId: string; busy: boolean; unreachable: boolean }
type PickerClient = CloudDirectoryClient & Pick<DenClient, "getCloudChatBinding" | "setCloudChatBinding">

const bindingKeyFor = (org: string | null, scope: string | null, sessionId: string | null) => ["den", "cloud-chat-binding", org, scope, sessionId]
export const cloudChatBindingKey = bindingKeyFor
const changeKeyFor = (org: string | null, scope: string | null, sessionId: string | null) => ["den", "cloud-chat-binding-change", org, scope, sessionId]

type BindingTarget = { client: PickerClient; org: string; scope: string; sessionId: string }

export function useCloudChatBinding(target: BindingTarget | null) {
  return useQuery({
    queryKey: bindingKeyFor(target?.org ?? null, target?.scope ?? null, target?.sessionId ?? null),
    queryFn: ({ signal }) => {
      if (!target) throw new Error("Cloud chat is not available.")
      return target.client.getCloudChatBinding(target.org, target.sessionId, signal)
    },
    enabled: target !== null,
    refetchInterval: 10_000,
    refetchOnWindowFocus: "always",
    retry: false,
    networkMode: "always",
    gcTime: 0,
  })
}

export function cloudWorkspaceRevision(binding: CloudChatBinding | undefined, revision: string | null | undefined, computers: CloudChatComputers["computers"] | undefined) {
  if (!revision || binding?.revision !== revision || binding.folder !== "/shared") return null
  const selected = computers?.find(computer => computer.id === binding.computerId)
  return selected?.workspaceFiles === true && availableWebWorkspace(selected) ? revision : null
}

export function useCloudChatComputerSelection(sessionId: string | null, organizationId: string) {
  const scope = useRemoteHelperScope()
  const access = useCloudChatAccess(sessionId ? scope : null)
  const computersEnabled = useDesktopFeature("computers")
  const active = sessionId && scope && access.enabled && access.client && access.organizationId === organizationId
    ? { client: access.client, org: organizationId, scope, sessionId } : null
  const target = computersEnabled ? active : null
  const binding = useCloudChatBinding(target)
  const changing = useIsMutating({ mutationKey: changeKeyFor(organizationId, scope, sessionId), exact: true }) > 0
  const expectedBindingRevision = !active || changing ? undefined
    : !computersEnabled ? null
    : binding.isError ? undefined : binding.data?.revision
  const loadingInitialBinding = !!target && !changing && binding.isLoading
  const directory = useQuery({
    ...(target && expectedBindingRevision && isWebChatComputer(binding.data?.computerId)
      ? cloudComputerDirectory(target.client, target.org, target.scope)
      : { queryKey: ["den", "cloud-chat-computers", null, null], queryFn: skipToken }),
    refetchInterval: 30_000,
  })
  const workspaceRevision = cloudWorkspaceRevision(binding.data, expectedBindingRevision, directory.isError ? undefined : directory.data?.computers)
  return { target, binding, expectedBindingRevision, workspaceRevision, loadingInitialBinding, refreshBinding: target ? binding.refetch : undefined }
}

export function CloudChatComputerPicker({ selection, busy, unreachable }: {
  selection: ReturnType<typeof useCloudChatComputerSelection>
  busy: boolean
  unreachable: boolean
}) {
  if (!selection.target) return null
  return <CloudChatComputerMenu key={JSON.stringify([selection.target.org, selection.target.scope, selection.target.sessionId])}
    {...selection.target} binding={selection.binding} busy={busy} unreachable={unreachable} />
}

function selectionError(error: unknown) {
  if (error instanceof DenApiError) {
    if (error.code === "computer_busy") return "Wait for this turn to finish before changing computers."
    if (error.code === "computer_offline") return "That computer is offline. Choose another computer."
    if (error.status === 409) return "The computer selection changed or this chat is busy. Check the current selection before trying again."
    if (error.status === 403) return "That computer is no longer available to this chat. Choose another computer."
  }
  return "Couldn’t confirm the change. Check the current selection before trying again."
}

export function CloudChatComputerMenu({ client, org, scope, sessionId, binding, busy, unreachable }: PickerProps & BindingTarget & {
  binding: ReturnType<typeof useCloudChatBinding>
}) {
  const cache = useQueryClient()
  const options = cloudComputerDirectory(client, org, scope)
  const bindingKey = bindingKeyFor(org, scope, sessionId)
  const directory = useQuery(options)
  const refresh = () => Promise.all([directory.refetch(), binding.refetch()])
  const change = useMutation({
    mutationKey: changeKeyFor(org, scope, sessionId),
    mutationFn: (selection: { computerId: string | null; revision: string | null }) => client.setCloudChatBinding(org, sessionId, selection),
    retry: false,
    networkMode: "always",
    onSettled: async (saved, _error, requested) => {
      if (saved) {
        if (saved.revision && saved.computerId === requested.computerId) rememberCloudComputer(scope, saved.computerId)
        await cache.cancelQueries({ queryKey: bindingKey, exact: true })
        cache.setQueryData(bindingKey, saved)
      }
      await Promise.all([
        cache.invalidateQueries({ queryKey: bindingKey, exact: true }),
        cache.invalidateQueries({ queryKey: options.queryKey, exact: true }),
      ])
    },
  })
  const queryError = binding.error ?? directory.error
  const locked = binding.error instanceof DenApiError && binding.error.status === 403
  const loading = binding.isPending || directory.isPending
  const refreshing = binding.isFetching || directory.isFetching
  const selected = binding.data
  const computers = directory.data?.computers ?? []
  const fallback = selected?.revision === null ? computers.find(computer => computer.id === "managed" && computer.kind === "cloud_sandbox" && computer.online) : undefined
  const current = computers.find(computer => computer.id === (selected?.computerId ?? fallback?.id))
  const needsSelection = Boolean(selected?.computerId && current && current.folder !== selected.folder)
  const blockedReason = locked ? "Computer access is restricted. Ask your admin."
    : unreachable ? "Can’t reach this chat."
    : busy ? "Wait for this turn to finish before changing computers."
    : null
  const label = locked ? "Computer access restricted"
    : !selected ? "Computer unavailable"
    : selected.computerId === null ? fallback?.label ?? "No computer"
    : selected.label ?? current?.label ?? "Selected computer"
  const status = locked ? null
    : unreachable ? "Chat unreachable"
    : queryError && selected ? "Unavailable"
    : current?.online === false ? "Offline"
    : needsSelection ? "Shared folder changed"
    : selected?.computerId && !current && !loading ? "Unavailable"
    : null
  const disabled = Boolean(blockedReason || queryError || loading || change.isPending)

  function choose(value: string) {
    if (disabled || !selected) return
    const computerId = value || null
    if (computerId === selected.computerId && !needsSelection && !fallback) return
    if (computerId && !computers.some(computer => computer.id === computerId && computer.online)) return
    change.mutate({ computerId, revision: selected.revision })
  }

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5">
      <PublicPart path="computers.cloud.selection" value={{ disabled, locked }}>
        <CloudComputerControl client={client} org={org} scope={scope} computers={queryError ? [] : computers}
          label={label} status={status} selectedId={selected?.computerId ?? fallback?.id ?? null} reselect={needsSelection}
          pending={change.isPending || loading} loading={loading} lockedReason={blockedReason}
          error={queryError ? "Couldn’t verify the available computers." : null}
          refresh={() => { if (!change.isPending && !refreshing) void refresh() }}
          onSelect={choose} clear={!queryError && selected ? () => choose("") : undefined} />
      </PublicPart>
      {change.error ? <PublicPart path="computers.cloud.selection.error" value={{}}>
        <span role="alert" className="text-xs text-muted-foreground">{selectionError(change.error)}</span>
      </PublicPart> : null}
    </div>
  )
}
