/** @jsxImportSource react */
import { useState } from "react";
import {
  ChartNoAxesColumnIncreasing,
  Check,
  FolderPlus,
  Loader2,
  XCircle,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import type { WorkspacePreset } from "../../../app/types";
import { t } from "../../../i18n";
import type { CreateWorkspaceOptions } from "./types";
import {
  errorBannerClass,
  modalBodyClass,
  pillGhostClass,
  pillSecondaryClass,
  sectionBodyClass,
  sectionTitleClass,
  softCardClass,
  surfaceCardClass,
  tagClass,
  warningBannerClass,
} from "./modal-styles";

export type CreateWorkspaceProgressStep = {
  key: string;
  label: string;
  status: "pending" | "active" | "done" | "error";
  detail?: string | null;
};

export type CreateWorkspaceProgressSnapshot = {
  runId: string;
  startedAt: number;
  stage: string;
  error: string | null;
  steps: CreateWorkspaceProgressStep[];
  logs: string[];
};

export type CreateWorkspaceLocalPanelProps = {
  selectedFolder: string | null;
  hasSelectedFolder: boolean;
  pickingFolder: boolean;
  onPickFolder: () => void;
  projectLabel: string;
  onProjectLabelInput: (value: string) => void;
  showProjectLabel: boolean;
  submitting: boolean;
  localError: string | null;
  onClose: () => void;
  onSubmit: () => void;
  confirmLabel?: string;
  workerLabel?: string;
  onConfirmWorker?: (preset: WorkspacePreset, folder: string | null, options?: CreateWorkspaceOptions) => void;
  preset: WorkspacePreset;
  workerSubmitting: boolean;
  workerDisabled: boolean;
  workerDisabledReason: string | null;
  workerCtaLabel?: string;
  workerCtaDescription?: string;
  onWorkerCta?: () => void;
  workerRetryLabel?: string;
  onWorkerRetry?: () => void;
  workerDebugLines: string[];
  progress: CreateWorkspaceProgressSnapshot | null;
  elapsedSeconds: number;
  showProgressDetails: boolean;
  onToggleProgressDetails: () => void;
};

function stepIcon(status: CreateWorkspaceProgressStep["status"]) {
  if (status === "done")
    return <XCircle size={16} className="text-emerald-10" />;
  if (status === "active")
    return <Loader2 size={16} className="animate-spin text-dls-accent" />;
  if (status === "error") return <XCircle size={16} className="text-red-10" />;
  return <div className="size-4 rounded-full border-2 border-dls-border" />;
}

function toKeyedLines(lines: string[]) {
  let offset = 0;
  return lines.map((line) => {
    const key = `${offset}:${line}`;
    offset += line.length + 1;
    return { key, line };
  });
}

function stepTextClass(status: CreateWorkspaceProgressStep["status"]) {
  if (status === "done") return "text-dls-text font-medium";
  if (status === "active") return "text-dls-text font-semibold";
  if (status === "error") return "text-red-11 font-medium";
  return "text-dls-secondary";
}

function ProjectAnalyticsFields(props: Pick<CreateWorkspaceLocalPanelProps, "projectLabel" | "onProjectLabelInput" | "submitting">) {
  const [defaultSections] = useState(() => props.projectLabel.trim() ? ["analytics"] : []);
  return (
    <Accordion
      multiple
      defaultValue={defaultSections}
      className="mt-4 overflow-hidden rounded-[20px] border-dls-border bg-dls-hover/60 shadow-none before:hidden"
    >
      <AccordionItem value="analytics" className="border-b-0">
        <PublicPart path="projects.workspace.create.analytics" value={{ title: "Want more analytics?", Icon: ChartNoAxesColumnIncreasing }}>
          {({ title, Icon }) => (
            <AccordionTrigger className="items-center px-4 py-4 hover:no-underline focus-visible:ring-2 focus-visible:ring-[rgba(var(--dls-accent-rgb),0.18)]">
              <span className="flex min-w-0 flex-1 items-start gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-surface text-dls-text">
                  <Icon size={17} className="shrink-0 text-current" />
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold text-dls-text">
                    {title}
                  </span>
                  <span className="mt-1 block text-[12px] leading-5 text-dls-secondary">
                    Add a project name to group this workspace's sessions in Analytics.
                  </span>
                </span>
              </span>
            </AccordionTrigger>
          )}
        </PublicPart>
        <AccordionContent className="space-y-3 px-4 pb-4">
          <PublicPart path="projects.workspace.create.analytics.name" value={{
            label: "Project name", placeholder: "Billing API", disabled: props.submitting,
          }}>
            {({ label, placeholder, disabled }) => (
              <div>
                <label className="text-[13px] font-medium text-dls-text">
                  {label} <span className="text-dls-secondary">(optional)</span>
                </label>
                <input
                  type="text"
                  value={props.projectLabel}
                  onChange={(event) => props.onProjectLabelInput(event.currentTarget.value)}
                  placeholder={placeholder}
                  disabled={disabled}
                  className="mt-2 w-full rounded-[20px] border border-dls-border bg-dls-surface px-4 py-3 text-[14px] text-dls-text outline-none placeholder:text-dls-secondary transition-colors focus:border-dls-accent disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>
            )}
          </PublicPart>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

export function CreateWorkspaceLocalPanel(
  props: CreateWorkspaceLocalPanelProps,
) {
  const progress = props.progress;

  return (
    <>
      <div
        className={`${modalBodyClass} transition-opacity duration-300 ${props.submitting ? "pointer-events-none opacity-40" : "opacity-100"}`}
      >
        <div className="space-y-4">
          <div className={surfaceCardClass}>
            <div className={sectionTitleClass}>
              {t("welcome.folder_title")}
            </div>
            <div className={`${sectionBodyClass} mt-2`}>
              {t("welcome.folder_explanation")}
            </div>
            <ul className="mt-3 space-y-1.5 pl-1">
              <li className="flex items-start gap-2 text-[13px] text-dls-secondary">
                <Check size={14} className="mt-0.5 shrink-0 text-emerald-10" />
                {t("welcome.folder_read")}
              </li>
              <li className="flex items-start gap-2 text-[13px] text-dls-secondary">
                <Check size={14} className="mt-0.5 shrink-0 text-emerald-10" />
                {t("welcome.folder_write")}
              </li>
              <li className="flex items-start gap-2 text-[13px] text-dls-secondary">
                <Check size={14} className="mt-0.5 shrink-0 text-emerald-10" />
                {t("welcome.folder_anything")}
              </li>
            </ul>
            <div className="mt-2 text-[12px] text-dls-secondary italic">
              {t("welcome.folder_drop_hint")}
            </div>

            <div className="mt-4 rounded-[20px] border border-dls-border bg-dls-hover px-4 py-3">
              {props.hasSelectedFolder ? (
                <span className="block truncate font-mono text-[12px] text-dls-text">
                  {props.selectedFolder}
                </span>
              ) : (
                <span className="text-[14px] text-dls-secondary">
                  No folder selected yet.
                </span>
              )}
            </div>

            {props.showProjectLabel ? (
              <ProjectAnalyticsFields
                projectLabel={props.projectLabel}
                onProjectLabelInput={props.onProjectLabelInput}
                submitting={props.submitting}
              />
            ) : null}
            <div className="mt-4">
              <PublicPart path="projects.workspace.create.selectFolder" value={{
                label: props.hasSelectedFolder ? t("dashboard.change") : "Select folder",
                Icon: FolderPlus, selected: props.hasSelectedFolder, disabled: props.pickingFolder || props.submitting,
              }}>
                {({ label, Icon, disabled }) => (
                  <button
                    type="button"
                    onClick={props.onPickFolder}
                    disabled={disabled}
                    className={pillSecondaryClass}
                  >
                    {props.pickingFolder ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Icon size={14} />
                    )}
                    {label}
                  </button>
                )}
              </PublicPart>
            </div>
          </div>

        </div>
      </div>

      <DialogFooter className="flex-col gap-3">
        {props.submitting && progress ? (
          <PublicPart path="projects.workspace.create.progress" value={{ failed: Boolean(progress.error), expanded: props.showProgressDetails }}>
            <div className={softCardClass}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[12px] font-semibold text-dls-text">
                    {progress.error ? (
                      <XCircle size={14} className="text-red-11" />
                    ) : (
                      <Loader2 size={14} className="animate-spin text-dls-accent" />
                    )}
                    Sandbox setup
                  </div>
                  <div className="mt-1 truncate text-[14px] leading-snug text-dls-text">
                    {progress.stage}
                  </div>
                  <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-dls-secondary">
                    {props.elapsedSeconds}s
                  </div>
                </div>
                <PublicPart path="projects.workspace.create.progress.logs" value={{
                  label: props.showProgressDetails ? "Hide logs" : "Show logs", expanded: props.showProgressDetails,
                }}>
                  {({ label }) => (
                    <button
                      type="button"
                      className={pillGhostClass}
                      onClick={props.onToggleProgressDetails}
                    >
                      {label}
                    </button>
                  )}
                </PublicPart>
              </div>

              {progress.error ? (
                <div className={`mt-3 ${errorBannerClass}`}>{progress.error}</div>
              ) : null}

              <div className="mt-4 grid gap-2.5">
                {progress.steps.map((step) => (
                  <div key={step.key} className="flex items-center gap-3">
                    <div className="flex size-5 shrink-0 items-center justify-center">
                      {stepIcon(step.status)}
                    </div>
                    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                      <div
                        className={`text-[12px] ${stepTextClass(step.status)} transition-colors duration-200`.trim()}
                      >
                        {step.label}
                      </div>
                      {step.detail?.trim() ? (
                        <div
                          className={`${tagClass} max-w-[120px] truncate font-mono`}
                        >
                          {step.detail}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>

              {props.showProgressDetails && progress.logs.length > 0 ? (
                <div className={`mt-3 ${softCardClass}`}>
                  <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-dls-secondary">
                    Live logs
                  </div>
                  <div className="max-h-[120px] space-y-0.5 overflow-y-auto">
                    {toKeyedLines(progress.logs.slice(-10)).map(({ key, line }) => (
                      <div
                        key={`${progress.runId}-log-${key}`}
                        className="break-all font-mono text-[10px] leading-tight text-dls-text"
                      >
                        {line}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </PublicPart>
        ) : null}

        {props.onConfirmWorker &&
        props.workerDisabled &&
        props.workerDisabledReason ? (
          <div className={warningBannerClass}>
            <div className="font-semibold text-amber-12">
              {t("dashboard.sandbox_get_ready_title")}
            </div>
            <div className="mt-1 leading-relaxed">
              {props.workerDisabledReason || props.workerCtaDescription}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {props.onWorkerCta && props.workerCtaLabel?.trim() ? (
                <PublicPart path="projects.workspace.create.worker.setup" value={{ disabled: props.submitting }}>
                  <button
                    type="button"
                    className={pillSecondaryClass}
                    onClick={props.onWorkerCta}
                    disabled={props.submitting}
                  >
                    {props.workerCtaLabel}
                  </button>
                </PublicPart>
              ) : null}
              {props.onWorkerRetry && props.workerRetryLabel?.trim() ? (
                <PublicPart path="projects.workspace.create.worker.retry" value={{ disabled: props.submitting }}>
                  <button
                    type="button"
                    className={pillGhostClass}
                    onClick={props.onWorkerRetry}
                    disabled={props.submitting}
                  >
                    {props.workerRetryLabel}
                  </button>
                </PublicPart>
              ) : null}
            </div>
            {props.workerDebugLines.length > 0 ? (
              <PublicPart path="projects.workspace.create.worker.debug" value={{}}>
                <details
                  className={`mt-3 ${softCardClass} text-[11px] text-dls-text`}
                >
                  <summary className="cursor-pointer text-[12px] font-semibold text-dls-text">
                    Docker debug details
                  </summary>
                  <div className="mt-2 space-y-1 break-words font-mono">
                    {toKeyedLines(props.workerDebugLines).map(({ key, line }) => (
                      <div key={`docker-line-${key}`}>{line}</div>
                    ))}
                  </div>
                </details>
              </PublicPart>
            ) : null}
          </div>
        ) : null}

        {props.localError ? (
          <PublicPart path="projects.workspace.create.error" value={{}}>
            <div className="mb-3 whitespace-pre-line rounded-[20px] border border-red-7/20 bg-red-1/40 px-4 py-3 text-[13px] text-red-11">
              {props.localError}
            </div>
          </PublicPart>
        ) : null}

        <div className="flex justify-end gap-3">
          <PublicPart path="projects.workspace.create.cancel" value={{ label: t("common.cancel"), disabled: props.submitting }}>
            {({ label }) => (
              <DialogClose
                disabled={props.submitting}
                render={<Button variant="outline" disabled={props.submitting} />}
              >
                {label}
              </DialogClose>
            )}
          </PublicPart>
          {props.onConfirmWorker ? (
            <PublicPart path="projects.workspace.create.worker.confirm" value={{
              label: props.workerLabel ?? t("dashboard.create_sandbox_confirm"),
              disabled: !props.selectedFolder || props.submitting || props.workerSubmitting || props.workerDisabled,
              busy: props.workerSubmitting,
            }}>
              {({ label, disabled }) => (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    props.onConfirmWorker?.(props.preset, props.selectedFolder, {
                      projectLabel: props.projectLabel.trim() || null,
                    })
                  }
                  disabled={disabled}
                  title={
                    !props.selectedFolder
                      ? t("dashboard.choose_folder_continue")
                      : props.workerDisabledReason || undefined
                  }
                >
                  {props.workerSubmitting ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 size={16} className="animate-spin" />
                      {t("dashboard.sandbox_checking_docker")}
                    </span>
                  ) : label}
                </Button>
              )}
            </PublicPart>
          ) : null}
          <PublicPart path="projects.workspace.create.confirm" value={{
            label: props.confirmLabel ?? t("dashboard.create_workspace_confirm"),
            disabled: !props.selectedFolder || props.submitting,
            busy: props.submitting,
          }}>
            {({ label, disabled }) => (
              <Button
                type="button"
                onClick={() => void props.onSubmit()}
                disabled={disabled}
                title={
                  !props.selectedFolder
                    ? t("dashboard.choose_folder_continue")
                    : undefined
                }
              >
                {props.submitting ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 size={16} className="animate-spin" />
                    Creating…
                  </span>
                ) : label}
              </Button>
            )}
          </PublicPart>
        </div>
      </DialogFooter>
    </>
  );
}
