import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Table2 } from "lucide-react";
import type { AnswerTableProps } from "@/components/chat/message-list-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import { dashboardRoute } from "@/react-app/shell/workspace-routes";
import { matchingTracker, trackerFromMarkdown, type TrackerTable } from "./local-trackers";
import { storeTracker, useLocalTrackerScope, useLocalTrackers } from "./use-local-trackers";

export function TrackerFromAnswer({ workspaceId, origin, markdown }: AnswerTableProps) {
  const scope = useLocalTrackerScope(workspaceId);
  const table = useMemo(() => trackerFromMarkdown(markdown), [markdown]);
  return scope && table ? <AnswerTrackerAction key={scope} scope={scope} workspaceId={workspaceId} origin={origin} table={table} /> : null;
}

const actionStyle = "gap-1.5 rounded-lg px-2.5 text-xs md:ml-2";

function AnswerTrackerAction({ scope, workspaceId, origin, table }: {
  scope: string;
  workspaceId: string;
  origin: string;
  table: TrackerTable;
}) {
  const [error, setError] = useState(false);
  const local = useLocalTrackers(scope);
  const saved = matchingTracker(local.trackers, origin, table);
  if (saved) return <Link
    className={buttonVariants({ variant: "outline", size: "sm", className: actionStyle })}
    to={`${dashboardRoute()}?tracker=${encodeURIComponent(saved.id)}`}
    title="Saved on this device only"
  ><Table2 aria-hidden="true" strokeWidth={1.5} />Open tracker</Link>;
  return <div className="flex flex-wrap items-center gap-2">
    <Button variant="outline" size="sm" className={actionStyle} title="Save a copy on this device only" onClick={() => {
      try {
        storeTracker(scope, workspaceId, origin, table);
        setError(false);
      } catch { setError(true); }
    }}><Table2 aria-hidden="true" strokeWidth={1.5} />Make tracker</Button>
    {error ? <span role="alert" className="text-xs text-destructive">Couldn’t save the tracker on this device. Try again.</span> : null}
  </div>;
}
