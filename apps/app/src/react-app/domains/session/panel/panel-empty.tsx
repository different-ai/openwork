/** @jsxImportSource react */
import * as React from "react";
import { ArrowLeft, ArrowRight, FileCode, FileImage, FileSpreadsheet, FileText, Globe, Puzzle } from "lucide-react";
import { PublicPart, type Glyph } from "@openwork/ui/modules";

import { Button } from "@/components/ui/button";
import { buildFileActions } from "@/components/ui/file-actions/build-file-actions";
import { FileActionMenu } from "@/components/ui/file-actions/file-action-menu";
import { fileActionOverflow, useFileActionTrigger } from "@/components/ui/file-actions/file-action-trigger";
import { useFileActionEditorState } from "@/components/ui/file-actions/use-file-action-editor-state";
import type { OpenTargetFileActionController } from "@/lib/target-provider";
import { cn, formatFileSize } from "@/lib/utils";
import { formatRelativeTime } from "@/app/utils";
import type { OpenTarget, OpenTargetPreview } from "../artifacts/open-target";

import type { EmptyPanelView } from "./files-rail";

export type PanelEmptyActions = {
  onOpenBrowser?: () => void;
  onOpenFiles: () => void;
  onOpenExtensions?: () => void;
};

export function handlePanelEscape(key: string, onClose: () => void) {
  if (key !== "Escape") return false;
  onClose();
  return true;
}

type PanelDestination = {
  id: "browser" | "files" | "extensions";
  label: string;
  description: string;
  icon: React.ReactElement<unknown, Glyph>;
  activate: () => void;
};

export function getPanelDestinations(actions: PanelEmptyActions): PanelDestination[] {
  const destinations: PanelDestination[] = [];

  if (actions.onOpenBrowser) {
    destinations.push({
      id: "browser",
      label: "Browser",
      description: "Open a new page in the built-in browser.",
      icon: <Globe aria-hidden="true" />,
      activate: actions.onOpenBrowser,
    });
  }

  destinations.push({
    id: "files",
    label: "Files & artifacts",
    description: "View files and artifacts created in this session.",
    icon: <FileText aria-hidden="true" />,
    activate: actions.onOpenFiles,
  });

  if (actions.onOpenExtensions) {
    destinations.push({
      id: "extensions",
      label: "Library",
      description: "Browse the skills and connections available to your agent.",
      icon: <Puzzle aria-hidden="true" />,
      activate: actions.onOpenExtensions,
    });
  }

  return destinations;
}

