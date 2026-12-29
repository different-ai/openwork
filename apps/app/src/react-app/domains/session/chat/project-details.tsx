import { Folder, Layers } from "lucide-react";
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
  open: (id: string) => void;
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
    </section>
  );
}
