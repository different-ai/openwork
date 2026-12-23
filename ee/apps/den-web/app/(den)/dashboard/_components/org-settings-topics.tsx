"use client";

import { dashboardLocation, openDashboardUrl } from "../../_lib/dashboard-host";
import { useSyncExternalStore } from "react";
import { markFeatureUsed } from "../../_lib/feature-usage";
import { DenSelect } from "../../_components/ui/select";
import { UnderlineTabs, type TabItem } from "../../_components/ui/tabs";

const topics = [
  { value: "organization", label: "Organization" },
  { value: "models", label: "Models" },
  { value: "automations", label: "Automations" },
  { value: "computers", label: "Computers" },
  { value: "advanced", label: "Advanced" },
] as const;

type Topic = typeof topics[number]["value"];
const aliases: Record<string, Topic> = { identity: "organization", domains: "organization", desktop: "computers", sandboxes: "computers", "web-origins": "advanced", owner: "advanced" };

function observeHash(notify: () => void) {
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
  };
}

export function settingsTopics(hash: string, showModels: boolean, showAdvanced: boolean) {
  const tabs = topics.filter(({ value }) => (value !== "models" || showModels) && (value !== "advanced" || showAdvanced));
  const target = hash.replace(/^#/, "");
  const active = tabs.find(({ value }) => value === (aliases[target] ?? target))?.value ?? "organization";
  return { tabs, active };
}

export function useSettingsTopics(showModels: boolean, showAdvanced: boolean) {
  const hash = useSyncExternalStore(observeHash, () => dashboardLocation().hash, () => "");
  return settingsTopics(hash, showModels, showAdvanced);
}

export function OrgSettingsTopics({ tabs, active }: { tabs: readonly TabItem<Topic>[]; active: Topic }) {
  function choose(next: string) {
    if (next === active || !tabs.some(tab => tab.value === next)) return;
    markFeatureUsed("onboardingImprovement");
    openDashboardUrl(dashboardLocation().pathname + dashboardLocation().search + "#" + next);
  }
  return (
    <div className="mb-6" data-testid="org-settings-topics">
      <UnderlineTabs className="hidden sm:block" tabs={tabs} activeTab={active} onChange={choose} />
      <div className="sm:hidden">
        <DenSelect aria-label="Settings section" className="w-full" value={active} menuWidth="trigger" onChange={(event) => choose(event.target.value)}>
          {tabs.map(tab => <option key={tab.value} value={tab.value}>{tab.label}</option>)}
        </DenSelect>
      </div>
    </div>
  );
}
