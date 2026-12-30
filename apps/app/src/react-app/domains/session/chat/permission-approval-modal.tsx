/** @jsxImportSource react */
import { ChevronRight, Lock, RefreshCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import { Fragment, useId, useMemo } from "react";
import { z } from "zod";
import { NativeCommandDecision } from "../surface/composer/native-command-access";
import type { SessionComputerTarget } from "../surface/composer/use-session-computer";
import type { RemoteSessionPending } from "@openwork/types/automations";
import { computerToolCallSchema, type ComputerToolCall } from "@openwork/types/den/computers";

import { ComposerApprovalActions, ComposerApprovalHeader, ComposerApprovalPanel } from "@/react-app/design-system/composer-approval-panel";
import { Button } from "@/components/ui/button";
import { parseFilename } from "@/components/tools/path";
import { t } from "@/i18n";
import type { PendingPermission } from "@/app/types";
import { revealHidden, visiblePrivateValueText } from "../computer/private-value-why";

import { ApprovalRequestDetails, connectorApprovalDescription } from "./connector-approval";

type PermissionPresentation = {
  title: string;
  message: string;
  permissionLabel: string;
  scopeLabel: string;
  scopeValue: string;
  isDoomLoop: boolean;
  note: string | null;
};

type PermissionDetail = {
  label: string;
  value: string;
  multiline?: boolean;
};

type PermissionApprovalModalProps = {
  busy?: boolean;
} & ({
  permission: PendingPermission;
  computerTarget?: SessionComputerTarget;
  sourceTitle?: string;
  permissionScope?: "once";
  respondPermission?: (requestID: string, reply: "once" | "always" | "reject", remember?: "always") => void;
  safeStringify?: (value: unknown) => string;
} | {
  remotePermission: Extract<RemoteSessionPending, { kind: "permission" }>;
  computer: string;
  onDecision: (decision: "once" | "reject") => void;
});

const metadataDetailKeys: Array<{ key: string; labelKey: string; multiline?: boolean }> = [
  { key: "command", labelKey: "session.permission_detail_command", multiline: true },
  { key: "description", labelKey: "session.permission_detail_description" },
  { key: "cwd", labelKey: "session.permission_detail_cwd" },
  { key: "filepath", labelKey: "session.permission_detail_file" },
  { key: "filePath", labelKey: "session.permission_detail_file" },
  { key: "path", labelKey: "session.permission_detail_path" },
  { key: "target", labelKey: "session.permission_detail_target" },
  { key: "parentDir", labelKey: "session.permission_detail_parent_directory" },
  { key: "url", labelKey: "session.permission_detail_url" },
  { key: "query", labelKey: "session.permission_detail_query", multiline: true },
  { key: "subagent_type", labelKey: "session.permission_detail_agent" },
  { key: "tool", labelKey: "session.permission_detail_tool" },
  { key: "files", labelKey: "session.permission_detail_files", multiline: true },
  { key: "diff", labelKey: "session.permission_detail_diff", multiline: true },
];

export type FileSendPrompt = { kind: string; remember: Array<"session" | "always"> };

export function permissionFileSend(permission: PendingPermission): FileSendPrompt | null {
  const value = permission.metadata?.fileSend;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const kind = "kind" in value && typeof value.kind === "string" ? value.kind : null;
    const remember = "remember" in value && Array.isArray(value.remember) ? value.remember : null;
    if (kind && remember) {
      return { kind, remember: remember.flatMap(item => item === "session" || item === "always" ? [item] : []) };
    }
  }
  return permission.permission === "slack_upload_files" ? { kind: permission.permission, remember: [] } : null;
}

const fileSendTitleKeys: Record<string, string> = {
  drive_upload_file: "session.file_send_title_drive_upload",
  drive_push_file: "session.file_send_title_drive_push",
  gmail_create_draft_with_attachments: "session.file_send_title_gmail_draft",
  outlook_create_draft_with_attachments: "session.file_send_title_outlook_draft",
  slack_upload_files: "session.file_send_title_slack_upload",
};

function fileSendScope(metadata: Record<string, unknown>, kind: string): string {
  const paths = Array.isArray(metadata.paths) ? metadata.paths.filter(path => typeof path === "string") : [];
  if (kind === "slack_upload_files") {
    const target = typeof metadata.target === "string" ? metadata.target : "";
    return [target, ...paths.map(parseFilename)].filter(Boolean).join("\n");
  }
  const files = paths.length ? paths.join(", ") : typeof metadata.path === "string" ? metadata.path : "";
  return [files, metadata.target, metadata.connectionId].filter(value => typeof value === "string" && value.length > 0).join(" → ");
}

