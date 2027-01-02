/** @jsxImportSource react */
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { isMacPlatform, isWindowsPlatform } from "@/app/utils";
import { DenApiError } from "@/app/lib/den";
import { OpenworkServerError, type OpenworkServerClient } from "@/app/lib/openwork-server";
import { SettingsNotice } from "../settings-section";
import {
  LayoutSection,
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutStack,
} from "../settings-layout";

const INSTRUCTIONS_FILE = "AGENTS.md";

type ProjectClient = Pick<OpenworkServerClient, "baseUrl" | "getProjectInstructions" | "saveProjectInstructions">;
type ProjectConnection = { client: ProjectClient; workspaceId: string };
type SavedInstructions = { content: string; updatedAt: number | null; claude: boolean };
type InstructionsSource = {
  part: string;
  file?: string;
  load: () => Promise<SavedInstructions>;
  save: (text: string, updatedAt: number | null) => Promise<SavedInstructions>;
};

export type ProjectSettingsViewProps = {
  name: string;
  folder?: string;
  groupId?: string;
  sharing: "project" | "chats" | null;
  client: OpenworkServerClient | null;
  cloudClient?: ProjectClient;
  workspaceId: string | null;
  modelLabel: string;
  modelLocked?: boolean;
  onRename?: (name: string) => Promise<void>;
  onReveal?: () => void;
  onChangeModel: () => void;
  onOpenSkills: () => void;
  onOpenConnections: () => void;
};

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : t("app.unknown_error");
}

function projectQueryKey({ client, workspaceId }: ProjectConnection, part: string) {
  return ["openwork-server", client.baseUrl, workspaceId, "project-settings", part];
}

function Row({ section, title, description, children }: {
  section: "name" | "folder" | "model" | "skills" | "connections";
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <LayoutSectionItem>
      <LayoutSectionItemHeader className="min-h-8 items-center">
        <PublicPart path="settings.project.row.heading" value={{ section, label: title }}>
          {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
        </PublicPart>
        {description ? <LayoutSectionItemDescription className="min-w-0 truncate">{description}</LayoutSectionItemDescription> : null}
        {children ? <LayoutSectionItemHeaderActions className="self-center">{children}</LayoutSectionItemHeaderActions> : null}
      </LayoutSectionItemHeader>
    </LayoutSectionItem>
  );
}

function ProjectName({ name, onRename }: { name: string; onRename: (name: string) => Promise<void> }) {
  const [saved, setSaved] = useState(name);
  const [draft, setDraft] = useState(name);
  if (saved !== name) {
    setSaved(name);
    setDraft(name);
  }
  const rename = useMutation({
    mutationFn: onRename,
    onError: (error) => {
      setDraft(name);
      toast.error(t("project_settings.rename_failed"), { description: errorMessage(error) });
    },
  });
  const save = () => {
    const next = draft.trim();
    if (next && next !== name) rename.mutate(next);
    else setDraft(name);
  };
  return (
    <Row section="name" title={t("recent.name")}>
      <PublicPart path="settings.project.name" value={{ disabled: rename.isPending }}>
        <Input
          className="w-64 max-w-full"
          aria-label={t("projects.name")}
          value={draft}
          disabled={rename.isPending}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setDraft(name);
          }}
        />
      </PublicPart>
    </Row>
  );
}

function folderInstructions({ client, workspaceId }: { client: OpenworkServerClient; workspaceId: string }): InstructionsSource {
  return {
    part: "instructions",
    file: INSTRUCTIONS_FILE,
    load: async () => {
      try {
        const { content, updatedAt } = await client.readWorkspaceFile(workspaceId, INSTRUCTIONS_FILE, { fileScope: "workspace" });
        return { content, updatedAt, claude: false };
      } catch (error) {
        if (!(error instanceof OpenworkServerError) || error.code !== "file_not_found") throw error;
        const claude = await client.statWorkspaceFile(workspaceId, "CLAUDE.md");
        return { content: "", updatedAt: null, claude: claude.exists };
      }
    },
    save: async (content, baseUpdatedAt) => {
      if (baseUpdatedAt === null && (await client.statWorkspaceFile(workspaceId, INSTRUCTIONS_FILE)).exists) {
        throw new OpenworkServerError(409, "conflict", t("project_settings.instructions_conflict"));
      }
      const { updatedAt } = await client.writeWorkspaceFile(workspaceId, { path: INSTRUCTIONS_FILE, content, baseUpdatedAt, fileScope: "workspace" });
      return { content, updatedAt, claude: false };
    },
  };
}

