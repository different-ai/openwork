/** @jsxImportSource react */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, Triangle } from "lucide-react";
import type { RemoteSessionAccessMode } from "@openwork/types/automations";
import type { RemoteSessionAccessState } from "@/app/lib/desktop";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { ComposerNoticeCard } from "../cloud/gateway-usage-panel";
import { lockedReason, sessionAccessQueryKey } from "./session-access-section";

export type RemoteAccessAskLevel = Exclude<RemoteSessionAccessMode, "off">;
export type RemoteAccessAskOption = { mode: RemoteAccessAskLevel; label: string; description: string; locked: string | null };

const LEVELS: ReadonlyArray<{ mode: RemoteAccessAskLevel; labelKey: string; descriptionKey: string }> = [
  { mode: "all", labelKey: "settings.devices.ask_allow_all", descriptionKey: "settings.devices.ask_allow_all_detail" },
  { mode: "created", labelKey: "settings.devices.ask_allow_created", descriptionKey: "settings.devices.ask_allow_created_detail" },
];

const SAVED: Record<RemoteSessionAccessMode, string> = {
  all: "settings.devices.ask_saved_all",
  created: "settings.devices.ask_saved_created",
  off: "settings.devices.ask_saved_off",
};

const ASK_REFRESH_MS = 60_000;

export function remoteAccessAsk(state: RemoteSessionAccessState | undefined): { options: RemoteAccessAskOption[]; initial: RemoteAccessAskOption } | null {
  if (!state || !state.connected || !state.optIn || state.mode !== null) return null;
  const options = LEVELS.map(({ mode, labelKey, descriptionKey }) => ({
    mode, label: t(labelKey), description: t(descriptionKey), locked: lockedReason(mode, state),
  }));
  const initial = options.find(option => option.locked === null);
  return initial ? { options, initial } : null;
}

export function RemoteAccessAsk() {
  const bridge = typeof window === "undefined" ? undefined : window.__OPENWORK_ELECTRON__?.remoteSessionAccess;
  if (!bridge?.get || !bridge.set) return null;
  return <RemoteAccessAskCard read={bridge.get} write={bridge.set} />;
}

export function RemoteAccessAskCard({ read, write }: {
  read: () => Promise<RemoteSessionAccessState>;
  write: (mode: RemoteSessionAccessMode) => Promise<RemoteSessionAccessState>;
}) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: sessionAccessQueryKey,
    queryFn: () => read(),
    retry: false,
    refetchInterval: current => current.state.data?.mode ? false : ASK_REFRESH_MS,
  });
  const [picked, setPicked] = useState<RemoteAccessAskLevel | null>(null);
  const [saving, setSaving] = useState(false);
  const ask = remoteAccessAsk(query.data);
  if (!ask) return null;
  const level = ask.options.find(option => option.mode === picked && option.locked === null) ?? ask.initial;

  async function choose(mode: RemoteSessionAccessMode) {
    setSaving(true);
    try {
      client.setQueryData(sessionAccessQueryKey, await write(mode));
      toast.success(t("settings.devices.ask_save_notice", { result: t(SAVED[mode]) }));
    } catch {
      toast.error(t("settings.devices.ask_save_failed"));
    }
    setSaving(false);
  }

  return (
    <div role="status">
      <ComposerNoticeCard
        testId="remote-access-ask"
        icon={<Laptop />}
        title={t("settings.devices.ask_title")}
        actions={<>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => void choose("off")}>{t("settings.devices.ask_keep_off")}</Button>
          <div className="flex items-center rounded-xl shadow-xs/5">
            <Button size="sm" className="rounded-e-none border-e-0 pe-1.5 shadow-none before:rounded-e-none" disabled={saving} data-testid="remote-access-ask-allow" onClick={() => void choose(level.mode)}>{level.label}</Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" className="rounded-s-none border-s-0 pe-2.5 ps-1 shadow-none before:rounded-s-none" disabled={saving} aria-label={t("settings.devices.ask_choose")} />}>
                <Triangle aria-hidden="true" fill="currentColor" strokeWidth={0} className="size-1.5 rotate-180 opacity-55" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80">
                <DropdownMenuRadioGroup value={level.mode} onValueChange={next => { if (next === "all" || next === "created") setPicked(next); }}>
                  {ask.options.map(option => (
                    <DropdownMenuRadioItem key={option.mode} value={option.mode} disabled={option.locked !== null} closeOnClick className="items-start">
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span>{option.label}</span>
                        <span className="text-xs font-normal text-muted-foreground">{option.locked ?? option.description}</span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </>}
      />
    </div>
  );
}