function Destination({ item, condensed }: { item: PanelDestination; condensed: boolean }) {
  const value = { label: condensed && item.id === "files" ? "Files" : item.label, Icon: item.icon.type, condensed };
  const render = ({ Icon, label, invoke }: { Icon: Glyph; label: string; invoke: () => void }) => condensed ? (
    <Button
      variant="outline"
      className="h-20 flex-col gap-2 rounded-lg bg-transparent font-normal shadow-none hover:bg-muted [&_svg]:size-4 [&_svg]:stroke-[1.5] [&_svg]:text-muted-foreground"
      onClick={() => invoke()}
    >
      <Icon aria-hidden="true" />
      {label}
    </Button>
  ) : (
    <button
      type="button"
      className={cn(
        "group flex min-h-16 w-full items-center gap-3 rounded-xl border border-border bg-background p-3 text-left",
        "transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
      onClick={() => invoke()}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
        <Icon aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{item.description}</span>
      </span>
      <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </button>
  );
  if (item.id === "browser") {
    return (
      <PublicPart path="session.panel.destinations.browser" value={value}>
        {(props) => render({ ...props, invoke: item.activate })}
      </PublicPart>
    );
  }
  return item.id === "files" ? (
    <PublicPart path="session.panel.destinations.files" value={{ ...value, invoke: item.activate }}>{render}</PublicPart>
  ) : (
    <PublicPart path="session.panel.destinations.library" value={{ ...value, invoke: item.activate }}>{render}</PublicPart>
  );
}

function fileIcon(preview: OpenTargetPreview) {
  if (preview === "sheet") return FileSpreadsheet;
  if (preview === "code" || preview === "html") return FileCode;
  if (preview === "image") return FileImage;
  if (preview === "browser" || preview === "external") return Globe;
  return FileText;
}

function fileDetails(target: OpenTarget) {
  const parts = [target.kind === "url" ? target.value : target.value.split("/").slice(0, -1).join("/") || target.value];
  if (target.size !== undefined) parts.push(formatFileSize(target.size));
  if (target.updatedAt !== undefined) parts.push(formatRelativeTime(target.updatedAt));
  return parts.join(" · ");
}

function FileRowContents({ target }: { target: OpenTarget }) {
  return (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground shadow-xs [&_svg]:size-4 [&_svg]:stroke-[1.5]">
        <PublicPart path="session.panel.files.entry.symbol" value={{ preview: target.preview, Icon: fileIcon(target.preview) }}>
          {({ Icon }) => <Icon aria-hidden="true" />}
        </PublicPart>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">{target.name}</span>
        <span className="block truncate font-mono text-xs text-muted-foreground">{fileDetails(target)}</span>
      </span>
      <PublicPart path="session.panel.files.entry.open" value={{ label: "Open", preview: target.preview }}>
        {({ label }) => <span className="shrink-0 text-xs font-medium text-foreground">{label}</span>}
      </PublicPart>
    </>
  );
}

function CompactFileRow({ target, onOpenFile, controller, surface }: {
  target: OpenTarget;
  onOpenFile: (target: OpenTarget) => void;
  controller: OpenTargetFileActionController;
  surface: "session-file-row" | "workspace-file-row";
}) {
  const actionTarget = controller.normalizeTarget(target);
  const editorState = useFileActionEditorState(controller, actionTarget);
  const actions = buildFileActions({ target: actionTarget, runtime: controller.runtime, surface, editorState });
  const { handlers, menu } = useFileActionTrigger(actions.length > 0);
  return (
    <div className="flex items-center gap-1 border-b border-border/60 pe-2 last:border-b-0 hover:bg-muted/60 has-[:focus-visible]:bg-muted/60">
      <PublicPart path="session.panel.files.entry" value={{ preview: target.preview, scope: surface === "workspace-file-row" ? "workspace" : "session" }}>
        <button type="button" className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left focus-visible:outline-none" onClick={() => onOpenFile(target)} {...handlers}>
          <FileRowContents target={target} />
        </button>
      </PublicPart>
      {actions.length > 0 ? (
        <PublicPart path="session.panel.files.entry.menu" value={{ scope: surface === "workspace-file-row" ? "workspace" : "session" }}>
          <FileActionMenu {...menu} target={actionTarget} controller={controller} actions={actions} trigger={fileActionOverflow(actionTarget, "shrink-0")} />
        </PublicPart>
      ) : null}
    </div>
  );
}

function FileSection({ title, description, files, onOpenFile, controller, surface }: {
  title: string;
  description: string;
  files: OpenTarget[];
  onOpenFile: (target: OpenTarget) => void;
  controller?: OpenTargetFileActionController;
  surface: "session-file-row" | "workspace-file-row";
}) {
  return (
    <section className="mt-6 first:mt-0">
      <PublicPart path="session.panel.files.section.heading"
        value={{ title, label: description, scope: surface === "workspace-file-row" ? "workspace" : "session", count: files.length }}>
        {({ title, label, count }) => (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-sm font-medium text-foreground">{title}</h3>
              <span className="shrink-0 text-xs text-muted-foreground">{count === 1 ? "1 file" : `${count} files`}</span>
            </div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{label}</p>
          </>
        )}
      </PublicPart>
      <div className="mt-3 overflow-hidden rounded-xl border border-border bg-background">
        {files.map((target) => controller ? (
          <CompactFileRow key={target.id} target={target} onOpenFile={onOpenFile} controller={controller} surface={surface} />
        ) : (
          <PublicPart key={target.id} path="session.panel.files.entry" value={{ preview: target.preview, scope: surface === "workspace-file-row" ? "workspace" : "session" }}>
            <button
              type="button"
              className="flex w-full items-center gap-3 border-b border-border/60 px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
              onClick={() => onOpenFile(target)}
            >
              <FileRowContents target={target} />
            </button>
          </PublicPart>
        ))}
      </div>
    </section>
  );
}

function CompactFiles({ files, onOpenFile, onBack, workspaceTree, fileActionController }: {
  fileActionController?: OpenTargetFileActionController;
  files: OpenTarget[];
  onOpenFile?: (target: OpenTarget) => void;
  onBack: () => void;
  workspaceTree?: React.ReactNode;
}) {
  const sessionFiles = files.filter((target) => target.fileScope !== "workspace");
  const workspaceFiles = files.filter((target) => target.fileScope === "workspace");
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-6 pt-3">
      <PublicPart path="session.panel.files.back" value={{ Icon: ArrowLeft, label: "All destinations", invoke: onBack }}>
        {({ Icon, label, invoke }) => (
          <Button variant="ghost" size="xs" className="-ms-2 w-fit gap-1.5 text-muted-foreground" onClick={invoke}>
            <Icon />
            {label}
          </Button>
        )}
      </PublicPart>
      <PublicPart path="session.panel.files.heading" value={{ title: "Files", label: "Files and artifacts your agent created or used in this session." }}>
        {({ title, label }) => (
          <>
            <h2 className="mt-4 text-lg font-semibold text-foreground">{title}</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">{label}</p>
          </>
        )}
      </PublicPart>
      <div className="mt-6">
        {files.length > 0 && onOpenFile ? (
          <>
            {sessionFiles.length > 0 ? (
              <FileSection title="In this session" description="Created or changed while you worked here." files={sessionFiles} onOpenFile={onOpenFile} controller={fileActionController} surface="session-file-row" />
            ) : null}
            {workspaceFiles.length > 0 ? (
              <FileSection title="In your workspace" description="Files in this workspace that the session referenced." files={workspaceFiles} onOpenFile={onOpenFile} controller={fileActionController} surface="workspace-file-row" />
            ) : null}
          </>
        ) : (
          <PublicPart path="session.panel.files.empty" value={{
            title: "No files from this session yet", label: "Files your agent creates or changes will show up here.", Icon: FileText, condensed: true,
          }}>
            {({ title, label, Icon }) => (
              <div className="flex items-center gap-3 rounded-xl border border-dashed border-border px-3 py-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
                  <Icon aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm text-foreground">{title}</span>
                  <span className="block text-xs text-muted-foreground">{label}</span>
                </span>
              </div>
            )}
          </PublicPart>
        )}
        {workspaceTree ? (
          <PublicPart path="session.panel.files.workingFolder" value={{ title: "Working folder", label: "Everything in the folder this session works in." }}>
            {({ title, label }) => (
              <section className="mt-6">
                <h3 className="text-sm font-medium text-foreground">{title}</h3>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{label}</p>
                <div className="mt-3">{workspaceTree}</div>
              </section>
            )}
          </PublicPart>
        ) : null}
      </div>
    </div>
  );
}

export function PanelEmpty({
  view,
  onShowChooser,
  onOpenBrowser,
  onOpenFiles,
  onOpenExtensions,
  onOpenFile,
  files = [],
  compact = false,
  workspaceTree,
  fileActionController,
}: PanelEmptyActions & {
  fileActionController?: OpenTargetFileActionController;
  view: EmptyPanelView;
  onShowChooser: () => void;
  compact?: boolean;
  workspaceTree?: React.ReactNode;
  files?: OpenTarget[];
  onOpenFile?: (target: OpenTarget) => void;
}) {
  const [compactFilesOpen, setCompactFilesOpen] = React.useState(false);

  if (compact && (compactFilesOpen || view === "files")) {
    return (
      <PublicPart path="session.panel.files" value={{ count: files.length, workingFolder: Boolean(workspaceTree) }}>
        <CompactFiles
          files={files}
          onOpenFile={onOpenFile}
          workspaceTree={workspaceTree}
          fileActionController={fileActionController}
          onBack={() => {
            setCompactFilesOpen(false);
            onShowChooser();
          }}
        />
      </PublicPart>
    );
  }

  if (view === "files") {
    return (
      <PublicPart path="session.panel.files" value={{ count: 0, workingFolder: false }}>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6">
          <PublicPart path="session.panel.files.back" value={{ Icon: ArrowLeft, label: "All destinations", invoke: onShowChooser }}>
            {({ Icon, label, invoke }) => (
              <Button variant="ghost" size="sm" className="mb-6 w-fit gap-2" onClick={invoke}>
                <Icon />
                {label}
              </Button>
            )}
          </PublicPart>
          <PublicPart path="session.panel.files.empty" value={{
            title: "No files or artifacts yet", label: "Files and artifacts created in this session will appear here automatically.", Icon: FileText, condensed: false,
          }}>
            {({ Icon, title, label }) => (
              <div className="m-auto max-w-sm text-center">
                <span className="mx-auto mb-4 flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <Icon aria-hidden="true" />
                </span>
                <h2 className="text-base font-medium text-foreground">{title}</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{label}</p>
              </div>
            )}
          </PublicPart>
        </div>
      </PublicPart>
    );
  }

  const destinations = getPanelDestinations({ onOpenBrowser, onOpenFiles: compact ? () => setCompactFilesOpen(true) : onOpenFiles, onOpenExtensions });

  const ordered = compact
    ? [...destinations.filter((item) => item.id === "files"), ...destinations.filter((item) => item.id !== "files")]
    : destinations;
  const choices = (
    <PublicPart path="session.panel.destinations" value={{ count: ordered.length, condensed: compact }}>
      {ordered.map((item) => <Destination key={item.id} item={item} condensed={compact} />)}
    </PublicPart>
  );

  if (compact) {
    return (
      <div className="flex min-h-0 flex-1 overflow-y-auto p-6">
        <div className={cn("m-auto grid w-full max-w-[356px] gap-2.5", destinations.length === 3 ? "grid-cols-3" : "grid-cols-2")} aria-label="Panel destinations">
          {choices}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6">
      <div className="my-auto w-full max-w-xl self-center">
        <PublicPart path="session.panel.destinations.heading"
          value={{ title: "Choose a destination", label: "Open a tool or return here whenever you want to switch." }}>
          {({ title, label }) => (
            <>
              <h2 className="text-base font-medium text-foreground">{title}</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">{label}</p>
            </>
          )}
        </PublicPart>
        <div className="mt-5 grid gap-2" aria-label="Panel destinations">
          {choices}
        </div>
      </div>
    </div>
  );
}