function savedInstructions({ client, workspaceId }: ProjectConnection, groupId: string): InstructionsSource {
  return {
    part: `instructions:${groupId}`,
    load: async () => ({ ...await client.getProjectInstructions(workspaceId, groupId), claude: false }),
    save: async (content, baseUpdatedAt) => ({ ...await client.saveProjectInstructions(workspaceId, groupId, { content, baseUpdatedAt }), claude: false }),
  };
}

function ProjectInstructions({ connection, source }: { connection: ProjectConnection; source: InstructionsSource }) {
  const queryClient = useQueryClient();
  const queryKey = projectQueryKey(connection, source.part);
  const [draft, setDraft] = useState<{ text: string; updatedAt: number | null } | null>(null);
  const saved = useQuery({
    queryKey,
    queryFn: source.load,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const save = useMutation({
    mutationFn: ({ text, updatedAt }: { text: string; updatedAt: number | null }) => source.save(text, updatedAt),
    onSuccess: (next, { text }) => {
      queryClient.setQueryData(queryKey, next);
      setDraft((current) => current && current.text !== text ? { ...current, updatedAt: next.updatedAt } : null);
    },
  });
  const loadLatest = async () => {
    setDraft(null);
    save.reset();
    await saved.refetch();
  };
  const conflict = (save.error instanceof OpenworkServerError && save.error.code === "conflict")
    || (save.error instanceof DenApiError && save.error.status === 409);
  const changed = draft !== null && draft.text !== saved.data?.content;
  const saveDisabled = !changed || save.isPending;
  const current = saved.data;

  return (
    <LayoutSection>
      <LayoutSectionItem>
        <LayoutSectionItemHeader className="min-h-8 items-center">
          <PublicPart path="settings.project.instructions.heading" value={{ label: t("project_settings.instructions") }}>
            {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
          </PublicPart>
          {source.file ? <LayoutSectionItemDescription className="font-mono text-xs">{source.file}</LayoutSectionItemDescription> : null}
          <LayoutSectionItemHeaderActions className="self-center">
            <PublicPart path="settings.project.instructions.save" value={{ disabled: saveDisabled }}>
              <Button size="sm" disabled={saveDisabled} onClick={() => { if (draft) save.mutate(draft); }}>
                {t("common.save")}
              </Button>
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        {current ? (
          <PublicPart path="settings.project.instructions.editor" value={{ placeholder: t("project_settings.instructions_placeholder") }}>
            {({ placeholder }) => (
              <Textarea
                className="max-h-96 min-h-40 overflow-y-auto"
                aria-label={t("project_settings.instructions")}
                placeholder={placeholder}
                value={draft?.text ?? current.content}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  const { updatedAt } = current;
                  setDraft((edited) => ({ text, updatedAt: edited ? edited.updatedAt : updatedAt }));
                }}
              />
            )}
          </PublicPart>
        ) : saved.isError ? <SettingsNotice tone="error">
          {t("project_settings.instructions_failed")}{" "}
          <PublicPart path="settings.project.instructions.retry" value={{ label: t("common.retry") }}>
            {({ label }) => <Button variant="link" size="sm" className="h-auto px-1" onClick={() => void saved.refetch()}>{label}</Button>}
          </PublicPart>
        </SettingsNotice> : <Skeleton className="h-40 w-full" />}
        {saved.data?.claude ? <PublicPart path="settings.project.instructions.warning" value={{}}>
          <SettingsNotice>{t("project_settings.claude_md")}</SettingsNotice>
        </PublicPart> : null}
        {save.isError ? <PublicPart path="settings.project.instructions.error" value={{ conflict }}>
          <SettingsNotice tone="error">
            {conflict ? t("project_settings.instructions_conflict") : errorMessage(save.error)}
            {conflict ? <>{" "}<PublicPart path="settings.project.instructions.reload" value={{}}>
              <Button variant="link" size="sm" className="h-auto px-1" onClick={() => void loadLatest()}>{t("project_settings.load_latest")}</Button>
            </PublicPart></> : null}
          </SettingsNotice>
        </PublicPart> : null}
      </LayoutSectionItem>
    </LayoutSection>
  );
}

function ProjectItems({ title, connection, part, load, onOpen }: {
  title: string;
  connection: ProjectConnection;
  part: "skills" | "connections";
  load: () => Promise<string[]>;
  onOpen: () => void;
}) {
  const names = useQuery({ queryKey: projectQueryKey(connection, part), queryFn: load, retry: false, staleTime: 0, refetchOnMount: "always" });
  return (
    <Row section={part} title={title} description={names.data ? names.data.join(", ") || t("project_settings.none")
      : names.isError ? t("project_settings.items_failed") : null}>
      <PublicPart path="settings.project.manage" value={{ section: part, label: t("project_settings.manage"), invoke: onOpen }}>
        {({ label, invoke }) => <Button variant="outline" size="sm" aria-label={`${label}: ${title}`} onClick={invoke}>{label}</Button>}
      </PublicPart>
    </Row>
  );
}

export function ProjectSettingsView(props: ProjectSettingsViewProps) {
  const { client, workspaceId } = props;
  const folder = client && workspaceId ? { client, workspaceId } : null;
  const connection = props.cloudClient && workspaceId ? { client: props.cloudClient, workspaceId } : folder;
  const source = props.groupId && connection ? savedInstructions(connection, props.groupId) : folder ? folderInstructions(folder) : null;
  const sharingNotice = props.sharing ? <PublicPart path="settings.project.sharing" value={{ scope: props.sharing }}>
    <SettingsNotice>
      {props.sharing === "project" ? t("project_settings.shared_project") : t("project_settings.shared_chats")}
    </SettingsNotice>
  </PublicPart> : null;
  return (
    <LayoutStack>
      {props.onRename || props.folder ? <LayoutSection>
        {props.onRename ? <ProjectName name={props.name} onRename={props.onRename} /> : null}
        {props.folder ? <Row section="folder" title={t("project_settings.folder")} description={<span className="font-mono text-xs" title={props.folder}>{props.folder}</span>}>
          {props.onReveal ? <PublicPart path="settings.project.folder.reveal" value={{
            label: isWindowsPlatform() ? t("workspace_list.reveal_explorer") : isMacPlatform() ? t("workspace_list.reveal_finder") : t("workspace_list.reveal_file_manager"),
          }}>
            {({ label }) => <Button variant="outline" size="sm" onClick={props.onReveal}>{label}</Button>}
          </PublicPart> : null}
        </Row> : null}
      </LayoutSection> : null}
      {props.groupId ? null : sharingNotice}
      {connection ? <>
        {source ? <ProjectInstructions key={`${connection.client.baseUrl}:${connection.workspaceId}:${props.groupId ?? ""}`} connection={connection}
          source={source} /> : null}
        <LayoutSection>
          <Row section="model" title={t("project_settings.default_model")}>
            <PublicPart path="settings.project.model" value={{}}>
              <Button variant="outline" size="sm" className="max-w-64" disabled={props.modelLocked} aria-label={`${t("project_settings.default_model")}: ${props.modelLabel}`} onClick={props.onChangeModel}>
                <span className="truncate">{props.modelLabel}</span>
              </Button>
              {props.modelLocked && <span className="text-xs text-muted-foreground">Everyone’s starting model is locked. Your setting stays saved.</span>}
            </PublicPart>
          </Row>
        </LayoutSection>
        {props.groupId ? sharingNotice : null}
        {folder ? <LayoutSection>
          <ProjectItems title={t("settings.tab_skills")} connection={connection} part="skills" onOpen={props.onOpenSkills}
            load={async () => (await folder.client.listSkills(folder.workspaceId)).items.filter((item) => item.scope === "project").map((item) => item.name)} />
          <ProjectItems title={t("project_settings.connections")} connection={connection} part="connections" onOpen={props.onOpenConnections}
            load={async () => (await folder.client.listMcp(folder.workspaceId)).items
              .filter((item) => item.source !== "config.global" && item.name !== "openwork-cloud").map((item) => item.name)} />
        </LayoutSection> : null}
      </> : <PublicPart path="settings.project.disconnected" value={{}}>
        <SettingsNotice>{t("context_panel.server_disconnected")}</SettingsNotice>
      </PublicPart>}
    </LayoutStack>
  );
}
