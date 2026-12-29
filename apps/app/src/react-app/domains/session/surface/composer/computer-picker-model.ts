import {
  groupPickerComputers,
  pickerComputerDifferentiators,
  pickerComputerIdSuffix,
  pickerComputerType,
  type PickerComputerType,
} from "@openwork/computers/picker";
import { pickerComputerSchema, type PickerComputer, type PickerComputerKind, type PickerUnavailableCode } from "@openwork/types/computer-picker";
import fuzzysort from "fuzzysort";
import { formatRelativeTime } from "@/app/utils";
import { t } from "@/i18n";

const nativeNameSuffix = " · Native shell";

export function isNativePickerComputer(computer: { id: string; native?: boolean }): boolean {
  return computer.native === true || computer.id.startsWith("native:");
}

function nativeComputerName(name: string): string {
  if (name === "Native shell") return t("composer.computer_picker_other_computer");
  return name.endsWith(nativeNameSuffix) ? name.slice(0, -nativeNameSuffix.length) : name;
}

export type ComputerPickerRow = {
  id: string;
  name: string;
  native?: boolean;
  requiresReselection?: boolean;
  kind: PickerComputerKind;
  type: PickerComputerType;
  group: "recent" | "inactive";
  section: "available" | "inactive" | "setup" | "hidden";
  code: PickerUnavailableCode | null;
  description: string;
  differentiator: string | null;
  differentiatorKey: string | null;
  meta: string;
  selected: boolean;
  disabled: boolean;
  status: string | null;
  reason: string | null;
  action: "allow_access" | "devices_settings" | null;
  online: boolean;
};