function readablePermissionLabel(permission: string): string {
  if (permission === "switch_computer") return t("session.permission_switch_kind");
  if (permission === "rename_computer") return t("session.permission_rename_kind");
  if (permission === "bash") return "Bash";
  if (permission === "drive_upload_file") return t("session.permission_kind_drive_upload");
  if (permission === "edit") return t("session.permission_kind_edit");
  if (permission === "read") return t("session.permission_kind_read");
  if (permission === "external_directory") return t("session.permission_kind_external_directory");
  if (permission === "task") return t("session.permission_kind_task");
  if (permission === "todowrite") return t("session.permission_kind_todowrite");
  if (permission === "question") return t("session.permission_kind_question");
  if (permission === "skill") return t("session.permission_kind_skill");
  return permission;
}

function permissionCopy(permission: string): Pick<PermissionPresentation, "title" | "message"> {
  if (permission === "switch_computer") return { title: t("session.permission_switch_kind"), message: t("composer.computer_picker_native_risk") };
  if (permission === "rename_computer") return { title: t("session.permission_rename_kind"), message: t("session.permission_rename_computer_detail") };
  if (permission === "drive_upload_file") {
    return { title: t("session.permission_title_drive_upload"), message: t("session.permission_message_drive_upload") };
  }
  if (permission === "bash") {
    return {
      title: t("session.permission_title_bash"),
      message: t("session.permission_message_bash"),
    };
  }
  if (permission === "edit") {
    return {
      title: t("session.permission_title_edit"),
      message: t("session.permission_message_edit"),
    };
  }
  if (permission === "read") {
    return {
      title: t("session.permission_title_read"),
      message: t("session.permission_message_read"),
    };
  }
  if (permission === "external_directory") {
    return {
      title: t("session.permission_title_external_directory"),
      message: t("session.permission_message_external_directory"),
    };
  }
  if (permission === "task") {
    return {
      title: t("session.permission_title_task"),
      message: t("session.permission_message_task"),
    };
  }
  return {
    title: t("session.permission_title_generic", undefined, { permission: readablePermissionLabel(permission) }),
    message: t("session.permission_message"),
  };
}

function permissionTitle(permission: PendingPermission, title: string): string {
  const name = permission.metadata?.computer;
  const computer = typeof name === "string" ? name.trim() : "";
  if (!computer) return title;
  switch (permission.permission) {
    case "switch_computer": return t("session.permission_switch_computer", { computer });
    case "rename_computer": return t("session.permission_rename_computer", { computer });
    case "bash":
    case "shell": return t("session.permission_title_shell_on_computer", { computer });
    case "edit": return t("session.permission_title_edit_on_computer", { computer });
    case "read": return t("session.permission_title_read_on_computer", { computer });
    default: return t("session.permission_title_on_computer", { title: title.replace(/\s*[?？]$/, ""), computer });
  }
}

function fileChangeLine(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const path =
    (typeof record.relativePath === "string" && record.relativePath.trim()) ||
    (typeof record.filePath === "string" && record.filePath.trim()) ||
    (typeof record.path === "string" && record.path.trim()) ||
    null;
  if (!path) return null;
  const type = typeof record.type === "string" && record.type.trim() ? record.type.trim() : "change";
  return `${type}: ${path}`;
}

function metadataValue(key: string, value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (key === "files" && Array.isArray(value)) {
    const lines = value.flatMap((item) => {
      const line = fileChangeLine(item);
      return line ? [line] : [];
    });
    return lines.length ? lines.join("\n") : null;
  }
  return null;
}

export function permissionDetailRows(metadata: Record<string, unknown>): PermissionDetail[] {
  const seen = new Set<string>();
  const rows: PermissionDetail[] = [];
  for (const item of metadataDetailKeys) {
    if (seen.has(item.labelKey)) continue;
    const value = metadataValue(item.key, metadata[item.key]);
    if (!value) continue;
    seen.add(item.labelKey);
    rows.push({
      label: t(item.labelKey),
      value,
      multiline: item.multiline,
    });
  }
  return rows;
}

function stringifyMetadata(metadata: Record<string, unknown>, safeStringify?: (value: unknown) => string) {
  try {
    return safeStringify ? safeStringify(metadata) : JSON.stringify(metadata, null, 2);
  } catch {
    return t("session.permission_metadata_unavailable");
  }
}

