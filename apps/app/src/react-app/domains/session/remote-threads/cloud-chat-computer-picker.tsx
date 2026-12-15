import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, Lock, Monitor } from "lucide-react"
import { DenApiError, type DenClient } from "@/app/lib/den"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { COMPACT_MENU_CONTENT_CLASS } from "../sidebar/compact-menu-style"
import { useCloudChatAccess, useDesktopFeature } from "../status/use-desktop-feature"
import { ComputerKindIcon } from "../surface/composer/computer-picker"
import { useRemoteHelperScope } from "./use-remote-helper-scope"

type PickerProps = { sessionId: string; busy: boolean; unreachable: boolean }
type PickerClient = Pick<DenClient, "listCloudChatComputers" | "getCloudChatBinding" | "setCloudChatBinding">

const bindingKeyFor = (org: string | null, scope: string | null, sessionId: string | null) => ["den", "cloud-chat-binding", org, scope, sessionId]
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
  return { target, binding, expectedBindingRevision, refreshBinding: target ? binding.refetch : undefined }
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
  const directoryKey = ["den", "cloud-chat-computers", org, scope]
  const bindingKey = bindingKeyFor(org, scope, sessionId)
  const directory = useQuery({
    queryKey: directoryKey,
    queryFn: ({ signal }) => client.listCloudChatComputers(org, signal),
    retry: false,
    networkMode: "always",
    gcTime: 0,
  })
  const refresh = () => Promise.all([directory.refetch(), binding.refetch()])
  const change = useMutation({
    mutationKey: changeKeyFor(org, scope, sessionId),
    mutationFn: (selection: { computerId: string | null; revision: string | null }) => client.setCloudChatBinding(org, sessionId, selection),
    retry: false,
    networkMode: "always",
    onSettled: async (saved) => {
      if (saved) {
        await cache.cancelQueries({ queryKey: bindingKey, exact: true })
        cache.setQueryData(bindingKey, saved)
      }
      await Promise.all([
        cache.invalidateQueries({ queryKey: bindingKey, exact: true }),
        cache.invalidateQueries({ queryKey: directoryKey, exact: true }),
      ])
    },
  })
  const queryError = binding.error ?? directory.error
  const locked = binding.error instanceof DenApiError && binding.error.status === 403
  const loading = binding.isPending || directory.isPending
  const refreshing = binding.isFetching || directory.isFetching
  const selected = binding.data
  const computers = directory.data?.computers ?? []
  const current = computers.find(computer => computer.id === selected?.computerId)
  const needsSelection = current && current.folder !== selected?.folder
  const blockedReason = locked ? "Computer access is restricted. Ask your admin."
    : unreachable ? "Can’t reach this chat."
    : busy ? "Wait for this turn to finish before changing computers."
    : null
  const label = locked ? "Computer access restricted"
    : !selected ? "Computer unavailable"
    : selected.computerId === null ? "No computer"
    : selected.label ?? current?.label ?? "Selected computer"
  const status = locked ? null
    : unreachable ? "Chat unreachable"
    : queryError && selected ? "Unavailable"
    : current?.online === false ? "Offline"
    : needsSelection ? "Shared folder changed"
    : selected?.computerId && !current && !loading ? "Unavailable"
    : null
  const disabled = Boolean(blockedReason || queryError || loading || refreshing || change.isPending)

  function choose(value: string) {
    if (disabled || !selected) return
    const computerId = value || null
    if (computerId === selected.computerId && !needsSelection) return
    if (computerId && !computers.some(computer => computer.id === computerId && computer.online)) return
    change.mutate({ computerId, revision: selected.revision })
  }

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5">
      <DropdownMenu onOpenChange={open => { if (open && !change.isPending) void refresh() }}>
        <DropdownMenuTrigger render={<Button
          variant="ghost"
          size="xs"
          aria-label="Choose computer"
          aria-busy={loading || change.isPending || undefined}
          aria-description={[label, status, blockedReason].filter(Boolean).join(". ")}
          disabled={busy || unreachable || change.isPending}
          title={blockedReason ?? undefined}
          className="min-w-0 text-muted-foreground"
        />}>
          {locked ? <Lock aria-hidden="true" /> : <Monitor aria-hidden="true" />}
          {loading && !queryError && !selected ? <Skeleton className="h-2.5 w-20" /> : <span className="max-w-40 truncate">{label}</span>}
          {status ? <span className="shrink-0 text-xs">{status}</span> : null}
          <ChevronDown aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" aria-label="Computer" className={cn(COMPACT_MENU_CONTENT_CLASS, "w-64 min-w-0 max-w-(--available-width)")}>
          {queryError ? (
            <>
              <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">{locked ? blockedReason : "Couldn’t verify the available computers."}</p>
              <DropdownMenuItem closeOnClick={false} disabled={refreshing} onClick={() => void refresh()}>Refresh computers</DropdownMenuItem>
            </>
          ) : loading ? (
            <div className="px-2 py-3" role="status">
              <span className="sr-only">Loading computers</span>
              <Skeleton className="h-2.5 w-24" />
            </div>
          ) : (
            <DropdownMenuRadioGroup value={selected?.computerId ?? ""} onValueChange={choose}>
              <DropdownMenuRadioItem value="" disabled={disabled} className="rounded-lg font-normal" closeOnClick>No computer</DropdownMenuRadioItem>
              {computers.map(computer => (
                <DropdownMenuRadioItem
                  key={computer.id}
                  value={computer.id}
                  disabled={disabled || !computer.online}
                  className="rounded-lg font-normal"
                  closeOnClick
                  onClick={computer.id === selected?.computerId && needsSelection ? () => choose(computer.id) : undefined}
                >
                  <ComputerKindIcon kind={computer.kind === "member_machine" ? "desktop" : "local_sandbox"} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate" title={computer.label}>{computer.label}</span>
                  <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{!computer.online ? "Offline" : computer.kind === "member_machine" ? "/shared" : computer.folder}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {change.error ? <span role="alert" className="text-xs text-muted-foreground">{selectionError(change.error)}</span> : null}
    </div>
  )
}
