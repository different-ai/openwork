/** @jsxImportSource react */
import { Cpu } from "lucide-react";

import { PublicPart } from "@openwork/ui/modules";
import { t } from "../../../../i18n";
import { Button } from "@/components/ui/button";
import { TextInput } from "../../../design-system/text-input";

export type PluginsExtensionsStore = {
  pluginScope: "project" | "global";
  setPluginScope: (value: "project" | "global") => void;
  refreshPlugins: (scope?: "project" | "global") => void | Promise<void>;
  pluginConfigPath: () => string | null;
  pluginConfig: () => { path?: string | null } | null;
  pluginList: () => Array<{
    name: string;
    source: "config" | "dir.project" | "dir.global";
    removable: boolean;
  }>;
  pluginInput: () => string;
  setPluginInput: (value: string) => void;
  pluginStatus: () => string | null;
  addPlugin: (packageName?: string) => void | Promise<void>;
  removePlugin: (packageName: string) => void | Promise<void>;
  isPluginInstalledByName: (packageName: string, aliases?: string[]) => boolean;
  activePluginGuide: () => string | null;
  setActivePluginGuide: (packageName: string | null) => void;
};

type SuggestedPlugin = {
  name: string;
  packageName: string;
  description: string;
  tags: string[];
  aliases?: string[];
  installMode?: "simple" | "guided";
  steps?: Array<{
    title: string;
    description: string;
    command?: string;
    url?: string;
    path?: string;
    note?: string;
  }>;
};

export type PluginsViewProps = {
  extensions: PluginsExtensionsStore;
  busy: boolean;
  selectedWorkspaceRoot: string;
  canEditPlugins: boolean;
  canUseGlobalScope: boolean;
  accessHint?: string | null;
  suggestedPlugins: SuggestedPlugin[];
};

