import { useState } from "react";
import { ChevronRight, Folder, Layers, Settings } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { projectHistory } from "../sidebar/chat-projects";
import { sessionActivityAt } from "../sidebar/session-activity";
import { formatSessionRelativeTime, type SessionListItem } from "../sidebar/utils";

export type ProjectDetails = {
  name: string;
  folder?: string;
  chats: ReturnType<typeof projectHistory>;
  archived?: SessionListItem[];
  open: (id: string) => void;
  restore?: (id: string) => void;
  openSettings?: () => void;
};

export function ProjectInfo({ project }: { project: ProjectDetails }) {
  const connected = Boolean(project.folder);
  const heading = (
    <PublicPart path="projects.info.heading" value={{ connected, Icon: connected ? Folder : Layers }}>
      {({ Icon }) => (
        <h2 className="flex min-w-0 items-center gap-3 text-xl font-medium tracking-tight text-foreground">
          <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          <PublicPart path="projects.info.name" value={{ connected }}>
            {() => <span className="truncate" title={project.name}>{project.name}</span>}
          </PublicPart>
          {project.openSettings ? (
            <PublicPart path="projects.info.settings" value={{ label: t("project_settings.title"), Icon: Settings }}>
              {({ label, Icon }) => (
                <Button variant="ghost" size="icon-sm" className="ms-auto shrink-0 text-muted-foreground"
                  aria-label={label} title={label} onClick={project.openSettings}><Icon aria-hidden /></Button>
              )}
            </PublicPart>
          ) : null}
        </h2>
      )}
    </PublicPart>
  );
  const status = (
    <PublicPart path="projects.info.status" value={{ connected, label: t(connected ? "projects.folder_connected" : "projects.chats_only") }}>
      {({ label }) => (
        <p className="mt-1 truncate ps-8 text-xs text-muted-foreground" title={project.folder}>{label}</p>
      )}
    </PublicPart>
  );
  return (
    <PublicPart path="projects.info" value={{ connected, slots: { heading, status } }}>
      {({ slots }) => <>{slots.heading}{slots.status}</>}
    </PublicPart>
  );
}

function ProjectArchivedChats({ project }: { project: ProjectDetails }) {
  const [limit, setLimit] = useState(50);
  const { archived = [], restore } = project;
  return (
    <Collapsible data-project-archive className="mt-4">
      <PublicPart path="projects.history.archive" value={{ label: t("recent.archived"), Icon: ChevronRight, count: archived.length }}>
        {({ label, Icon }) => (
          <CollapsibleTrigger className="group/archive flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
            {label}
            <Icon aria-hidden="true" className="size-3.5 transition-transform group-data-panel-open/archive:rotate-90 motion-reduce:transition-none" />
          </CollapsibleTrigger>
        )}
      </PublicPart>
      <CollapsibleContent>
        <ul className="mt-2">
          {archived.slice(0, limit).map(chat => {
            const title = getDisplaySessionTitle(chat.title);
            return <li key={chat.id} className="flex items-center gap-1 border-t border-border/60 py-0.5">
              <PublicPart path="projects.history.archive.chat" value={{ invoke: () => project.open(chat.id) }}>
                {({ invoke }) => (
                  <Button variant="ghost" className="h-11 min-w-0 flex-1 justify-start rounded-md px-1 text-sm font-normal" onClick={invoke}>
                    <span className="min-w-0 truncate" title={title}>{title}</span>
                  </Button>
                )}
              </PublicPart>
              {restore && (
                <PublicPart path="projects.history.archive.restore" value={{ label: t("session_management.restore_session") }}>
                  {({ label }) => (
                    <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" onClick={() => restore(chat.id)}
                      aria-label={label + ": " + title}>{label}</Button>
                  )}
                </PublicPart>
              )}
            </li>;
          })}
        </ul>
        {archived.length > limit && (
          <PublicPart path="projects.history.archive.more" value={{ label: t("text_activity.show_more"), invoke: () => setLimit(limit + 50) }}>
            {({ label, invoke }) => <Button variant="ghost" size="sm" onClick={invoke}>{label}</Button>}
          </PublicPart>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ProjectChatList({ project }: { project: ProjectDetails }) {
  const count = project.chats.length;
  const row = (chat: SessionListItem, side = false) => {
    const title = getDisplaySessionTitle(chat.title);
    return (
      <PublicPart path="projects.history.chat" value={{ side, invoke: () => project.open(chat.id) }}>
        {({ invoke }) => (
          <Button variant="ghost" className={cn("w-full justify-start gap-3 rounded-md px-1 font-normal", side ? "h-9 text-[13px] text-muted-foreground" : "h-11 text-sm")}
            onClick={invoke}>
            {side && <span className="sr-only">{t("session_tree.side_chat")}: </span>}
            <PublicPart path="projects.history.chat.name" value={{ side }}>
              {() => <span className="min-w-0 truncate" title={title}>{title}</span>}
            </PublicPart>
            <PublicPart path="projects.history.chat.timestamp" value={{ side }}>
              <span className="ms-auto shrink-0 text-xs tabular-nums text-muted-foreground">{formatSessionRelativeTime(sessionActivityAt(chat))}</span>
            </PublicPart>
          </Button>
        )}
      </PublicPart>
    );
  };
  const heading = (
    <PublicPart path="projects.history.heading" value={{ label: t("projects.chats"), count }}>
      {({ label }) => <h3 className="mb-2 text-xs font-medium text-muted-foreground">{label}</h3>}
    </PublicPart>
  );
  const list = count ? (
    <PublicPart path="projects.history.list" value={{ count }}>
      {() => <ul>
        {project.chats.map(({ chat, children }) => (
          <li key={chat.id} className="border-t border-border/60 py-0.5">
            {row(chat)}
            {children.length > 0 && <ul className="ms-3 mb-2 border-s border-border ps-3">
              {children.map(child => <li key={child.id}>{row(child, true)}</li>)}
            </ul>}
          </li>
        ))}
      </ul>}
    </PublicPart>
  ) : (
    <PublicPart path="projects.history.empty" value={{ label: t("projects.empty") }}>
      {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
    </PublicPart>
  );
  return (
    <section data-project-history className="min-w-0 max-lg:shrink-0">
      <PublicPart path="projects.history" value={{ count, slots: { heading, list } }}>
        {({ slots }) => <>{slots.heading}{slots.list}</>}
      </PublicPart>
      {project.archived?.length ? <ProjectArchivedChats project={project} /> : null}
    </section>
  );
}
