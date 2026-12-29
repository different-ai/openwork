import * as React from "react";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { moveSessionInOrder } from "./session-order";

export const SESSION_DRAG_TYPE = "application/x-openwork-session-id";

export type DraggedSession = { id: string; workspaceId: string; section?: string };
const SessionDragContext = React.createContext<{
  session: DraggedSession | null;
  setSession: (session: DraggedSession | null) => void;
}>({ session: null, setSession: () => {} });

export type SessionReorderMove = { sourceId: string; targetId: string; after: boolean };

const SessionReorderContext = React.createContext<{
  sessionIds: Set<string>;
  orderIds: string[];
  onReorder: (ids: string[], move: SessionReorderMove) => void;
} | null>(null);

export function SessionDragScope({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<DraggedSession | null>(null);
  return <SessionDragContext.Provider value={{ session, setSession }}>{children}</SessionDragContext.Provider>;
}

export const useDraggedSession = () => React.useContext(SessionDragContext);

export type SessionSection = {
  key: string;
  contains: (session: DraggedSession) => boolean;
  remove: (session: DraggedSession) => void;
};

export const SessionSectionContext = React.createContext<SessionSection | null>(null);

export function useSessionSection(id: string, workspaceId: string) {
  const section = React.useContext(SessionSectionContext);
  return section?.contains({ id, workspaceId }) ? section : null;
}

export function SessionDropZone({ accepts, onDropSession, className, ...props }: Omit<React.ComponentProps<"div">, "onDrop" | "onDragEnter" | "onDragOver" | "onDragLeave"> & {
  accepts: (session: DraggedSession) => boolean;
  onDropSession: (session: DraggedSession) => void;
}) {
  const drag = useDraggedSession();
  const [over, setOver] = React.useState<DraggedSession | null>(null);
  const session = drag.session && accepts(drag.session) ? drag.session : null;
  const dragOver = session !== null && over === session;
  const allowDrop = (event: React.DragEvent) => {
    if (!session || !event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) return;
    event.preventDefault();
    setOver(session);
  };

  return (
    <PublicPart path="sidebar.session.dropZone" value={{ accepting: session !== null, dragOver }}>
      <div
        {...props}
        className={cn("rounded transition-colors", dragOver && "bg-accent/40 ring-1 ring-accent/60", className)}
        data-session-drop-target={dragOver ? "true" : undefined}
        onDragEnter={allowDrop}
        onDragOver={allowDrop}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(null);
        }}
        onDrop={(event) => {
          setOver(null);
          if (!session || event.dataTransfer.getData(SESSION_DRAG_TYPE) !== session.id) return;
          event.preventDefault();
          event.stopPropagation();
          onDropSession(session);
          drag.setSession(null);
        }}
      />
    </PublicPart>
  );
}

export function SessionReorderList({ sessionIds, orderIds, onReorder, children }: {
  sessionIds: string[];
  orderIds: string[];
  onReorder: (ids: string[], move: SessionReorderMove) => void;
  children: React.ReactNode;
}) {
  const ids = React.useMemo(() => new Set(sessionIds), [sessionIds]);
  return (
    <SessionReorderContext.Provider value={{ sessionIds: ids, orderIds, onReorder }}>
      <div className="flex flex-col gap-0.5">{children}</div>
    </SessionReorderContext.Provider>
  );
}

export function useSessionReorderTarget(id: string, workspaceId: string, enabled: boolean) {
  const drag = useDraggedSession();
  const list = React.useContext(SessionReorderContext);
  const section = useSessionSection(id, workspaceId)?.key;
  const ownsDrag = React.useRef(false);
  const [dropPosition, setDropPosition] = React.useState<"before" | "after" | null>(null);
  const accepts = enabled && drag.session && drag.session.id !== id
    && list?.sessionIds.has(drag.session.id) && list.sessionIds.has(id);

  React.useEffect(() => {
    if (!drag.session) setDropPosition(null);
  }, [drag.session]);

  React.useEffect(() => () => {
    if (ownsDrag.current) drag.setSession(null);
  }, [drag.setSession]);

  return {
    dropPosition: accepts ? dropPosition : null,
    isDragging: drag.session?.id === id && drag.session.workspaceId === workspaceId,
    dragProps: {
      draggable: true,
      onDragStart: (event: React.DragEvent) => {
        ownsDrag.current = true;
        event.dataTransfer.setData(SESSION_DRAG_TYPE, id);
        event.dataTransfer.effectAllowed = "move";
        drag.setSession({ id, workspaceId, section });
      },
      onDragEnd: () => {
        ownsDrag.current = false;
        drag.setSession(null);
        setDropPosition(null);
      },
      onDragOver: (event: React.DragEvent) => {
        if (!accepts || !event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        const bounds = event.currentTarget.getBoundingClientRect();
        setDropPosition(event.clientY < bounds.top + bounds.height / 2 ? "before" : "after");
      },
      onDragLeave: (event: React.DragEvent) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropPosition(null);
      },
      onDrop: (event: React.DragEvent) => {
        setDropPosition(null);
        if (!accepts || !list || !drag.session || event.dataTransfer.getData(SESSION_DRAG_TYPE) !== drag.session.id) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= bounds.top + bounds.height / 2;
        list.onReorder(moveSessionInOrder(list.orderIds, drag.session.id, id, after), { sourceId: drag.session.id, targetId: id, after });
        drag.setSession(null);
      },
    },
  };
}