export function PluginsView(props: PluginsViewProps) {
  const { extensions } = props;
  const scope = extensions.pluginScope;
  const cannotEdit = props.busy || !props.canEditPlugins;
  const packageName = extensions.pluginInput();
  const cannotAdd = cannotEdit || !packageName.trim();
  const installed = extensions.pluginList();
  const status = extensions.pluginStatus();
  return (
    <section className="space-y-6 max-w-3xl w-full">
      <div className="bg-gray-2/30 border border-gray-6/50 rounded-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <PublicPart path="library.plugins.heading" value={{ label: t("plugins.title") }}>
              {({ label }) => <div className="text-sm font-medium text-gray-12">{label}</div>}
            </PublicPart>
            <div className="text-xs text-gray-10">{t("plugins.desc")}</div>
          </div>
          <div className="flex items-center gap-2">
            <PublicPart path="library.plugins.scope.project" value={{ label: t("plugins.scope_project"), selected: scope === "project" }}>
              {({ label, selected }) => (
                <Button
                  type="button"
                  variant={selected ? "secondary" : "outline"}
                  aria-pressed={selected}
                  size="xs"
                  onClick={() => {
                    extensions.setPluginScope("project");
                    void extensions.refreshPlugins("project");
                  }}
                >
                  {label}
                </Button>
              )}
            </PublicPart>
            <PublicPart path="library.plugins.scope.global" value={{
              label: t("plugins.scope_global"), selected: scope === "global", disabled: !props.canUseGlobalScope,
            }}>
              {({ label, selected }) => (
                <Button
                  type="button"
                  variant={selected ? "secondary" : "outline"}
                  aria-pressed={selected}
                  size="xs"
                  disabled={!props.canUseGlobalScope}
                  onClick={() => {
                    if (!props.canUseGlobalScope) return;
                    extensions.setPluginScope("global");
                    void extensions.refreshPlugins("global");
                  }}
                >
                  {label}
                </Button>
              )}
            </PublicPart>
            <PublicPart path="library.plugins.refresh" value={{ label: t("common.refresh"), scope }}>
              {({ label }) => (
                <Button type="button" variant="outline" onClick={() => void extensions.refreshPlugins()}>{label}</Button>
              )}
            </PublicPart>
          </div>
        </div>

        <div className="flex flex-col gap-1 text-xs text-gray-10">
          <PublicPart path="library.plugins.config" value={{ label: t("plugins.config_label"), scope }}>
            {({ label }) => <div>{label}</div>}
          </PublicPart>
          <div className="text-gray-7 font-mono truncate">
            {extensions.pluginConfigPath() ??
              extensions.pluginConfig()?.path ??
              t("plugins.not_loaded_yet")}
          </div>
          {props.accessHint ? (
            <div className="text-gray-9">{props.accessHint}</div>
          ) : null}
        </div>

        <div className="space-y-3">
          <PublicPart path="library.plugins.suggested.heading" value={{ label: t("plugins.suggested_heading") }}>
            {({ label }) => <div className="text-xs font-medium text-gray-11 uppercase tracking-wider">{label}</div>}
          </PublicPart>
          <div className="grid gap-3">
            {props.suggestedPlugins.map((plugin) => {
              const isGuided = plugin.installMode === "guided";
              const isInstalled = extensions.isPluginInstalledByName(
                plugin.packageName,
                plugin.aliases ?? [],
              );
              const isGuideOpen =
                extensions.activePluginGuide() === plugin.packageName;
              const disabled = cannotEdit || isInstalled || (scope === "project" && !props.selectedWorkspaceRoot.trim());

              return (
                <div
                  key={plugin.packageName}
                  className="rounded-2xl border border-gray-6/60 bg-gray-1/40 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-gray-12 font-mono">
                        {plugin.name}
                      </div>
                      <div className="text-xs text-gray-10 mt-1">
                        {plugin.description}
                      </div>
                      {plugin.packageName !== plugin.name ? (
                        <div className="text-xs text-gray-7 font-mono mt-1">
                          {plugin.packageName}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {isGuided ? (
                        <PublicPart path="library.plugins.suggested.guide" value={{
                          label: isGuideOpen ? t("plugins.hide_setup") : t("plugins.setup"), expanded: isGuideOpen,
                        }}>
                          {({ label }) => (
                            <Button
                              type="button"
                              variant="outline"
                              aria-expanded={isGuideOpen}
                              onClick={() => extensions.setActivePluginGuide(isGuideOpen ? null : plugin.packageName)}
                            >
                              {label}
                            </Button>
                          )}
                        </PublicPart>
                      ) : null}
                      <PublicPart path="library.plugins.suggested.add" value={{ scope, installed: isInstalled, disabled }}>
                        <Button
                          type="button"
                          variant={isInstalled ? "outline" : "default"}
                          onClick={() => {
                            if (!disabled) void extensions.addPlugin(plugin.packageName);
                          }}
                          disabled={disabled}
                        >
                          {isInstalled ? t("plugins.added") : t("plugins.add")}
                        </Button>
                      </PublicPart>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {plugin.tags.map((tag) => (
                      <span
                        key={tag}
                        className="text-[10px] uppercase tracking-wide bg-gray-4/70 text-gray-11 px-2 py-0.5 rounded-full"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  {isGuided && isGuideOpen ? (
                    <div className="rounded-xl border border-gray-6/70 bg-gray-1/60 p-4 space-y-3">
                      {(plugin.steps ?? []).map((step, idx) => (
                        <div
                          key={`${plugin.packageName}:step:${step.title}:${step.command ?? step.url ?? step.path ?? step.description}`}
                          className="space-y-1"
                        >
                          <div className="text-xs font-medium text-gray-11">
                            {idx + 1}. {step.title}
                          </div>
                          <div className="text-xs text-gray-10">
                            {step.description}
                          </div>
                          {step.command ? (
                            <div className="text-xs font-mono text-gray-12 bg-gray-2/60 border border-gray-6/70 rounded-lg px-3 py-2">
                              {step.command}
                            </div>
                          ) : null}
                          {step.note ? (
                            <div className="text-xs text-gray-10">
                              {step.note}
                            </div>
                          ) : null}
                          {step.url ? (
                            <div className="text-xs text-gray-10">
                              Open:{" "}
                              <span className="font-mono text-gray-11">
                                {step.url}
                              </span>
                            </div>
                          ) : null}
                          {step.path ? (
                            <div className="text-xs text-gray-10">
                              Path:{" "}
                              <span className="font-mono text-gray-11">
                                {step.path}
                              </span>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {installed.length === 0 ? (
          <PublicPart path="library.plugins.empty" value={{ label: t("plugins.empty"), scope }}>
            {({ label }) => (
              <div className="rounded-xl border border-gray-6/60 bg-gray-1/40 p-4 text-sm text-gray-10">{label}</div>
            )}
          </PublicPart>
        ) : (
          <div className="grid gap-2">
            {installed.map((plugin) => (
              <div
                key={plugin.name}
                className="flex items-center justify-between rounded-xl border border-gray-6/60 bg-gray-1/40 px-4 py-2.5"
              >
                <div>
                  <PublicPart path="library.plugins.installed" value={{ Icon: Cpu, removable: plugin.removable }}>
                    {({ Icon }) => (
                      <div className="text-sm text-gray-12 font-mono flex items-center gap-2">
                        <Icon size={14} className="text-gray-10" />
                        {plugin.name}
                      </div>
                    )}
                  </PublicPart>
                  {!plugin.removable ? (
                    <div className="mt-1 text-xs text-gray-10">
                      {plugin.source === "dir.global"
                        ? "Discovered from a global plugin folder."
                        : "Discovered from the workspace plugin folder."}
                    </div>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <div className="text-[10px] uppercase tracking-wide text-gray-10">
                    {plugin.removable ? t("plugins.enabled") : t("settings.cap_read_only")}
                  </div>
                  {plugin.removable ? (
                    <PublicPart path="library.plugins.installed.remove" value={{ scope, disabled: cannotEdit }}>
                      <Button
                        type="button"
                        variant="destructive"
                        size="xs"
                        onClick={() => {
                          if (!cannotEdit) void extensions.removePlugin(plugin.name);
                        }}
                        disabled={cannotEdit}
                      >
                        {t("plugins.remove")}
                      </Button>
                    </PublicPart>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-3">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="flex-1">
              <PublicPart path="library.plugins.package" value={{ label: t("plugins.add_label"), placeholder: "opencode-wakatime", scope }}>
                {({ label, placeholder }) => (
                  <TextInput
                    label={label}
                    placeholder={placeholder}
                    value={packageName}
                    onChange={(event) => extensions.setPluginInput(event.currentTarget.value)}
                    hint={t("plugins.add_hint")}
                  />
                )}
              </PublicPart>
            </div>
            <PublicPart path="library.plugins.add" value={{ scope, disabled: cannotAdd }}>
              <Button
                type="button"
                onClick={() => {
                  if (!cannotAdd) void extensions.addPlugin();
                }}
                disabled={cannotAdd}
                className="md:mt-6"
              >
                {t("plugins.add")}
              </Button>
            </PublicPart>
          </div>
          {status ? (
            <PublicPart path="library.plugins.status" value={{ scope }}>
              <div className="text-xs text-gray-10">{status}</div>
            </PublicPart>
          ) : null}
        </div>
      </div>
    </section>
  );
}