function describePermissionRequest(permission: PendingPermission): PermissionPresentation {
  const patterns = permission.patterns.filter((pattern) => pattern.trim().length > 0);
  if (permission.permission === "doom_loop") {
    const tool =
      permission.metadata && typeof permission.metadata === "object" && typeof permission.metadata.tool === "string"
        ? permission.metadata.tool
        : null;

    return {
      title: t("session.doom_loop_title"),
      message: t("session.doom_loop_message"),
      permissionLabel: t("session.doom_loop_label"),
      scopeLabel: tool ? t("session.doom_loop_tool_label") : t("session.doom_loop_repeated_call_label"),
      scopeValue: tool ?? (patterns.length ? patterns.join(", ") : t("session.doom_loop_repeated_tool_call")),
      isDoomLoop: true,
      note: t("session.doom_loop_note"),
    };
  }

  const fileSend = permissionFileSend(permission);
  if (fileSend) {
    const titleKey = fileSendTitleKeys[fileSend.kind];
    const isSlackUpload = fileSend.kind === "slack_upload_files";
    return {
      title: titleKey ? t(titleKey) : t("session.file_send_title"),
      message: isSlackUpload ? t("session.file_send_message_slack_upload") : t("session.file_send_message"),
      permissionLabel: t("session.file_send_label"),
      scopeLabel: t("session.scope_label"),
      scopeValue: fileSendScope(permission.metadata ?? {}, fileSend.kind) || (isSlackUpload ? "" : patterns[0]) || t("session.permission_scope_empty"),
      isDoomLoop: false,
      note: fileSend.remember.includes("always") ? t("session.file_send_note_always")
        : fileSend.remember.includes("session") ? t("session.file_send_note_session")
        : t("session.file_send_note_once"),
    };
  }
  const copy = permissionCopy(permission.permission);
  const native = permission.permission === "shell" && permission.metadata?.nativeShell === true;
  const uploadPath = permission.permission === "drive_upload_file" && typeof permission.metadata?.path === "string"
    ? permission.metadata.path : null;
  return {
    title: copy.title,
    message: native ? t(permission.metadata?.oneOff ? "session.permission_native_once" : "session.permission_native_shell") : copy.message,
    permissionLabel: readablePermissionLabel(permission.permission),
    scopeLabel: t("session.scope_label"),
    scopeValue: uploadPath
      ? [uploadPath, permission.metadata?.target, permission.metadata?.connectionId].filter(value => typeof value === "string" && value.length > 0).join(" → ")
      : (patterns.join(", ") || t("session.permission_scope_empty")),
    isDoomLoop: false,
    note: uploadPath
      ? permissionCanRemember(permission) ? t("session.permission_drive_session_scope")
        : typeof permission.metadata?.connectionId !== "string" ? t("session.permission_drive_default_account") : null
      : null,
  };
}

export function permissionCanRemember(permission: PendingPermission): boolean {
  return Array.isArray(permission.always) && permission.always.some(value => typeof value === "string" && value.length > 0);
}

function computerApprovalArguments(call: ComputerToolCall): PermissionDetail[] {
  const field = (label: string, value: number | string | boolean | undefined) =>
    value === undefined ? [] : [{ label, value: typeof value === "boolean" ? value ? "Yes" : "No" : String(value) }];
  switch (call.tool) {
    case "shell": return [{ label: t("session.permission_detail_command"), value: call.input.command }, ...field("Time limit (ms)", call.input.timeoutMs)];
    case "read": return [...field("Start line", call.input.offset), ...field("Line limit", call.input.limit)];
    case "write": return [{ label: "New file contents", value: call.input.content }];
    case "edit": return [{ label: "Find text", value: call.input.oldString }, { label: "Replace with", value: call.input.newString }, ...field("Replace all matches", call.input.replaceAll)];
    case "glob": return [{ label: "File name pattern", value: call.input.pattern }, ...field("Include hidden files", call.input.hidden), ...field("Result limit", call.input.limit)];
    case "grep": return [{ label: "Search pattern", value: call.input.pattern }, ...field("Match literal text", call.input.literal),
      ...field("Include files matching", call.input.include), ...field("Match case", call.input.caseSensitive), ...field("Result limit", call.input.limit)];
  }
}

