/** @jsxImportSource react */
import { CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, Loader2, MessageCircle, Share2 } from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea, ScrollAreaViewport } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import {
  extensionTaxonomyLabel,
  type ExtensionTaxonomy,
} from "../domains/settings/extension-taxonomy";
import { MarkdownBlock } from "../domains/session/surface/markdown";
import { resolveExtensionIconUrl } from "./extension-icon-src";
import { LibraryBreadcrumbs, type LibraryBreadcrumb } from "./library-breadcrumbs";

export type ExtensionDetailModalProps = {
  open: boolean;
  onClose: () => void;
  name: string;
  description: string;
  iconSlug?: string;
  iconSrc?: string;
  taxonomy?: ExtensionTaxonomy;
  uiControl?: boolean;
  connected?: boolean;
  connectedLabel?: string;
  disconnectedLabel?: string;
  savedKeyOnly?: boolean;
  connecting?: boolean;
  hidden?: boolean;
  preview?: boolean;
  beta?: boolean;
  disabledReason?: string | null;
  errorInfo?: string | null;
  url?: string;
  setupInstructions?: string;
  resourceLabels?: string[];
  contributionLabels?: string[];
  oauth?: boolean;
  launchCommand?: string[];
  environment?: Record<string, string>;
  path?: string;
  trigger?: string;
  triggers?: string[];
  triggerHint?: string;
  sourceLabel?: string;
  openFileLabel?: string;
  facts?: Array<{ label: string; value: string }>;
  contents?: Array<{ key: string; kindLabel: string; name: string; onOpen: () => void }>;
  contentsTitle?: string;
  contentsEmptyLabel?: string;
  onReveal?: () => void;
  contentPreview?: string;
  onConnect?: () => void;
  connectLabel?: string;
  onReconnect?: () => void;
  reconnectLabel?: string;
  connectingLabel?: string;
  onChat?: () => void;
  onShare?: () => void;
  onUninstall?: () => void;
  uninstallLabel?: string;
  closeOnUninstall?: boolean;
  onHide?: () => void;
  onShow?: () => void;
  configSlot?: React.ReactNode;
  showEnablementCard?: boolean;
  size?: "default" | "wide";
  presentation?: "dialog" | "page";
  backLabel?: string;
  breadcrumbs?: LibraryBreadcrumb[];
};

const taxonomyDesc: Record<ExtensionTaxonomy, string> = {
  get app() { return t("common.runs_on_this_device_and_gives_your"); },
  get connection() { return t("common.an_account_your_agent_can_act_in"); },
  get mcp() { return t("common.connects_as_a_model_context_protocol_server"); },
  get skill() { return t("common.a_reusable_workflow_that_your_agent_can"); },
  get command() { return t("common.a_slash_command_the_composer_can_run"); },
  get agent() { return t("common.a_named_agent_the_composer_can_run"); },
  get plugin() { return t("common.extends_openwork_with_additional_capabilities"); },
  get model() { return t("common.ai_models_your_organization_lets_you_use"); },
};

const uiControlClientConfig = `{
  "mcpServers": {
    "openwork-ui": {
      "command": "npx",
      "args": ["-y", "openwork-ui-mcp"]
    }
  }
}`;

function uiControlOpencodeConfig(command: string[], environment?: Record<string, string>) {
  return JSON.stringify({
    mcp: {
      "openwork-ui": {
        type: "local",
        command,
        ...(environment ? { environment } : {}),
        enabled: true,
      },
    },
  }, null, 2);
}

const fallbackUiControlCommand = ["npx", "-y", "openwork-ui-mcp"];

const fallbackUiControlOpencodeConfig = `{
  "mcp": {
    "openwork-ui": {
      "type": "local",
      "command": ["npx", "-y", "openwork-ui-mcp"],
      "enabled": true
    }
  }
}`;

function stripSkillFrontmatter(content: string): string {
  let text = content;

  const fencedMatch = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (fencedMatch) {
    text = text.slice(fencedMatch[0].length);
  } else {
    const lines = text.split("\n");
    let startIndex = 0;

    while (startIndex < lines.length && !lines[startIndex].trim()) {
      startIndex++;
    }

    while (startIndex < lines.length) {
      const line = lines[startIndex].trim();
      if (/^[a-zA-Z_-]+\s*:/.test(line) && !line.startsWith("#")) {
        startIndex++;
      } else {
        break;
      }
    }

    if (startIndex > 0) {
      text = lines.slice(startIndex).join("\n");
    }
  }

  return text.trim();
}

