import {
  groupPickerComputers,
  pickerComputerDifferentiators,
  pickerComputerIdSuffix,
  pickerComputerType,
  type PickerComputerType,
} from "@openwork/computers/picker";
import type { PickerComputer, PickerComputerKind } from "@openwork/types/computer-picker";
import fuzzysort from "fuzzysort";
import { formatRelativeTime } from "@/app/utils";
import { t } from "@/i18n";

export type ComputerPickerRow = {
  id: string;
  name: string;
  kind: PickerComputerKind;
  type: PickerComputerType;
  group: "recent" | "inactive";
  description: string;
  differentiator: string | null;
  selected: boolean;
  disabled: boolean;
  reason: string | null;
  action: "devices_settings" | null;
  online: boolean;
};

const typeLabels: Record<PickerComputerType, () => string> = {
  this_computer: () => t("composer.computer_type_this_computer"),
  mac: () => t("composer.computer_type_mac"),
  windows: () => t("composer.computer_type_windows"),
  linux: () => t("composer.computer_type_linux"),
  desktop: () => t("composer.computer_type_desktop"),
  daytona: () => t("composer.computer_type_daytona"),
  freestyle: () => t("composer.computer_type_freestyle"),
  mac_sandbox: () => t("composer.computer_type_mac_sandbox"),
  workbot: () => t("composer.computer_type_workbot"),
  cloud: () => t("composer.computer_type_cloud"),
  local_sandbox: () => t("composer.computer_type_local_sandbox"),
};

function typeLabel(type: PickerComputerType, host: string | null): string {
  const label = typeLabels[type]();
  return host === null ? label : t("composer.computer_picker_on_host", { type: label, host });
}

function lastActiveLabel(timestamp: string): string {
  return t("composer.computer_picker_last_active", { time: formatRelativeTime(Date.parse(timestamp)) });
}

function unavailableHint({ kind, unavailableCode, unavailableReason }: PickerComputer, computer: string): string | null {
  switch (unavailableCode) {
    case "computer_not_allowed":
      if (kind === "cloud_sandbox") {
        return t("composer.computer_picker_hint_vm_not_allowed", { setting: t("settings.devices.run_work") });
      }
      if (kind === "desktop") {
        return t("composer.computer_picker_hint_computer_not_allowed", {
          computer, setting: t("settings.devices.sharing_toggle"),
        });
      }
      return unavailableReason;
    case "source_not_allowed":
      return t("composer.computer_picker_hint_source_not_allowed", {
        computer, setting: t("settings.devices.sharing_sources"),
      });
    case "nothing_shared":
      return t("composer.computer_picker_hint_nothing_shared", {
        computer, setting: t("settings.devices.sharing_add_folder"),
      });
    case "organization_off":
      return t("composer.computer_picker_hint_organization_off");
    case "sandbox_unavailable":
      return t("composer.computer_picker_hint_sandbox_unavailable", { computer });
    case "connecting":
      return t("composer.computer_picker_hint_connecting");
    case "offline":
      return t("composer.computer_picker_hint_offline", { computer });
    default:
      return unavailableReason;
  }
}

export function computerPickerRows({ computers, selectedId, now, lockedReason }: {
  computers: readonly PickerComputer[];
  selectedId: string | null;
  now: number;
  lockedReason?: string | null;
}): { recent: ComputerPickerRow[]; inactive: ComputerPickerRow[]; selected: ComputerPickerRow | null } {
  const groups = groupPickerComputers(computers, now);
  const differentiators = pickerComputerDifferentiators(computers);

  function toRow(computer: PickerComputer, group: ComputerPickerRow["group"]): ComputerPickerRow {
    const { id, kind, host, online, lastActiveAt, selectable, unavailableCode } = computer;
    const name = kind === "local_sandbox" ? typeLabels.local_sandbox() : computer.name;
    const type = pickerComputerType(computer);
    const selected = id === selectedId;
    const status = online
      ? t("composer.computer_picker_online")
      : kind === "cloud_sandbox" && selectable
        ? t("composer.computer_picker_starts_when_needed")
        : lastActiveAt === null
          ? t("composer.computer_picker_never_active")
          : lastActiveLabel(lastActiveAt);
    const entry = differentiators.get(id);
    const parts = entry ? [typeLabel(entry.type, entry.host)] : [];
    if (entry?.lastActiveAt != null) parts.push(lastActiveLabel(entry.lastActiveAt));
    if (entry?.idSuffix != null) parts.push(t("composer.computer_picker_id_suffix", { suffix: entry.idSuffix }));

    return {
      id,
      name,
      kind,
      type,
      group,
      description: entry
        ? status
        : kind === "local_sandbox" && host !== null
          ? `${t("composer.computer_picker_runs_on_host", { host })} · ${status}`
          : `${typeLabel(type, host)} · ${status}`,
      differentiator: entry ? parts.join(" · ") : null,
      selected,
      disabled: !selectable || (lockedReason != null && !selected),
      reason: selectable ? null : unavailableHint(computer, name),
      action: !selectable && kind === "cloud_sandbox" && unavailableCode === "computer_not_allowed"
        ? "devices_settings" : null,
      online,
    };
  }

  const built = [
    ...groups.recent.map((computer) => toRow(computer, "recent")),
    ...groups.inactive.map((computer) => toRow(computer, "inactive")),
  ];
  const lookAlikes = new Map<string, ComputerPickerRow[]>();
  for (const row of built) {
    if (row.differentiator === null) continue;
    const key = JSON.stringify([row.name.trim().toLowerCase(), row.differentiator]);
    lookAlikes.set(key, [...lookAlikes.get(key) ?? [], row]);
  }
  const rows = built.map((row) => {
    const peers = row.differentiator === null ? [] : lookAlikes.get(JSON.stringify([row.name.trim().toLowerCase(), row.differentiator])) ?? [];
    if (peers.length < 2) return row;
    const suffix = t("composer.computer_picker_id_suffix", { suffix: pickerComputerIdSuffix(row.id, peers) });
    return { ...row, differentiator: `${row.differentiator} · ${suffix}` };
  });
  const recent = rows.filter((row) => row.group === "recent");
  const inactive = rows.filter((row) => row.group === "inactive");
  const selected = recent.find((row) => row.selected) ?? inactive.find((row) => row.selected) ?? null;
  return { recent, inactive, selected };
}

export function filterComputerPickerRows(
  rows: readonly ComputerPickerRow[],
  query: string,
  limit = 4,
): ComputerPickerRow[] {
  if (!query.trim()) return rows.slice(0, limit);
  return fuzzysort.go(query, rows, { keys: ["name"], limit }).map((entry) => entry.obj);
}
