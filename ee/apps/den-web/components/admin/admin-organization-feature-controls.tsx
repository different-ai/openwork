"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { FEATURE_CATEGORIES, FEATURE_KEYS, FEATURES, featureDocsUrl, featuresByCategory, mapFeatures, type FeatureKey } from "@openwork/features";
import { DenButton } from "../../app/(den)/_components/ui/button";
import { DenChip } from "../../app/(den)/_components/ui/chip";
import { DenSegmented } from "../../app/(den)/_components/ui/segmented";
import { DenSelect } from "../../app/(den)/_components/ui/select";
import { DenSwitch } from "../../app/(den)/_components/ui/switch";
import { isNewFeature, monthLabel, NEW_FEATURE_DAYS } from "./admin-organization-feature-usage";
import { requestAdmin, sendAdmin } from "./admin-request";
import { HipaaModeControl } from "./hipaa-mode-control";
import { describeFeatureChange, parseFeatureChange, type AdminFeatureChange } from "./feature-change";

export type AdminFeatureState = {
  enabled: boolean;
  source: "unavailable" | "killed" | "lock" | "override" | "member" | "everyone";
  everyone: boolean;
  killed: boolean;
  override: boolean | null;
  overrideApplies: boolean;
  lastChange?: AdminFeatureChange | null;
};
export type AdminOrganizationFeatures = Record<FeatureKey, AdminFeatureState>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const ADMIN_FEATURE_SOURCES = ["unavailable", "killed", "lock", "override", "member", "everyone"] as const;

function parseAdminFeatureSource(value: unknown): AdminFeatureState["source"] {
  return ADMIN_FEATURE_SOURCES.find((source) => source === value) ?? "everyone";
}

export function parseAdminOrganizationFeatures(featureStates: unknown, capabilities: unknown): AdminOrganizationFeatures {
  const states = isRecord(featureStates) ? featureStates : {};
  const effective = isRecord(capabilities) ? capabilities : {};
  return mapFeatures((key) => {
    const state = states[key];
    if (!isRecord(state)) {
      const enabled = effective[key] === true;
      return { enabled, source: "everyone", everyone: enabled, killed: false, override: null, overrideApplies: true };
    }
    return {
      enabled: state.enabled === true,
      source: parseAdminFeatureSource(state.source),
      everyone: state.everyone === true,
      killed: state.killed === true,
      override: typeof state.override === "boolean" ? state.override : null,
      overrideApplies: state.overrideApplies === true,
      lastChange: parseFeatureChange(state.lastChange),
    };
  });
}