type ComputerPickerSections = {
  available: ComputerPickerRow[];
  inactive: ComputerPickerRow[];
  setup: ComputerPickerRow[];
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

function isUnsupported(code: PickerComputer["unavailableCode"]): boolean {
  return code === "unsupported" || code === "not_available_yet" || code === "owner_app_only" || code === "not_owner";
}

function unavailableStatus({ kind, unavailableCode }: PickerComputer): string {
  if (isUnsupported(unavailableCode)) return t("composer.computer_picker_status_unsupported");
  switch (unavailableCode) {
    case "computer_not_allowed":
    case "source_not_allowed":
      if (unavailableCode === "source_not_allowed" || kind === "cloud_sandbox") {
        return t("composer.computer_picker_status_not_allowed");
      }
      if (kind === "desktop") return t("composer.computer_picker_status_sharing_off");
      break;
    case "nothing_shared":
      return t("composer.computer_picker_status_no_folder");
    case "organization_off":
      return t("composer.computer_picker_status_admin_off");
    case "sandbox_unavailable":
      return t("composer.computer_picker_status_no_sandbox");
    case "connecting":
      return t("composer.computer_picker_status_connecting");
    case "offline":
      return t("composer.computer_picker_status_offline");
  }
  return t("composer.computer_picker_status_unavailable");
}

function unavailableHint({ kind, unavailableCode, unavailableReason, canAllowAccess }: PickerComputer, computer: string): string | null {
  if (canAllowAccess) return t("composer.computer_picker_hint_vm_allow");
  if (isUnsupported(unavailableCode)) return t("composer.computer_picker_hint_unsupported", { computer });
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

function idSuffixLabel(suffix: string): string {
  return t("composer.computer_picker_id_suffix", { suffix });
}

export function computerPickerRows({ computers, selectedId, now, lockedReason, lockedCode, includeUndated }: {
  computers: readonly PickerComputer[];
  includeUndated?: boolean;
  selectedId: string | null;
  now: number;
  lockedReason?: string | null;
  lockedCode?: "local_sandbox" | "local_sandbox_required" | "busy" | "unverified" | null;
}): { recent: ComputerPickerRow[]; inactive: ComputerPickerRow[]; selected: ComputerPickerRow | null; sections: ComputerPickerSections } {
  const groups = groupPickerComputers(computers, now);
  const differentiators = pickerComputerDifferentiators(computers);
  const lockBlocksPicking = lockedReason != null && lockedCode !== "local_sandbox";

  function toRow(computer: PickerComputer, group: ComputerPickerRow["group"]): ComputerPickerRow {
    const { id, kind, host, online, lastActiveAt, unavailableCode, canAllowAccess } = computer;
    const native = isNativePickerComputer(computer);
    const selectable = computer.selectable && (!native || online);
    const name = native ? nativeComputerName(computer.name)
      : kind === "local_sandbox" ? typeLabels.local_sandbox() : computer.name;
    const type = pickerComputerType(computer);
    const selected = id === selectedId;
    const requiresReselection = selected && native && selectable && computer.requiresReselection === true;
    const activityLabel = online
      ? t("composer.computer_picker_online")
      : kind === "cloud_sandbox" && selectable
        ? t("composer.computer_picker_starts_when_needed")
        : lastActiveAt === null
          ? t("composer.computer_picker_never_active")
          : lastActiveLabel(lastActiveAt);
    const entry = differentiators.get(id);
    const parts = entry ? [typeLabel(entry.type, entry.host)] : [];
    if (entry?.lastActiveAt != null) parts.push(lastActiveLabel(entry.lastActiveAt));
    if (entry?.idSuffix != null) parts.push(idSuffixLabel(entry.idSuffix));
    const differentiator = entry ? parts.join(" · ") : null;
    const unavailable = native && !online && computer.selectable ? { ...computer, unavailableCode: "offline" as const } : computer;
    const code = selectable ? null : pickerComputerSchema.shape.unavailableCode.parse(unavailable.unavailableCode) ?? null;
    const section = selected || native
      ? "available"
      : isUnsupported(code)
        ? "hidden"
        : (group === "recent" || (includeUndated && !lastActiveAt)) && (selectable || code === "offline")
          ? "available"
          : selectable ? "inactive" : "setup";
    const action = selectable || native
      ? null
      : canAllowAccess ? "allow_access"
        : kind === "cloud_sandbox" && unavailableCode === "computer_not_allowed" ? "devices_settings" : null;

    return {
      id,
      name,
      kind,
      ...(native ? { native } : {}),
      ...(requiresReselection ? { requiresReselection } : {}),
      type,
      group,
      section,
      code,
      description: entry
        ? activityLabel
        : kind === "local_sandbox" && host !== null
          ? `${t("composer.computer_picker_runs_on_host", { host })} · ${activityLabel}`
          : `${typeLabel(type, host)} · ${activityLabel}`,
      differentiator,
      differentiatorKey: parts.at(-1) ?? null,
      meta: differentiator ?? (kind === "this_computer"
        ? typeLabels.this_computer()
        : kind === "local_sandbox" ? t("composer.computer_picker_meta_local_sandbox") : activityLabel),
      selected,
      disabled: !selectable || (!selected && (lockBlocksPicking || (native && lockedReason != null))),
      status: !selectable ? unavailableStatus(unavailable)
        : requiresReselection ? t("composer.computer_picker_native_reselect") : null,
      reason: native
        ? lockedCode === "local_sandbox" ? t("composer.computer_picker_native_sandbox_on")
          : requiresReselection ? t("composer.computer_picker_native_reselect_hint")
            : selectable ? null : unavailable.unavailableReason ?? t("composer.computer_picker_native_unavailable", { computer: name })
        : selectable ? null : unavailableHint(unavailable, name),
      action,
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
    const suffix = idSuffixLabel(pickerComputerIdSuffix(row.id, peers));
    const differentiator = `${row.differentiator} · ${suffix}`;
    return { ...row, differentiator, differentiatorKey: suffix, meta: differentiator };
  });
  const recent = rows.filter((row) => row.group === "recent");
  const inactive = rows.filter((row) => row.group === "inactive");
  const selected = recent.find((row) => row.selected) ?? inactive.find((row) => row.selected) ?? null;
  const sections: ComputerPickerSections = { available: [], inactive: [], setup: [] };
  for (const row of rows) {
    if (row.section !== "hidden") sections[row.section].push(row);
    if (!row.native && !row.selected && row.section === "available" && row.code === "offline") sections.setup.push(row);
  }
  return { recent, inactive, selected, sections };
}

export function filterComputerPickerRows(
  rows: readonly ComputerPickerRow[],
  query: string,
  limit = 4,
): ComputerPickerRow[] {
  if (!query.trim()) return rows.slice(0, limit);
  return fuzzysort.go(query, rows, { keys: ["name"], limit }).map((entry) => entry.obj);
}
