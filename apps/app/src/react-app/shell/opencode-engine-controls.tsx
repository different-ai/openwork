/** @jsxImportSource react */
import { useEffect, useState } from "react";
import type { EngineV2PreviewStatus } from "@/app/lib/openwork-server";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import type { PaletteItem } from "./command-palette-search";
import {
  requestEngineSwitch,
  selectedChatEngine,
  useEngineSwitchStore,
  type ChatEngine,
  type EngineSwitchClient,
} from "./engine-switch";
import { t } from "@/i18n";

export type OpencodeEngineClient = EngineSwitchClient;

export function useOpencodeEngineControls(client: OpencodeEngineClient | null | undefined, active = true) {
  const [status, setStatus] = useState<EngineV2PreviewStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useEngineSwitchStore((state) => state.switching);
  const desktop = isDesktopRuntime();
  const available = desktop && Boolean(client);
  useEffect(() => {
    if (!client || !available || (!active && !(status?.enabled && !status.running))) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const next = await client.getEngineV2PreviewStatus();
        if (disposed) return;
        setStatus(next);
        setError(null);
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : t("shell.reconnect_to_check_the_chat_engine"));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [client, available, active, status?.enabled, status?.running]);
  const blockedReason = !available ? t("shell.available_in_the_desktop_app_with_a")
    : error ? t("shell.reconnect_to_check_the_chat_engine")
    : !status ? t("shell.checking_chat_engine") : undefined;
  const disabled = Boolean(blockedReason) || busy;
  const selected: ChatEngine = status ? selectedChatEngine(status) : "v1";
  const v2Only = status?.v2Only === true;
  const v1Locked = status?.v1UnavailableReason || (v2Only ? V2_ONLY_REASON() : undefined);
  const select = (engine: ChatEngine) => {
    if (!client || disabled || engine === selected || (engine === "v1" && Boolean(v1Locked))) return;
    void requestEngineSwitch(client, engine, selected).then((next) => { if (next) setStatus(next); });
  };
  const items: PaletteItem[] = (["v1", "v2"] satisfies ChatEngine[]).map((engine) => ({
    id: `opencode.switch-${engine}`, title: t("shell.switch_to_opencode", { engine }),
    keywords: ["engine", "toggle", "enable", "opencode", engine], group: "actions",
    meta: selected === engine && status ? t("composer.plus_selected") : engine === "v2" ? t("common.preview") : undefined,
    detail: blockedReason ?? (engine === "v1" ? v1Locked : undefined),
    disabled: disabled || (Boolean(status) && selected === engine) || (engine === "v1" && Boolean(v1Locked)), action: () => select(engine),
  }));
  return { status, selected, disabled, blockedReason, busy, error, select, v2Only, v1Locked, items: desktop ? items : [] };
}

export const V2_ONLY_REASON = () => t("shell.v2_only_reason");