function formatAddedDay(added: string): string {
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${added}T00:00:00Z`));
}

function describeSource(state: AdminFeatureState): string {
  switch (state.source) {
    case "everyone": return state.everyone ? "On for everyone" : "Off for everyone";
    case "member": return "Set for this member";
    case "override": return "Set for this organization";
    case "lock": return "Set by deployment config";
    case "killed": return "Turned off everywhere";
    case "unavailable": return "Not part of this deployment";
  }
}

function isFinishedRollout(state: AdminFeatureState): boolean {
  return state.source === "everyone" && !state.overrideApplies;
}

export function visibleKeys(features: AdminOrganizationFeatures): FeatureKey[] {
  return FEATURE_KEYS.filter((key) => features[key].source !== "unavailable" && !isFinishedRollout(features[key]));
}

export type FeatureSettingsGrouping = "recent" | "category" | "author";
export type FeatureKeyGroup = { id: string; label: string; keys: FeatureKey[] };
const SETTINGS_GROUPINGS = [
  { value: "recent", label: "Newest" }, { value: "category", label: "Category" }, { value: "author", label: "Author" },
] as const satisfies readonly { value: FeatureSettingsGrouping; label: string }[];

const newestFirst = (keys: readonly FeatureKey[]) => [...keys].sort((a, b) => FEATURES[b].added.localeCompare(FEATURES[a].added));

export function groupFeatureKeys(keys: readonly FeatureKey[], grouping: FeatureSettingsGrouping, now = Date.now()): FeatureKeyGroup[] {
  if (grouping === "category") return featuresByCategory(keys).map(({ category, keys: inCategory }) => ({ id: category, label: FEATURE_CATEGORIES[category].label, keys: inCategory }));
  const groups = new Map<string, FeatureKeyGroup>();
  for (const key of newestFirst(keys)) {
    const { added, author } = FEATURES[key];
    const [id, label] = grouping === "author" ? [author, `@${author}`]
      : isNewFeature(key, now) ? ["new", `New in the last ${NEW_FEATURE_DAYS} days`] : [added.slice(0, 7), monthLabel(`${added}T00:00:00.000Z`)];
    const group = groups.get(id) ?? { id, label, keys: [] };
    group.keys.push(key);
    groups.set(id, group);
  }
  const ordered = [...groups.values()];
  return grouping === "author" ? ordered.sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: "base" })) : ordered;
}

export type FeatureAddedWindow = "any" | "7" | "30" | "90" | "older";
export type FeatureSettingsFilter = { author: string | null; added: FeatureAddedWindow };
export const NO_FEATURE_SETTINGS_FILTER: FeatureSettingsFilter = { author: null, added: "any" };
const ANY_AUTHOR = "*";
const ADDED_WINDOWS = [
  { value: "any", label: "Any time" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" }, { value: "older", label: "More than 90 days ago" },
] as const satisfies readonly { value: FeatureAddedWindow; label: string }[];
const DAY_MS = 24 * 60 * 60 * 1000;

function addedWithin(key: FeatureKey, added: FeatureAddedWindow, now: number): boolean {
  if (added === "any") return true;
  const age = now - Date.parse(`${FEATURES[key].added}T00:00:00.000Z`);
  return added === "older" ? age >= 90 * DAY_MS : age < Number(added) * DAY_MS;
}

export function filterFeatureKeys(keys: readonly FeatureKey[], filter: FeatureSettingsFilter, now = Date.now()): FeatureKey[] {
  return keys.filter((key) => (filter.author === null || FEATURES[key].author === filter.author) && addedWithin(key, filter.added, now));
}

export function featureAuthors(keys: readonly FeatureKey[]): { author: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(FEATURES[key].author, (counts.get(FEATURES[key].author) ?? 0) + 1);
  return [...counts].map(([author, count]) => ({ author, count })).sort((a, b) => a.author.localeCompare(b.author, undefined, { sensitivity: "base" }));
}

export type AdminFeatureAccessFailure = { access: "signed-out" | "forbidden"; message: string };

function parseFeatures(payload: unknown): AdminOrganizationFeatures | null {
  if (!isRecord(payload) || !isRecord(payload.featureStates)) return null;
  return parseAdminOrganizationFeatures(payload.featureStates, payload.capabilities);
}

export function AdminOrganizationFeatureControls({ organizationId, memberId, refreshKey, onAccessFailure }: {
  organizationId: string;
  memberId?: string;
  refreshKey: number;
  onAccessFailure: (failure: AdminFeatureAccessFailure) => void;
}) {
  const [policy, setPolicy] = useState<{ path: string; hipaaEligible: boolean; hipaaMode: boolean; restrictedDeployment: boolean } | null>(null);
  const [features, setFeatures] = useState<AdminOrganizationFeatures | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [grouping, setGrouping] = useState<FeatureSettingsGrouping>("recent");
  const [filter, setFilter] = useState<FeatureSettingsFilter>(NO_FEATURE_SETTINGS_FILTER);
  const available = features ? visibleKeys(features) : [];
  const shown = filterFeatureKeys(available, filter);
  const filtered = filter.author !== null || filter.added !== "any";
  const path = `/v1/admin/organizations/${encodeURIComponent(organizationId)}${memberId ? `/members/${encodeURIComponent(memberId)}` : ""}/capabilities`;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void requestAdmin(path, (payload) => {
      const parsed = parseFeatures(payload);
      if (!parsed) return null;
      const restricted = isRecord(payload) && typeof payload.hipaaMode === "boolean" && typeof payload.restrictedDeployment === "boolean"
        ? { path, hipaaEligible: payload.hipaaEligible === true, hipaaMode: payload.hipaaMode, restrictedDeployment: payload.restrictedDeployment } : null;
      return { parsed, restricted };
    }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.access === "ready") {
        setFeatures(result.data.parsed);
        setPolicy(result.data.restricted);
      }
      else if (result.access === "signed-out" || result.access === "forbidden") onAccessFailure({ access: result.access, message: result.message });
      else setLoadError(result.message);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Could not load features.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, refreshKey, attempt, onAccessFailure]);

  async function save(key: FeatureKey, value: boolean | null) {
    if (!features || loading || savingRef.current) return;
    const previous = features;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setFeatures({ ...previous, [key]: { ...previous[key], enabled: value ?? previous[key].everyone, override: value, source: value === null ? "everyone" : memberId ? "member" : "override" } });
    try {
      const result = await sendAdmin(path, "PUT", { capabilities: { [key]: value } });
      if (!result.ok) {
        if (result.status === 401 || result.status === 403) {
          onAccessFailure({ access: result.status === 401 ? "signed-out" : "forbidden", message: result.message });
          return;
        }
        throw new Error(result.message);
      }
      const next = parseFeatures(result.payload);
      if (!next) throw new Error("The server returned incomplete feature data. Refresh to verify the saved setting.");
      setFeatures(next);
    } catch (error: unknown) {
      setFeatures(previous);
      setSaveError(error instanceof Error ? error.message : "Could not save this feature.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <section className="min-w-0 py-5" aria-label={memberId ? "Member features" : "Organization features"} aria-busy={loading || saving} data-testid="admin-organization-features">
      {!memberId && !loading && !loadError && policy?.path === path && <HipaaModeControl key={organizationId} organizationId={organizationId} policy={policy} reload={() => setAttempt((n) => n + 1)} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-gray-900">Features</h2>
        <Link href="/admin/features" prefetch={false} className="text-xs font-medium text-slate-500 underline-offset-2 hover:underline">Feature rollouts</Link>
      </div>
      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-xs text-gray-600">
        <span>Group by</span>
        <DenSegmented aria-label="Group feature settings by" options={SETTINGS_GROUPINGS} value={grouping} onChange={setGrouping} className="max-w-full flex-wrap"
          optionTestId={(value) => `admin-feature-settings-group-${value}`} />
      </div>
      {features ? <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 text-xs text-gray-600" data-testid="admin-feature-settings-filters">
        <div className="w-44 max-w-full">
          <DenSelect aria-label="Filter features by author" size="sm" menuWidth="trigger" value={filter.author ?? ANY_AUTHOR} data-testid="admin-feature-settings-filter-author"
            onChange={(event) => setFilter((current) => ({ ...current, author: event.target.value === ANY_AUTHOR ? null : event.target.value }))}>
            <option value={ANY_AUTHOR}>Author: anyone</option>
            {featureAuthors(available).map(({ author, count }) => <option key={author} value={author}>{`@${author} · ${count}`}</option>)}
          </DenSelect>
        </div>
        <div className="w-52 max-w-full">
          <DenSelect aria-label="Filter features by date added" size="sm" menuWidth="trigger" value={filter.added} data-testid="admin-feature-settings-filter-added"
            onChange={(event) => setFilter((current) => ({ ...current, added: ADDED_WINDOWS.find((option) => option.value === event.target.value)?.value ?? "any" }))}>
            {ADDED_WINDOWS.map((option) => <option key={option.value} value={option.value}>{option.value === "any" ? "Added: any time" : `Added: ${option.label.toLowerCase()}`}</option>)}
          </DenSelect>
        </div>
        {filtered ? <>
          <span data-testid="admin-feature-settings-filter-count">{shown.length} of {available.length} features</span>
          <DenButton variant="ghost" size="inline" type="button" data-testid="admin-feature-settings-filter-clear" onClick={() => setFilter(NO_FEATURE_SETTINGS_FILTER)}>Clear filters</DenButton>
        </> : null}
      </div> : null}
      {loadError ? <div className="mt-3 text-sm text-red-700" role="alert">
        <p>{loadError}</p>
        <DenButton variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Retry features</DenButton>
      </div> : null}
      {loading && !features ? <div className="mt-3 grid gap-2" role="status" aria-label="Loading organization features" data-testid="admin-features-loading">
        {[0, 1, 2].map((row) => <div key={row} className="h-16 rounded-lg bg-gray-100" aria-hidden="true" />)}
      </div> : null}
      {saveError ? <p data-testid="admin-capability-error" role="alert" className="mt-3 text-sm text-red-700">Could not confirm the save. Showing the previous setting. {saveError}</p> : null}
      {features && filtered && shown.length === 0 ? <p className="mt-4 text-sm text-gray-500" data-testid="admin-feature-settings-filter-empty">No features match these filters.</p> : null}
      {features ? groupFeatureKeys(shown, grouping).map(({ id: groupId, label, keys }) => {
        const sectionId = grouping === "category" ? `admin-feature-group-${groupId}` : `admin-feature-group-${grouping}-${groupId}`;
        return <section key={sectionId} className="mt-4 min-w-0" aria-labelledby={sectionId} data-testid={sectionId}>
        <h3 id={sectionId} className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}{grouping === "category" ? null : ` · ${keys.length}`}</h3>
        <ul className="mt-1 min-w-0 divide-y divide-slate-200">
        {keys.map((key) => {
          const state = features[key];
          const definition = FEATURES[key];
          return (
            <li key={key} data-testid={`admin-feature-row-${key}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4">
              <label className="flex min-w-0 items-start gap-3">
                <span className="shrink-0 pt-0.5"><DenSwitch testId={`admin-capability-${key}`} aria-label={definition.label} checked={state.enabled} size="sm"
                  aria-describedby={`admin-feature-source-${key}`} disabled={!state.overrideApplies || loading || saving} onChange={(enabled) => void save(key, enabled)} /></span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-700">{definition.label}{isNewFeature(key) ? <DenChip tone="info" data-testid={`admin-capability-new-${key}`}>New</DenChip> : null}</span>
                  <span id={`admin-feature-source-${key}`} className="mt-1 block text-xs text-slate-500" data-testid={`admin-capability-source-${key}`}>{memberId && state.source === "everyone" ? `Organization setting: ${state.enabled ? "on" : "off"}` : describeSource(state)}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-500">{definition.description}</span>
                  {state.lastChange ? <span className="mt-1 block text-xs text-slate-500" data-testid={`admin-capability-last-change-${key}`}>Last change: {describeFeatureChange(state.lastChange, { showScope: true })}</span> : null}
                  <span className="mt-1 block text-xs text-slate-500">
                    Added {formatAddedDay(definition.added)} · Author @{definition.author}
                    {featureDocsUrl(key) ? <> · <a href={featureDocsUrl(key) ?? undefined} target="_blank" rel="noreferrer" className="font-medium text-slate-700 underline-offset-2 hover:underline">Internal docs</a></> : null}
                  </span>
                </span>
              </label>
              {state.override !== null && state.overrideApplies ? <DenButton variant="ghost" size="inline" type="button"
                data-testid={`admin-capability-reset-${key}`} disabled={loading || saving} onClick={() => void save(key, null)}
                className="max-w-full justify-self-start whitespace-normal text-left sm:self-start">
                {memberId ? "Use organization setting" : "Use everyone’s setting"}
              </DenButton> : null}
            </li>
          );
        })}
        </ul>
      </section>;
      }) : null}
    </section>
  );
}