export function ExtensionDetailModal({
  open,
  onClose,
  name,
  description,
  iconSlug,
  iconSrc,
  taxonomy = "mcp",
  uiControl = false,
  connected = false,
  connectedLabel,
  disconnectedLabel,
  savedKeyOnly = false,
  connecting = false,
  hidden = false,
  preview = false,
  beta = false,
  disabledReason = null,
  errorInfo = null,
  url,
  setupInstructions,
  resourceLabels = [],
  contributionLabels = [],
  oauth,
  launchCommand,
  environment,
  path,
  trigger,
  triggers,
  triggerHint,
  sourceLabel,
  openFileLabel,
  facts = [],
  contents,
  contentsTitle,
  contentsEmptyLabel,
  contentPreview,
  onReveal,
  onConnect,
  connectLabel = t("composer.plus_connect"),
  onReconnect,
  reconnectLabel = t("common.reconnect"),
  connectingLabel = t("workspace_list.connecting"),
  onChat,
  onShare,
  onUninstall,
  uninstallLabel,
  closeOnUninstall = true,
  onHide,
  onShow,
  configSlot,
  showEnablementCard = true,
  size = "default",
  presentation = "dialog",
  backLabel = t("extensions.title"),
  breadcrumbs,
}: ExtensionDetailModalProps) {
  "use memo";
  const resolvedIconSrc = resolveExtensionIconUrl({ iconSrc, iconSlug, serviceUrl: url });

  if (!open) return null;

  const composerCapability = taxonomy === "skill" || taxonomy === "command" || taxonomy === "agent";
  const triggerRows = (triggers && triggers.length > 0)
    ? triggers
    : trigger
      ? [trigger]
      : [];
  const instructionBody = contentPreview ? stripSkillFrontmatter(contentPreview) : "";

  const taxonomyPills = (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
        {extensionTaxonomyLabel(taxonomy)}
      </span>
      {connected && savedKeyOnly ? (
        <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("extensions.detail_key_saved")}
        </span>
      ) : connected ? (
        <span className="flex items-center gap-1 rounded-md bg-green-3 px-2 py-0.5 text-[10px] font-medium text-green-11">
          <CheckCircle2 size={10} strokeWidth={3} />
          {t("extensions.detail_ready")}
        </span>
      ) : null}
      {preview ? (
        <span className="rounded-md bg-blue-3 px-1.5 py-0.5 text-[10px] font-medium text-blue-11">
          {t("common.preview")}
        </span>
      ) : null}
      {beta ? (
        <span className="rounded-md bg-amber-3 px-1.5 py-0.5 text-[10px] font-medium text-amber-11">
          {t("common.beta")}
        </span>
      ) : null}
    </div>
  );

  const header = (
    <div className="flex min-w-0 items-start gap-4">
      <div className="relative shrink-0">
        <div
          className="flex size-10 items-center justify-center rounded-lg border border-dls-border bg-dls-hover"
        >
          {resolvedIconSrc ? (
            <div className="flex size-8 items-center justify-center rounded-md bg-white">
              <img src={resolvedIconSrc} alt="" width={20} height={20} loading="lazy" style={{ display: "block" }} />
            </div>
          ) : <span className="text-lg font-medium text-muted-foreground" aria-hidden>{name.trim().charAt(0).toUpperCase()}</span>}
        </div>
      </div>

      <div className="min-w-0 flex flex-1 flex-col gap-1 justify-center self-stretch">
        {presentation === "page" ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 break-words text-xl font-semibold tracking-tight text-foreground">{name}</h2>
              <span className="text-[13px] font-normal text-muted-foreground" data-library-detail-state>{connected ? savedKeyOnly ? t("extensions.detail_key_saved") : t("extensions.detail_ready") : taxonomy === "agent" && disconnectedLabel ? disconnectedLabel : oauth ? t("den.signin_button") : t("extensions.row_chip_set_up")}</span>
            </div>
          </>
        ) : (
          <>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2">
              {taxonomyPills}
            </DialogDescription>
          </>
        )}
      </div>
      {onShare || onChat ? (
        <div className="flex shrink-0 items-center gap-2">
          {onShare ? (
            <Button variant="outline" size="sm" onClick={onShare}>
              <Share2 data-icon="inline-start" />
              {t("extensions.detail_share")}
            </Button>
          ) : null}
          {onChat ? (
            <Button size="sm" onClick={onChat}>
              <MessageCircle data-icon="inline-start" />
              {t("extensions.detail_chat")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const body = (
    <div className="space-y-5 px-px">
      {presentation === "page" ? <Table><TableBody>
        {description ? <TableRow><TableCell className="w-24 text-muted-foreground">{t("common.about")}</TableCell><TableCell className="whitespace-normal text-[13px]">{description}</TableCell></TableRow> : null}
        {composerCapability ? <TableRow><TableCell className="text-muted-foreground">{t("common.type")}</TableCell><TableCell>{extensionTaxonomyLabel(taxonomy)}</TableCell></TableRow> : null}
        {preview || beta ? <TableRow><TableCell className="text-muted-foreground">{t("common.release")}</TableCell><TableCell>{[preview ? t("common.preview") : null, beta ? t("common.beta") : null].filter(Boolean).join(", ")}</TableCell></TableRow> : null}
      </TableBody></Table> : null}
      {presentation === "page" && sourceLabel ? <details className="text-[13px] text-muted-foreground"><summary>{t("mcp.technical_details")}</summary><p className="mt-2 break-all font-mono text-xs">{sourceLabel}</p></details> : null}
      {presentation !== "page" ? (
        <div className="text-sm leading-relaxed text-card-foreground">
          {description}
        </div>
      ) : null}
      {composerCapability && presentation !== "page" && sourceLabel ? (
        <p className="text-xs text-muted-foreground">{sourceLabel}</p>
      ) : null}

      {errorInfo ? (
        <div role="alert" className="rounded-lg border border-red-6 bg-red-2 px-3 py-2 text-sm text-red-11">
          {errorInfo}
        </div>
      ) : null}

      {setupInstructions ? (
        <Card variant="outline" size="sm">
          <CardHeader>
            <CardTitle>{t("plugins.setup")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-sm leading-relaxed text-muted-foreground">
              {setupInstructions}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {resourceLabels.length > 0 || contributionLabels.length > 0 ? (
        <Card variant="outline" size="sm">
          <CardHeader>
            <CardTitle>{t("common.extension_manifest")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 text-sm">
              {resourceLabels.length > 0 ? (
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{t("common.resources")}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {resourceLabels.map((label) => (
                      <span key={label} className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">{label}</span>
                    ))}
                  </div>
                </div>
              ) : null}
              {contributionLabels.length > 0 ? (
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{t("common.contributions")}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {contributionLabels.map((label) => (
                      <span key={label} className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">{label}</span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {composerCapability && triggerRows.length > 0 ? (
        <Card variant="outline" size="sm" className="overflow-hidden py-0">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div className="text-sm font-semibold text-card-foreground">{t("extensions.detail_triggers")}</div>
            {triggerHint ? (
              <div className="text-xs text-muted-foreground">{triggerHint}</div>
            ) : null}
          </div>
          <div>
            {triggerRows.map((row, index) => (
              <div
                key={`${row}:${index}`}
                className={cn(
                  "px-4 py-2.5 text-[13px] leading-5 text-muted-foreground",
                  index < triggerRows.length - 1 ? "border-b border-border" : "",
                )}
              >
                {row}
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {composerCapability && facts.length > 0 ? (
        <Card variant="outline" size="sm">
          <CardHeader>
            <CardTitle>{t("extensions.detail_how_it_runs")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {facts.map((fact) => (
                <div key={fact.label} className="flex items-center justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">{fact.label}</span>
                  <span className="truncate font-medium text-card-foreground">{fact.value}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {composerCapability && instructionBody ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <div className="text-sm font-semibold text-foreground">
              {t("extensions.detail_instructions")}
            </div>
          </div>
          <div className="text-sm leading-relaxed text-foreground">
            <MarkdownBlock text={instructionBody} />
          </div>
          {onReveal ? (
            <Button variant="link" size="xs" className="h-auto w-fit px-0" onClick={onReveal}>
              {openFileLabel ?? t("extensions.detail_open_file")}
              <ExternalLink data-icon="inline-end" />
            </Button>
          ) : null}
        </div>
      ) : null}

      {!composerCapability ? (
        <Card variant="outline" size="sm">
          <CardHeader>
            <CardTitle>{t("session.details")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t("common.type")}</span>
                <span className="font-medium text-card-foreground">{extensionTaxonomyLabel(taxonomy)}</span>
              </div>

              {url ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Endpoint</span>
                  <span className="flex items-center gap-1.5 truncate font-mono text-xs text-card-foreground">
                    {url.replace(/^https?:\/\//, "").slice(0, 40)}
                    <ExternalLink size={10} className="shrink-0 text-muted-foreground" />
                  </span>
                </div>
              ) : null}

              {uiControl ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t("common.launch")}</span>
                  <span className="max-w-[300px] truncate font-mono text-xs text-card-foreground">{(launchCommand ?? fallbackUiControlCommand).join(" ")}</span>
                </div>
              ) : null}

              {path && onReveal ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t("common.location")}</span>
                  <Button
                    variant="link"
                    size="xs"
                    onClick={onReveal}
                  >
                    {t("file_actions.reveal_finder")}
                    <ExternalLink data-icon="inline-end" />
                  </Button>
                </div>
              ) : null}

              {oauth ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t("common.authentication")}</span>
                  <span className="font-medium text-card-foreground">{t("common.oauth_required")}</span>
                </div>
              ) : null}

              {facts.map((fact) => (
                <div key={fact.label} className="flex items-center justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">{fact.label}</span>
                  <span className="truncate font-medium text-card-foreground">{fact.value}</span>
                </div>
              ))}

              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t("common.status")}</span>
                <span className={cn("font-medium", connected && !savedKeyOnly ? "text-green-11" : "text-muted-foreground")}>
                  {connected
                    ? connectedLabel ?? (taxonomy === "plugin" ? t("skills.installed_status") : t("composer.computer_picker_tooltip_connected"))
                    : connecting
                      ? connectingLabel
                      : disconnectedLabel ?? (taxonomy === "plugin" ? t("common.not_installed") : t("common.not_connected"))}
                </span>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t("common.visibility")}</span>
                <span className="font-medium text-card-foreground">{hidden ? t("common.hidden") : t("common.shown")}</span>
              </div>

              {preview ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t("common.release_stage")}</span>
                  <span className="font-medium text-blue-11">{t("common.preview")}</span>
                </div>
              ) : null}

              {beta ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t("common.release_stage")}</span>
                  <span className="font-medium text-amber-11">{t("common.beta")}</span>
                </div>
              ) : null}

              {disabledReason ? (
                <div className="flex items-center justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">{t("common.availability")}</span>
                  <span className="text-right font-medium text-amber-11">{disabledReason}</span>
                </div>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {contents ? (
        <Card variant="outline" size="sm" className="overflow-hidden py-0">
          <div className="border-b border-border px-4 py-3">
            <div className="text-sm font-semibold text-card-foreground">
              {contentsTitle ?? t("extensions.detail_contents")}
            </div>
          </div>
          {contents.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              {contentsEmptyLabel ?? t("extensions.detail_contents_empty")}
            </p>
          ) : (
            <div>
              {contents.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={item.onOpen}
                  className={cn(
                    "flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/60",
                    index < contents.length - 1 ? "border-b border-border" : "",
                  )}
                >
                  <span className="w-20 shrink-0 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                    {item.kindLabel}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-card-foreground">{item.name}</span>
                  <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      {uiControl ? <UiControlConnectionDetails launchCommand={launchCommand} environment={environment} /> : null}

      {showEnablementCard && !composerCapability && !uiControl ? (
        <Card variant="outline" size="sm">
          <CardHeader>
            <CardTitle>{t("common.what_this_enables")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-sm leading-relaxed text-muted-foreground">
              {taxonomyDesc[taxonomy]}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {configSlot}
    </div>
  );

  const footerActions = (
    <>
      <div className="flex flex-wrap gap-2">
        {hidden && onShow ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onShow();
              onClose();
            }}
          >
            {t("common.show")}
          </Button>
        ) : !hidden && onHide ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onHide();
              onClose();
            }}
          >
            {t("common.hide")}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {presentation === "dialog" ? (
          <DialogClose render={<Button variant="outline" />}>
            {t("common.close")}
          </DialogClose>
        ) : (
          <Button variant="outline" onClick={onClose}>
            {t("common.close")}
          </Button>
        )}
        {connected && onReconnect ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onReconnect}
            disabled={connecting}
          >
            {connecting ? (
              <>
                <Loader2 data-icon="inline-start" className="animate-spin" />
                {connectingLabel}
              </>
            ) : (
              reconnectLabel
            )}
          </Button>
        ) : null}
        {connected && onUninstall ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={connecting}
            onClick={() => {
              onUninstall();
              if (closeOnUninstall) onClose();
            }}
          >
            {uninstallLabel ?? (taxonomy === "connection" || taxonomy === "mcp" ? t("extensions.detail_disconnect") : t("extensions.detail_remove"))}
          </Button>
        ) : null}
        {!connected && onConnect ? (
          <Button
            onClick={onConnect}
            disabled={connecting}
          >
            {connecting ? (
              <>
                <Loader2 data-icon="inline-start" className="animate-spin" />
                {connectingLabel}
              </>
            ) : (
              connectLabel
            )}
          </Button>
        ) : null}
      </div>
    </>
  );

  if (presentation === "page") {
    return (
      <div data-extension-detail-page className="mx-auto flex w-full max-w-3xl flex-col gap-6 animate-in fade-in duration-300">
        {breadcrumbs ? (
          <LibraryBreadcrumbs items={[...breadcrumbs, { label: name }]} />
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 w-fit gap-1 px-2 text-muted-foreground"
            onClick={onClose}
          >
            <ChevronLeft size={16} />
            {backLabel}
          </Button>
        )}
        {header}
        <div className="min-h-0 flex-1">
          {body}
        </div>
        <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {footerActions}
        </div>
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        className={cn(
          "flex max-h-[90vh] min-h-0 w-full flex-col overflow-hidden",
          size === "wide" ? "max-w-3xl sm:max-w-3xl" : "max-w-xl sm:max-w-xl",
        )}
      >
        <DialogHeader>
          {header}
        </DialogHeader>

        <ScrollArea className="flex min-h-0 flex-1 flex-col">
          <ScrollAreaViewport className="min-h-0 flex-1 h-auto!">
            {body}
          </ScrollAreaViewport>
        </ScrollArea>

        <DialogFooter className="shrink-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {footerActions}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface UiControlConnectionDetailsProps {
  launchCommand?: string[];
  environment?: Record<string, string>;
}

function UiControlConnectionDetails(props: UiControlConnectionDetailsProps) {
  "use memo";

  const opencodeConfig = props.launchCommand ? uiControlOpencodeConfig(props.launchCommand, props.environment) : fallbackUiControlOpencodeConfig;

  return (
    <div className="space-y-4">
      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>{t("common.how_to_connect_another_client")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-2 text-sm leading-relaxed text-muted-foreground">
            <div>{t("common.openwork_desktop_starts_a_private_localhost")}</div>
            <div>{t("common.your_mcp_client_starts")} <span className="font-mono text-card-foreground">openwork-ui-mcp</span> {t("common.over_stdio_the_wrapper_discovers_the_bridge")}</div>
            <div>{t("common.do_not_point_clients_at_the_random")}</div>
          </div>
        </CardContent>
      </Card>

      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>Claude Desktop, Codex, Cursor</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[180px] overflow-x-auto rounded-xl border border-border p-3 text-xs leading-relaxed text-card-foreground">
            <code>{uiControlClientConfig}</code>
          </pre>
        </CardContent>
      </Card>

      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>OpenCode</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[180px] overflow-x-auto rounded-xl border border-border p-3 text-xs leading-relaxed text-card-foreground">
            <code>{opencodeConfig}</code>
          </pre>
        </CardContent>
      </Card>

      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>{t("common.discovery")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="relative overflow-hidden rounded-xl bg-clip-padding before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-xl)-1px)] before:border before:border-border">
            <Table className="text-xs">
              <TableBody>
                <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                  <TableCell className="bg-muted/50 w-40 py-2 text-xs font-medium">
                    {t("common.production_discovery_file")}
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <span className="font-mono text-xs break-all">~/Library/Application Support/com.differentai.openwork/openwork-ui-control.json</span>
                  </TableCell>
                </TableRow>
                <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                  <TableCell className="bg-muted/50 py-2 text-xs font-medium">
                    {t("common.dev_discovery_file")}
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <span className="font-mono text-xs break-all">~/Library/Application Support/com.differentai.openwork.dev/openwork-ui-control.json</span>
                  </TableCell>
                </TableRow>
                <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                  <TableCell className="bg-muted/50 py-2 text-xs font-medium">
                    {t("common.override")}
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <span className="font-mono text-xs break-all">OPENWORK_UI_CONTROL_DISCOVERY=/path/to/openwork-ui-control.json</span>
                  </TableCell>
                </TableRow>
                {props.environment?.OPENWORK_UI_CONTROL_DISCOVERY ? (
                  <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                    <TableCell className="bg-muted/50 py-2 text-xs font-medium">
                      {t("common.current_override")}
                    </TableCell>
                    <TableCell className="py-2 whitespace-normal">
                      <span className="font-mono text-xs break-all">{props.environment.OPENWORK_UI_CONTROL_DISCOVERY}</span>
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
