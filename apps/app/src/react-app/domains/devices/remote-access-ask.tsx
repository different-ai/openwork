/** @jsxImportSource react */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, Triangle } from "lucide-react";
import type { RemoteSessionAccessMode } from "@openwork/types/automations";
import type { RemoteSessionAccessState } from "@/app/lib/desktop";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { ComposerNoticeCard } from "../cloud/gateway-usage-panel";
import { lockedReason, sessionAccessQueryKey } from "./session-access-section";
import { t } from "@/i18n";

export type RemoteAccessAskLevel = Exclude<RemoteSessionAccessMode, "off">;
export type RemoteAccessAskOption = { mode: RemoteAccessAskLevel; label: string; description: string; locked: string | null };

const LEVELS: ReadonlyArray<Omit<RemoteAccessAskOption, "locked">> = [
  { mode: "all", get label() { return t("devices.allow_all_tasks"); }, get description() { return t("devices.start_tasks_here_and_open_continue_stop"); } },
  { mode: "created", get label() { return t("devices.allow_starting_tasks"); }, get description() { return t("devices.start_tasks_here_and_follow_continue_and"); } },
];

const SAVED: Record<RemoteSessionAccessMode, string> = {
  get all() { return t("devices.all_tasks_allowed_on_this_computer"); },
  get created() { return t("devices.starting_tasks_allowed_on_this_computer"); },
  get off() { return t("devices.this_computer_stays_off_for_other_devices"); },
};

const ASK_REFRESH_MS = 60_000;

export function remoteAccessAsk(state: RemoteSessionAccessState | undefined): { options: RemoteAccessAskOption[]; initial: RemoteAccessAskOption } | null {
  if (!state || !state.connected || !state.optIn || state.mode !== null) return null;
  const options = LEVELS.map(level => ({ ...level, locked: lockedReason(level.mode, state) }));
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
      toast.success(t("devices.change_it_in_settings_devices", { saved: SAVED[mode] }));
    } catch {
      toast.error(t("devices.couldnt_save_this_choice_try_again"));
    }
    setSaving(false);
  }

  return (
    <div role="status">
      <ComposerNoticeCard
        testId="remote-access-ask"
        icon={<Laptop />}
        title={t("devices.let_workbot_and_your_other_devices_work")}
        actions={<>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => void choose("off")}>{t("devices.keep_it_off")}</Button>
          <div className="flex items-center rounded-xl shadow-xs/5">
            <Button size="sm" className="rounded-e-none border-e-0 pe-1.5 shadow-none before:rounded-e-none" disabled={saving} data-testid="remote-access-ask-allow" onClick={() => void choose(level.mode)}>{level.label}</Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" className="rounded-s-none border-s-0 pe-2.5 ps-1 shadow-none before:rounded-s-none" disabled={saving} aria-label={t("devices.choose_what_to_allow")} />}>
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