function cloudComputerApproval(permission: PendingPermission) {
  const metadata = permission.metadata ?? {};
  const prefix = "Computer action: ";
  const description = typeof metadata.description === "string" ? metadata.description : "";
  if (metadata.openworkChatComputer !== true && !description.startsWith(prefix)) return null;
  const invalid = { title: "Computer action could not be verified", message: "The full action isn’t available. Deny it and ask for a more specific request.", details: [], incomplete: true };
  if (!description.startsWith(prefix) || description.length >= 2000) return invalid;
  let action: unknown;
  try {
    action = JSON.parse(description.slice(prefix.length));
  } catch {
    return invalid;
  }
  if (!action || typeof action !== "object" || !("computer" in action) || !("call" in action)) return invalid;
  const { computer } = action;
  const parsed = computerToolCallSchema.safeParse(action.call);
  if (!parsed.success || typeof computer !== "string" || !computer.trim() || computer !== metadata.computer) return invalid;
  const call = parsed.data;
  const isShell = call.tool === "shell";
  const path = isShell ? call.input.cwd : call.input.path;
  const resource = isShell ? call.input.command : path;
  if (permission.permission !== (call.tool === "write" ? "edit" : call.tool) || metadata.path !== path
    || (isShell && metadata.command !== resource) || permission.patterns.length !== 1 || permission.patterns[0] !== resource) return invalid;
  const preview = (value: string) => {
    const clean = visiblePrivateValueText(value);
    return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean;
  };
  const file = preview(parseFilename(path) || path);
  const target = preview(computer);
  const text = {
    read: { title: `Let the agent read ${file} on ${target}?`, message: "The agent receives the file contents." },
    write: { title: `Write ${file} on ${target}?`, message: "This can overwrite existing content." },
    edit: { title: `Replace text in ${file} on ${target}?`, message: "This changes the file." },
    shell: { title: `Run a shell command in ${file} on ${target}?`, message: "The command can change files." },
    glob: { title: `Let the agent find matching file names in ${file} on ${target}?`, message: "The agent receives the matching paths." },
    grep: { title: `Let the agent search file contents in ${file} on ${target}?`, message: "The agent receives the matches." },
  }[call.tool];
  return {
    ...text,
    details: [{ label: "Computer", value: computer }, { label: t(isShell ? "session.permission_detail_cwd" : "session.permission_detail_path"), value: path }, ...computerApprovalArguments(call)],
    incomplete: false,
  };
}

const cloudToolActions = new Map([
  ["use_personal_drive", "Allow this My Drive action"],
  ["create_app", "Create an artifact"],
  ["update_app", "Update an artifact"],
  ["create_skill", "Create a private skill"],
  ["update_skill", "Publish a new skill version"],
]);

function cloudAgentToolApproval(permission: PendingPermission) {
  if (permission.permission !== "openwork.cloud.agent_tool") return null;
  const name = permission.patterns.length === 1 ? permission.patterns[0] : null;
  const action = name && cloudToolActions.get(name);
  const title = action ? `${action}?` : "Allow this OpenWork request?";
  const description = permission.metadata?.description;
  if (typeof description !== "string" || !description.trim() || description.length >= 2000) {
    return { title, message: "The full action isn’t available. Deny it and ask for a more specific request.", incomplete: true };
  }
  return { title, message: description, incomplete: false };
}

const nativeApprovalRequest = z.object({ version: z.string().min(1), nonce: z.uuid(), inspection: z.literal(true).optional() });

function inspectionTitle(resources: string[], computer: string) {
  const programs = new Set(resources.map(resource => resource.trim().split(/\s+/)[0]?.split("/").pop()?.toLowerCase()));
  programs.delete("echo");
  if (!programs.size) return null;
  if (programs.size === 2 && programs.has("hostname") && programs.has("date")) return t("composer.native_name_time", { computer });
  if (programs.size !== 1) return null;
  const [program] = programs;
  switch (program) {
    case "hostname": return t("composer.native_hostname", { computer });
    case "date": return t("composer.native_date", { computer });
    case "ls": case "dir": return t("composer.native_list", { computer });
    case "pwd": case "cd": case "chdir": return t("composer.native_folder", { computer });
    case "id": case "whoami": return t("composer.native_user", { computer });
    case "uname": case "ver": return t("composer.native_inspect", { computer });
    default: return null;
  }
}

