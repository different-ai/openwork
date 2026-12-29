/** @jsxImportSource react */
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import { isMacPlatform, isWindowsPlatform } from "@/app/utils";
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

type ProjectConnection = { client: OpenworkServerClient; workspaceId: string };

export type ProjectSettingsViewProps = {
  name: string;
  folder?: string;
  sharing: "project" | "chats" | null;
  client: OpenworkServerClient | null;
  workspaceId: string | null;
  modelLabel: string;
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

function Row({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <LayoutSectionItem>
      <LayoutSectionItemHeader className="min-h-8 items-center">
        <LayoutSectionItemTitle>{title}</LayoutSectionItemTitle>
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
    <Row title={t("recent.name")}>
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
    </Row>
  );
}

function ProjectInstructions({ connection }: { connection: ProjectConnection }) {
  const { client, workspaceId } = connection;
  const queryClient = useQueryClient();
  const queryKey = projectQueryKey(connection, "instructions");
  const [draft, setDraft] = useState<{ text: string; updatedAt: number | null } | null>(null);
  const file = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        const { content, updatedAt } = await client.readWorkspaceFile(workspaceId, INSTRUCTIONS_FILE, { fileScope: "workspace" });
        return { content, updatedAt, claude: false };
      } catch (error) {
        if (!(error instanceof OpenworkServerError) || error.code !== "file_not_found") throw error;
        const claude = await client.statWorkspaceFile(workspaceId, "CLAUDE.md");
        return { content: "", updatedAt: null, claude: claude.exists };
      }
    },
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const save = useMutation({
    mutationFn: async ({ text, updatedAt }: { text: string; updatedAt: number | null }) => {
      if (updatedAt === null && (await client.statWorkspaceFile(workspaceId, INSTRUCTIONS_FILE)).exists) {
        throw new OpenworkServerError(409, "conflict", t("project_settings.instructions_conflict"));
      }
      return client.writeWorkspaceFile(workspaceId, { path: INSTRUCTIONS_FILE, content: text, baseUpdatedAt: updatedAt, fileScope: "workspace" });
    },
    onSuccess: ({ updatedAt }, { text }) => {
      queryClient.setQueryData(queryKey, { content: text, updatedAt, claude: false });
      setDraft((current) => current && current.text !== text ? { ...current, updatedAt } : null);
    },
  });
  const loadLatest = async () => {
    setDraft(null);
    save.reset();
    await file.refetch();
  };
  const conflict = save.error instanceof OpenworkServerError && save.error.code === "conflict";
  const changed = draft !== null && draft.text !== file.data?.content;

  return (
    <LayoutSection>
      <LayoutSectionItem>
        <LayoutSectionItemHeader className="min-h-8 items-center">
          <LayoutSectionItemTitle>{t("project_settings.instructions")}</LayoutSectionItemTitle>
          <LayoutSectionItemDescription className="font-mono text-xs">{INSTRUCTIONS_FILE}</LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions className="self-center">
            <Button size="sm" disabled={!changed || save.isPending} onClick={() => { if (draft) save.mutate(draft); }}>
              {t("common.save")}
            </Button>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        {file.data ? <Textarea
          className="max-h-96 min-h-40 overflow-y-auto"
          aria-label={t("project_settings.instructions")}
          placeholder={t("project_settings.instructions_placeholder")}
          value={draft?.text ?? file.data.content}
          onChange={(event) => {
            const text = event.currentTarget.value;
            const { updatedAt } = file.data;
            setDraft((current) => ({ text, updatedAt: current ? current.updatedAt : updatedAt }));
          }}
        /> : file.isError ? <SettingsNotice tone="error">
          {t("project_settings.instructions_failed")} <Button variant="link" size="sm" className="h-auto px-1" onClick={() => void file.refetch()}>{t("common.retry")}</Button>
        </SettingsNotice> : <Skeleton className="h-40 w-full" />}
        {file.data?.claude ? <SettingsNotice>{t("project_settings.claude_md")}</SettingsNotice> : null}
        {save.isError ? <SettingsNotice tone="error">
          {conflict ? t("project_settings.instructions_conflict") : errorMessage(save.error)}
          {conflict ? <> <Button variant="link" size="sm" className="h-auto px-1" onClick={() => void loadLatest()}>{t("project_settings.load_latest")}</Button></> : null}
        </SettingsNotice> : null}
      </LayoutSectionItem>
    </LayoutSection>
  );
}

function ProjectItems({ title, connection, part, load, onOpen }: {
  title: string;
  connection: ProjectConnection;
  part: string;
  load: () => Promise<string[]>;
  onOpen: () => void;
}) {
  const names = useQuery({ queryKey: projectQueryKey(connection, part), queryFn: load, retry: false, staleTime: 0, refetchOnMount: "always" });
  return (
    <Row title={title} description={names.data ? names.data.join(", ") || t("project_settings.none")
      : names.isError ? t("project_settings.items_failed") : null}>
      <Button variant="outline" size="sm" aria-label={`${t("project_settings.manage")}: ${title}`} onClick={onOpen}>{t("project_settings.manage")}</Button>
    </Row>
  );
}

export function ProjectSettingsView(props: ProjectSettingsViewProps) {
  const { client, workspaceId } = props;
  const connection = client && workspaceId ? { client, workspaceId } : null;
  return (
    <LayoutStack>
      {props.onRename || props.folder ? <LayoutSection>
        {props.onRename ? <ProjectName name={props.name} onRename={props.onRename} /> : null}
        {props.folder ? <Row title={t("project_settings.folder")} description={<span className="font-mono text-xs" title={props.folder}>{props.folder}</span>}>
          {props.onReveal ? <Button variant="outline" size="sm" onClick={props.onReveal}>{isWindowsPlatform() ? t("workspace_list.reveal_explorer") : isMacPlatform() ? t("workspace_list.reveal_finder") : t("workspace_list.reveal_file_manager")}</Button> : null}
        </Row> : null}
      </LayoutSection> : null}
      {props.sharing ? <SettingsNotice>
        {props.sharing === "project" ? t("project_settings.shared_project") : t("project_settings.shared_chats")}
      </SettingsNotice> : null}
      {connection ? <>
        <ProjectInstructions key={`${connection.client.baseUrl}:${connection.workspaceId}`} connection={connection} />
        <LayoutSection>
          <Row title={t("project_settings.default_model")}>
            <Button variant="outline" size="sm" className="max-w-64" aria-label={`${t("project_settings.default_model")}: ${props.modelLabel}`} onClick={props.onChangeModel}>
              <span className="truncate">{props.modelLabel}</span>
            </Button>
          </Row>
          <ProjectItems title={t("settings.tab_skills")} connection={connection} part="skills" onOpen={props.onOpenSkills}
            load={async () => (await connection.client.listSkills(connection.workspaceId)).items.filter((item) => item.scope === "project").map((item) => item.name)} />
          <ProjectItems title={t("project_settings.connections")} connection={connection} part="connections" onOpen={props.onOpenConnections}
            load={async () => (await connection.client.listMcp(connection.workspaceId)).items
              .filter((item) => item.source !== "config.global" && item.name !== "openwork-cloud").map((item) => item.name)} />
        </LayoutSection>
      </> : <SettingsNotice>{t("context_panel.server_disconnected")}</SettingsNotice>}
    </LayoutStack>
  );
}
