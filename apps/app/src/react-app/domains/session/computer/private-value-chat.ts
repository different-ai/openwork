import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { PrivateValueChatState } from "@openwork/types/desktop-ipc"
import { desktopBridge } from "@/app/lib/desktop"
import { isElectronRuntime } from "@/app/lib/runtime-env"
import { useComputerStore } from "./computer-store"
import { t } from "@/i18n"

export const privateValueChatKey = (sessionId: string) => sessionId ? ["private-value-chat", sessionId] : ["private-value-chat"]
const disabledChat: PrivateValueChatState = { enabled: false, keys: [], handsOff: { on: false, available: false }, receipts: [] }

export function usePrivateValueChat(sessionId: string) {
  const revision = useComputerStore((state) => (state.privateValueRevision[sessionId] ?? 0) + (state.privateValueRevision[""] ?? 0))
  return useQuery({
    queryKey: [...privateValueChatKey(sessionId), revision],
    placeholderData: (previous, query) => query?.queryKey[1] === sessionId ? previous : undefined,
    gcTime: 0,
    queryFn: () => isElectronRuntime() && window.__OPENWORK_ELECTRON__?.invokeDesktop ? desktopBridge.computerPrivateValueChat(sessionId) : disabledChat,
    staleTime: Infinity,
    retry: false,
  })
}

export function usePrivateValueAction<T>(sessionId: string, action: (input: T) => Promise<{ ok: boolean }>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: T) => {
      const result = await action(input)
      if (!result.ok) throw new Error(t("session.that_wasnt_saved_2"))
    },
    onSettled: () => client.invalidateQueries({ queryKey: privateValueChatKey(sessionId) }),
  })
}