export function PermissionApprovalPanel(props: PermissionApprovalModalProps) {
  const local = "permission" in props ? props : null;
  const remote = "remotePermission" in props ? props : null;
  const permission = local?.permission;
  const fileSend = permission ? permissionFileSend(permission) : null;
  const onceOnly = local?.permissionScope === "once";
  const canRemember = !onceOnly && (fileSend ? fileSend.remember.includes("session") : Boolean(permission && permissionCanRemember(permission)));
  const canAlways = !onceOnly && fileSend?.remember.includes("always") === true;
  const presentation = useMemo(() => permission ? describePermissionRequest(permission) : null, [permission]);
  const note = !onceOnly || presentation?.isDoomLoop ? presentation?.note : null;
  const metadata = permission?.metadata ?? {};
  const hasMetadata = Object.keys(metadata).length > 0;
  const computerApproval = onceOnly && permission ? cloudComputerApproval(permission) : null;
  const connector = onceOnly && permission?.permission === "openwork.cloud.connector"
    ? connectorApprovalDescription(typeof metadata.description === "string" ? metadata.description : "",
      typeof metadata.command === "string" ? metadata.command : undefined, permission.patterns)
    : null;
  const agentTool = onceOnly && permission ? cloudAgentToolApproval(permission) : null;
  const incomplete = connector?.incomplete || computerApproval?.incomplete || agentTool?.incomplete;
  const titleId = useId();
  const title = connector?.title ?? computerApproval?.title ?? agentTool?.title ?? (permission && presentation ? permissionTitle(permission, presentation.title) : remote?.remotePermission.title);
  const Icon = incomplete ? Lock : connector?.external ? ShieldAlert : presentation?.isDoomLoop ? RefreshCcw : ShieldCheck;
  const native = !onceOnly && permission?.permission === "shell" && metadata.nativeShell === true;
  const request = native ? nativeApprovalRequest.safeParse(metadata.nativeApproval).data : undefined;
  const disabled = props.busy || !(remote || local?.respondPermission) || (native && local?.computerTarget?.pending);
  const respond = (decision: "once" | "reject") => {
    if (decision === "once" && incomplete) return;
    if (remote) remote.onDecision(decision);
    else if (local) local.respondPermission?.(local.permission.id, decision);
  };

  if (native && permission && presentation && typeof metadata.command === "string" && permission.patterns.includes(metadata.command)) {
    const computer = typeof metadata.computer === "string" ? metadata.computer.replace(/ · Native shell$/, "") : "";
    const inspection = request?.inspection && computer && !metadata.cwd ? inspectionTitle(permission.patterns, computer) : null;
    const question = inspection ?? (computer ? t("composer.native_run", { computer }) : title);
    const command = <pre tabIndex={0} dir="ltr" className="max-h-40 overflow-auto rounded-lg bg-background/80 px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere ring-1 ring-border">{revealHidden(metadata.command).parts}</pre>;
    return <ComposerApprovalPanel data-permission-approval="" role="group" aria-labelledby={titleId}>
      <div className="max-h-[55dvh] space-y-2 overflow-y-auto px-3 py-3">
        <div className="flex items-center gap-2 text-sm font-medium text-dls-text" id={titleId}>
          <ShieldCheck aria-hidden="true" size={16} className="shrink-0 text-muted-foreground" /><span className="wrap-anywhere">{question}</span>
        </div>
        {local?.sourceTitle ? <div className="text-xs text-amber-11">{t("session.permission_requested_by", { session: local.sourceTitle })}</div> : null}
        {inspection ? <details className="group">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground group-open:mb-2">
            {t("composer.native_show")}<ChevronRight size={12} className="group-open:rotate-90" />
          </summary>{command}
        </details> : <>
          {command}
          {permission.patterns.length > 1 ? <div className="max-h-24 overflow-auto text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {permission.patterns.filter(item => item !== metadata.command).map((item, i) => <div key={i}>{revealHidden(item).parts}</div>)}
          </div> : null}
          <p className="text-xs leading-4 text-muted-foreground">{presentation.message}</p>
        </>}
        <NativeCommandDecision target={local?.computerTarget} request={request} disabled={disabled} respond={respond} />
      </div>
    </ComposerApprovalPanel>;
  }

  return (
    <ComposerApprovalPanel data-permission-approval="" role={onceOnly ? "group" : undefined} aria-labelledby={onceOnly ? titleId : undefined}>
      <ComposerApprovalHeader stacked={canAlways} icon={<Icon className={connector?.external && !incomplete ? "text-amber-11" : undefined} size={16} strokeWidth={1.9} />}
        title={onceOnly ? <span id={titleId} className="wrap-anywhere">{title}</span> : title}
        actions={incomplete ? (
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => respond("reject")}>{t("session.deny")}</Button>
        ) : <ComposerApprovalActions disabled={disabled}
          onDeny={() => respond("reject")} onAllowOnce={() => respond("once")}>
            {canRemember ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => local?.respondPermission?.(local.permission.id, "always")}
                disabled={props.busy || !(remote || local?.respondPermission)}
              >
                {fileSend ? t("session.file_send_allow_chat") : t("session.allow_for_session")}
              </Button>
            ) : null}
            {canAlways ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => local?.respondPermission?.(local.permission.id, "always", "always")}
                disabled={props.busy || !(remote || local?.respondPermission)}
              >
                {t("session.file_send_allow_always")}
              </Button>
            ) : null}
        </ComposerApprovalActions>}>
        {connector ? <>
          {incomplete ? <p>The full action isn’t available. Ask for a shorter or more specific request.</p> : null}
          <ApprovalRequestDetails details={connector.details} />
        </> : agentTool ? <p className="whitespace-pre-wrap wrap-anywhere">{agentTool.message}</p>
          : <div>{computerApproval?.message ?? presentation?.message ?? remote?.remotePermission.detail}</div>}
              {local?.sourceTitle ? (
                <div
                  data-permission-source="child-session"
                  className="mt-1 text-[12px] font-medium leading-5 text-amber-11"
                >
                  {t("session.permission_requested_by", { session: local.sourceTitle })}
                </div>
              ) : null}
              {remote ? (
                <div className="mt-1 text-[12px] leading-5 text-dls-secondary">
                  {t("session.remote_answer_permission_on", { computer: remote.computer })}
                </div>
              ) : null}
              {note ? (
                <div className="mt-1 text-[12px] leading-5 text-dls-secondary">{note}</div>
              ) : null}
              {onceOnly && !connector ? (
                <div className="mt-1 text-[12px] leading-5 text-dls-secondary">
                  {typeof metadata.caution === "string" && metadata.caution
                    ? `OpenWork paused because this can ${metadata.caution}. Your answer applies only to this request.`
                    : "Cloud approvals apply only to this request."}
                </div>
              ) : null}
      </ComposerApprovalHeader>

        {remote?.remotePermission.command ? (
          <pre className="mx-4 mb-3 max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-dls-hover/45 px-3 py-2 text-[12px] leading-5 text-dls-text">{remote.remotePermission.command}</pre>
        ) : null}
        {computerApproval?.details.length ? (
          <dl tabIndex={0} aria-label={t("session.details_label")} className="max-h-[30dvh] space-y-2 overflow-y-auto border-t border-dls-border px-4 py-3 text-xs focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {computerApproval.details.map(({ label, value }) => (
              <div key={label}>
                <dt className="font-medium text-dls-text">{label}</dt>
                <dd><code dir="ltr" className="block whitespace-pre-wrap wrap-anywhere">
                  {value ? value.split("\n").map((line, index) => <Fragment key={index}>{index > 0 ? "\n" : null}{revealHidden(line).parts}</Fragment>) : "Empty text"}
                </code></dd>
              </div>
            ))}
          </dl>
        ) : null}
        {presentation && !computerApproval && !connector && !agentTool ? (
        <div className="border-t border-dls-border px-4 py-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div>
              <div className="text-xs font-medium text-dls-secondary">
                {t("session.permission_label")}
              </div>
              <div className="mt-1 font-mono text-[12px] leading-5 text-dls-text">
                {presentation.permissionLabel}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-dls-secondary">
                {presentation.scopeLabel}
              </div>
              <div title={presentation.scopeValue} className={`mt-1 max-h-36 overflow-y-auto wrap-anywhere text-sm leading-5 text-dls-text ${fileSend?.kind === "slack_upload_files" ? "whitespace-pre-line" : "whitespace-pre-wrap"}`}>
                {presentation.scopeValue}
              </div>
            </div>
          </div>

          {hasMetadata ? (
            <details className="group mt-3 rounded-xl border border-dls-border bg-dls-surface px-3 py-2">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[12px] font-medium text-dls-text">
                <span>{t("session.details_label")}</span>
                <ChevronRight size={14} className="text-dls-secondary transition-transform group-open:rotate-90" />
              </summary>
              <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-dls-hover/45 px-3 py-2 text-[11px] leading-5 text-dls-secondary">
                {stringifyMetadata(metadata, local?.safeStringify)}
              </pre>
            </details>
          ) : null}
        </div>
        ) : null}
    </ComposerApprovalPanel>
  );
}
