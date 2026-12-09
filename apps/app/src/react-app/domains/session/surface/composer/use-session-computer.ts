import { useCallback, useState } from "react";
import { keepPreviousData, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { THIS_COMPUTER_ID, type PickerComputer, type SessionComputerSelectResponse, type SessionComputerState } from "@openwork/types/computer-picker";

import { markFeatureUsed } from "@/app/lib/den";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useDesktopFeature } from "../../status/use-desktop-feature";
import { usePendingComputerStore } from "./pending-computer-store";

export type SessionComputerTarget = {
  visible: boolean;
  computers: readonly PickerComputer[];
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  pending: boolean;
  lockedReason: string | null;
  lockedCode: "local_sandbox" | "busy" | "unverified" | null;
  select(computerId: string): void;
  refresh(): void;
};

type SessionComputerClient = Pick<OpenworkServerClient, "baseUrl" | "getSessionComputers" | "setSessionComputer">;

type SessionComputerInput = {
  client: SessionComputerClient | null;
  workspaceId: string | null;
  sessionId: string | null;
  draftKey?: string | null;
  busy?: boolean;
  enabled?: boolean;
};

type SessionComputerSession = {
  client: SessionComputerClient;
  workspaceId: string;
  sessionId: string;
};

const noComputers: readonly PickerComputer[] = [];
const computerQueryKey = (baseUrl: string | null, workspaceId: string | null, sessionId: string | null) =>
  ["session-computer", baseUrl, workspaceId, sessionId ?? null] as const;

function selectErrorMessage(error: unknown) {
  return (error instanceof Error ? error.message : typeof error === "string" ? error : "")
    || t("composer.computer_picker_select_failed");
}

export function useSessionComputer({
  client, workspaceId, sessionId, draftKey, busy = false, enabled = true,
}: SessionComputerInput): SessionComputerTarget {
  const featureEnabled = useDesktopFeature("computers");
  const canRead = featureEnabled && enabled && !!client && !!workspaceId;
  const queryClient = useQueryClient();
  const [turn, setTurn] = useState({ busy, finished: 0 });
  if (turn.busy !== busy) setTurn({ busy, finished: busy ? turn.finished : turn.finished + 1 });

  const targetKey = computerQueryKey(client?.baseUrl ?? null, workspaceId, sessionId);
  const queryKey = [...targetKey, turn.finished] as const;
  const query = useQuery({
    queryKey,
    queryFn: canRead ? () => client.getSessionComputers(workspaceId, sessionId) : skipToken,
    placeholderData: (previousData, previousQuery) =>
      targetKey.every((part, index) => part === previousQuery?.queryKey[index])
        ? keepPreviousData(previousData)
        : undefined,
    retry: false,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });
  const { refetch } = query;
  const refresh = useCallback(() => {
    if (canRead) void refetch();
  }, [canRead, refetch]);

  const mutation = useMutation({
    mutationKey: targetKey,
    mutationFn: ({ client, workspaceId, sessionId, computerId }: SessionComputerSession & { computerId: string }) =>
      client.setSessionComputer(workspaceId, sessionId, computerId),
    onSuccess: async (result) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, result);
      if (result.selected) markFeatureUsed("computers");
      else toast.error(result.message);
    },
    onError: (error) => {
      toast.error(selectErrorMessage(error));
      void queryClient.refetchQueries({ queryKey, exact: true, type: "active" });
    },
  });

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
  const selectedId = sessionId
    ? shown?.selectedId ?? null
    : draftChoice && computers.some((computer) => computer.id === draftChoice) ? draftChoice : THIS_COMPUTER_ID;
  const selectedName = computers.find((computer) => computer.id === selectedId)?.name
    ?? (selectedId === null || selectedId === THIS_COMPUTER_ID ? t("composer.computer_type_this_computer") : t("composer.computer_picker_other_computer"));
  const serverLockedReason = shown?.lockedReason;
  const lockedCode = lastConfirmed
    ? "unverified"
    : serverLockedReason != null
      ? shown?.lockedCode ?? null
      : busy ? "busy" : null;
  const lockedReason = lockedCode === "unverified"
    ? t("composer.computer_picker_unverified", { computer: selectedName })
    : lockedCode === "local_sandbox"
      ? t("composer.computer_picker_locked_sandbox")
      : lockedCode === "busy" ? t("composer.computer_picker_busy") : serverLockedReason ?? null;

  function select(computerId: string) {
    if (!visible || lockedReason || mutation.isPending) return;
    if (sessionId && client && workspaceId) {
      mutation.mutate({ client, workspaceId, sessionId, computerId });
    } else if (draftKey) {
      const store = usePendingComputerStore.getState();
      if (computerId === THIS_COMPUTER_ID) store.clear(draftKey);
      else store.choose(draftKey, computerId);
    }
  }

  return {
    visible,
    computers,
    selectedId,
    loading: canRead && query.isLoading,
    error: canRead && !query.data ? query.error?.message ?? null : null,
    pending: mutation.isPending,
    lockedReason,
    lockedCode,
    select,
    refresh,
  };
}

export async function applyPendingSessionComputer({
  client, workspaceId, sessionId, draftKey,
}: SessionComputerSession & { draftKey: string }): Promise<void> {
  const choice = usePendingComputerStore.getState().choices[draftKey];
  if (typeof choice !== "string" || choice === THIS_COMPUTER_ID) return;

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
