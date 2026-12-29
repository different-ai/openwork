import { useCallback, useMemo, useRef, useState } from "react";
import type { NativeAccess } from "@openwork/types/computer-picker";
import { keepPreviousData, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID, type PickerComputer, type PickerLockCode, type PickerSandboxMode, type SessionComputerSelectResponse, type SessionComputerState } from "@openwork/types/computer-picker";

import { markFeatureUsed } from "@/app/lib/den";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { sandboxSettingsQuery, sandboxStatusQueryKey } from "@/react-app/infra/use-sandbox";
import { useDesktopFeature } from "../../status/use-desktop-feature";
import { usePendingComputerStore } from "./pending-computer-store";

export type SessionComputerTarget = {
  visible: boolean;
  computers: readonly PickerComputer[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  pending: boolean;
  sandboxMode: PickerSandboxMode | null;
  lockedReason: string | null;
  lockedCode: PickerLockCode | "busy" | "unverified" | null;
  select(computerId: string): void;
  setAccess?(computerId: string, access: NativeAccess): void;
  stageAccess?(computerId: string, access: NativeAccess): Promise<boolean>;
  refresh(): void;
  refreshAndSelect(computerId: string): Promise<boolean>;
  turnOffSandbox(): Promise<"off" | "pending" | "required" | "busy">;
  switchFromSandbox(computerId: string): Promise<"switched" | "pending" | "required" | "off" | "busy">;
};

type SessionComputerClient = Pick<OpenworkServerClient, "baseUrl" | "getSessionComputers" | "setSessionComputer" | "setSandboxSettings">;

type SessionComputerInput = {
  client: SessionComputerClient | null;
  workspaceId: string | null;
  sessionId: string | null;
  draftKey?: string | null;
  busy?: boolean;
  enabled?: boolean;
};

type SessionComputerSession = {
  client: Pick<SessionComputerClient, "setSessionComputer">;
  workspaceId: string;
  sessionId: string;
};

const noComputers: readonly PickerComputer[] = [];
const computerQueryKey = (baseUrl: string | null, workspaceId: string | null, sessionId: string | null) =>
  ["session-computer", baseUrl, workspaceId, sessionId ?? null] as const;

type SelectionVariables = SessionComputerSession & {
  computerId: string;
  access?: NativeAccess;
  queryKey: readonly [...ReturnType<typeof computerQueryKey>, number];
};

type FreshComputerList = { data: SessionComputerState; queryKey: SelectionVariables["queryKey"] };

function selectErrorMessage(error: unknown) {
  return (error instanceof Error ? error.message : typeof error === "string" ? error : "")
    || t("composer.computer_picker_select_failed");
}

function writeDraftComputer(draftKey: string, computerId: string) {
  const store = usePendingComputerStore.getState();
  if (computerId === THIS_COMPUTER_ID) store.clear(draftKey);
  else store.choose(draftKey, computerId);
}

export function useSessionComputer({
  client, workspaceId, sessionId, draftKey, busy = false, enabled = true,
}: SessionComputerInput): SessionComputerTarget {
  const featureEnabled = useDesktopFeature("computers");
  const canRead = featureEnabled && enabled && !!client && !!workspaceId;
  const queryClient = useQueryClient();
  const [turn, setTurn] = useState({ busy, finished: 0 });
  if (turn.busy !== busy) setTurn({ busy, finished: busy ? turn.finished : turn.finished + 1 });

  const baseUrl = client?.baseUrl ?? null;
  const targetKey = useMemo(() => computerQueryKey(baseUrl, workspaceId, sessionId), [baseUrl, workspaceId, sessionId]);
  const queryKey = useMemo(() => [...targetKey, turn.finished] as const, [targetKey, turn.finished]);
  const selectionChatKey = JSON.stringify([targetKey, sessionId ? null : draftKey ?? null]);
  const currentChat = useRef({ key: selectionChatKey, queryKey, canRead, busy });
  currentChat.current = { key: selectionChatKey, queryKey, canRead, busy };
  const query = useQuery({
    queryKey,
    queryFn: canRead ? () => client.getSessionComputers(workspaceId, sessionId) : skipToken,
    placeholderData: (previousData, previousQuery) =>
      targetKey.every((part, index) => part === previousQuery?.queryKey[index])
        ? keepPreviousData(previousData)
        : undefined,
    retry: false,
    staleTime: 10_000,
    refetchInterval: query => query.state.data?.computers.some(c => c.accessExpires) ? 10_000 : false,
    refetchOnWindowFocus: true,
  });
  const { refetch } = query;
  const refresh = useCallback(() => {
    if (canRead) void refetch();
  }, [canRead, refetch]);

  const mutation = useMutation({
    mutationKey: targetKey,
    mutationFn: ({ client, workspaceId, sessionId, computerId, access }: SelectionVariables) =>
      access ? client.setSessionComputer(workspaceId, sessionId, computerId, access) : client.setSessionComputer(workspaceId, sessionId, computerId),
    onSuccess: async (result, { queryKey }) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, result);
      const latestQueryKey = currentChat.current.queryKey;
      if (queryKey.at(-1) !== latestQueryKey.at(-1) && queryKey.slice(0, -1).every((part, index) => part === latestQueryKey[index])) {
        await queryClient.cancelQueries({ queryKey: latestQueryKey, exact: true });
        void queryClient.invalidateQueries({ queryKey: latestQueryKey, exact: true });
      }
      if (result.selected) markFeatureUsed("computers");
      else toast.error(result.message);
    },
    onError: (error, { queryKey }) => {
      toast.error(selectErrorMessage(error));
      void queryClient.refetchQueries({ queryKey, exact: true, type: "active" });
    },
  });

  const { mutate, mutateAsync, isPending } = mutation;
  const draftChoice = usePendingComputerStore((state) => !sessionId && draftKey ? state.choices[draftKey] : undefined);
  const chatKey = targetKey.join("\n");
  const answer = canRead ? query.data : undefined;
  const [confirmed, setConfirmed] = useState<{ chatKey: string; state: SessionComputerState } | null>(null);
  if (answer?.status === "enabled" && (confirmed?.chatKey !== chatKey || confirmed.state !== answer)) {
    setConfirmed({ chatKey, state: answer });
  }
  const lastConfirmed = answer?.status === "unavailable" && confirmed?.chatKey === chatKey ? confirmed.state : undefined;
  const shown = answer?.status === "enabled" ? answer : lastConfirmed;
  const visible = shown !== undefined;
  const computers = shown?.computers ?? noComputers;
  const sandboxMode = shown?.sandboxMode ?? null;
  const serverLockedReason = shown?.lockedReason;
  const sandboxLocked = serverLockedReason != null && (shown?.lockedCode === "local_sandbox" || shown?.lockedCode === "local_sandbox_required");
  const selectedId = sessionId
    ? shown?.selectedId ?? null
    : sandboxLocked
      ? (sandboxMode === "only" && computers.some((computer) => computer.id === LOCAL_SANDBOX_ID) ? LOCAL_SANDBOX_ID : THIS_COMPUTER_ID)
      : typeof draftChoice === "string" ? draftChoice : THIS_COMPUTER_ID;
  const selectedName = computers.find((computer) => computer.id === selectedId)?.name
    ?? (selectedId === null || selectedId === THIS_COMPUTER_ID ? t("composer.computer_type_this_computer") : t("composer.computer_picker_other_computer"));
  const lockedCode = lastConfirmed
    ? "unverified"
    : serverLockedReason != null
      ? shown?.lockedCode ?? null
      : busy ? "busy" : null;
  let lockedReason = serverLockedReason ?? null;
  if (lockedCode === "unverified") {
    lockedReason = t("composer.computer_picker_unverified", { computer: selectedName });
  } else if (lockedCode === "local_sandbox_required") {
    lockedReason = t("composer.computer_picker_lock_sandbox_required_detail");
  } else if (lockedCode === "local_sandbox") {
    lockedReason = sandboxMode === "only"
      ? t("composer.computer_picker_lock_sandbox_only")
      : t("composer.computer_picker_lock_sandbox_tools");
  } else if (lockedCode === "busy") {
    lockedReason = t("composer.computer_picker_busy");
  }

  const select = useCallback((computerId: string) => {
    if (!visible || lockedReason != null || isPending) return;
    if (sessionId && client && workspaceId) {
      mutate({ client, workspaceId, sessionId, computerId, queryKey });
    } else if (draftKey) {
      writeDraftComputer(draftKey, computerId);
    }
  }, [client, draftKey, isPending, lockedReason, mutate, queryKey, sessionId, visible, workspaceId]);

  const readUnlockedList = useCallback(async (): Promise<FreshComputerList | null> => {
    const start = currentChat.current;
    if (!canRead || !start.canRead || start.key !== selectionChatKey) return null;
    const read = await refetch({ throwOnError: true }).catch(() => null);
    const current = currentChat.current;
    const data = read?.data;
    if (current.key !== selectionChatKey || !current.canRead || !read?.isSuccess || read.isPlaceholderData
      || data?.status !== "enabled" || data.lockedReason != null) return null;
    return { data, queryKey: current.queryKey };
  }, [canRead, refetch, selectionChatKey]);

  const selectFromList = useCallback(async ({ data, queryKey }: FreshComputerList, computerId: string): Promise<boolean> => {
    const current = currentChat.current;
    if (current.key !== selectionChatKey || current.queryKey !== queryKey || !current.canRead || current.busy) return false;
    if (computerId !== THIS_COMPUTER_ID && !data.computers.some((computer) => computer.id === computerId && computer.selectable)) return false;

    if (sessionId && client && workspaceId) {
      try {
        const result = await mutateAsync({ client, workspaceId, sessionId, computerId, queryKey });
        return result.selected;
      } catch {
        return false;
      }
    }
    if (!draftKey) return false;
    writeDraftComputer(draftKey, computerId);
    return true;
  }, [client, draftKey, mutateAsync, selectionChatKey, sessionId, workspaceId]);

  const refreshAndSelect = useCallback(async (computerId: string) => {
    const list = await readUnlockedList();
    return list ? selectFromList(list, computerId) : false;
  }, [readUnlockedList, selectFromList]);

  const turnOffSandboxAndRead = useCallback(async (): Promise<FreshComputerList | "pending" | "required" | "busy"> => {
    if (!client || !workspaceId) throw new Error(t("context_panel.no_server_workspace"));
    if (currentChat.current.busy) return "busy";
    const settings = await client.setSandboxSettings(workspaceId, { useSandbox: false, forceSandbox: false });
    const connection = { client: null, workspaceId };
    const withBaseUrl = (queryKey: readonly unknown[]) => queryKey.map((part) => part === undefined ? client.baseUrl : part);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: withBaseUrl(sandboxSettingsQuery(connection).queryKey) }),
      queryClient.invalidateQueries({ queryKey: withBaseUrl(sandboxStatusQueryKey(connection)) }),
    ]);
    if (settings.managedUse || settings.managedForce) {
      await readUnlockedList();
      return "required";
    }
    if (settings.pending || settings.effectiveUseSandbox || settings.effectiveForceSandbox) return "pending";
    return await readUnlockedList() ?? "pending";
  }, [client, queryClient, readUnlockedList, workspaceId]);

  const turnOffSandbox = useCallback<SessionComputerTarget["turnOffSandbox"]>(async () => {
    const result = await turnOffSandboxAndRead();
    return typeof result === "string" ? result : "off";
  }, [turnOffSandboxAndRead]);

  const switchFromSandbox = useCallback<SessionComputerTarget["switchFromSandbox"]>(async (computerId) => {
    const result = await turnOffSandboxAndRead();
    if (typeof result === "string") return result;
    return await selectFromList(result, computerId) ? "switched" : "off";
  }, [selectFromList, turnOffSandboxAndRead]);

  return {
    visible,
    computers,
    selectedId,
    loading: canRead && query.isLoading,
    error: canRead && !query.data ? query.error?.message ?? null : null,
    pending: isPending,
    sandboxMode,
    lockedReason,
    lockedCode,
    select,
    setAccess: sessionId && client && workspaceId && !lastConfirmed ? (computerId, access) => {
      if (isPending || (lockedReason && access.mode !== "ask")) return;
      mutate({ client, workspaceId, sessionId, computerId, access, queryKey });
    } : undefined,
    stageAccess: sessionId && client && workspaceId && !lastConfirmed && serverLockedReason == null ? async (computerId, access) => {
      if (isPending || !access.afterApproval || currentChat.current.key !== selectionChatKey) return false;
      const result = await mutateAsync({ client, workspaceId, sessionId, computerId, access, queryKey }).catch(() => null);
      return !!result?.selected && currentChat.current.key === selectionChatKey;
    } : undefined,
    refresh,
    refreshAndSelect,
    turnOffSandbox,
    switchFromSandbox,
  };
}

export async function applyPendingSessionComputer({
  client, workspaceId, sessionId, draftKey,
}: Omit<SessionComputerSession, "client"> & { client: SessionComputerSession["client"] | null; draftKey: string }): Promise<void> {
  const choice = usePendingComputerStore.getState().choices[draftKey];
  if (!choice || choice === THIS_COMPUTER_ID) return;
  if (typeof choice !== "string") throw new Error("Choose a computer for this workspace before sending.");
  if (!client) throw new Error("This workspace can’t run sessions on another computer. Choose this computer and try again.");

  let result: SessionComputerSelectResponse;
  try {
    result = await client.setSessionComputer(workspaceId, sessionId, choice);
  } catch (error) {
    throw new Error(selectErrorMessage(error));
  }
  if (!result.selected) throw new Error(result.message);
  const store = usePendingComputerStore.getState();
  if (store.choices[draftKey] === choice) store.clear(draftKey);
  markFeatureUsed("computers");
}
