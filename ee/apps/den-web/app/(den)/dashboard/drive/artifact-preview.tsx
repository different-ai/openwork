"use client";

import { useQuery } from "@tanstack/react-query";
import { AppWindow, ArrowUpRight, ChevronRight, Database, HardDrive, RefreshCw } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import { DASHBOARD_PAGE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenNotice } from "../../_components/ui/notice";
import { DenPageHeader } from "../../_components/ui/page-header";
import { ItemPanel, ItemRow, ItemRowsSkeleton, ItemSection } from "../_components/item-list";
import { WorkflowMarkdownPreview } from "../_components/workflow-artifact-result";
import { driveClient, formatBytes, type DriveItem } from "./files";

export function ArtifactPreview({ scope, orgId, folder, href, close }: {
  scope: string; orgId: string; folder: DriveItem; href: string; close: () => void;
}) {
  const query = useQuery({
    queryKey: ["drive-artifact", scope, folder.id],
    queryFn: ({ signal }) => driveClient(orgId).artifact(folder.id, signal),
    retry: false,
    refetchInterval: state => state.state.data?.sync ? 5000 : false,
    gcTime: 0,
  });
  const preview = query.data;
  const stamp = preview?.savedAt ? "Saved " + new Date(preview.savedAt).toLocaleString() : undefined;
  return <div className={DASHBOARD_PAGE_CLASS + " grid gap-5"}>
    <nav aria-label="Folder path" className="flex min-w-0 items-center gap-2 text-[13px]">
      <DenButton variant="plain" size="inline" icon={HardDrive} onClick={close}>My Drive</DenButton>
      <ChevronRight size={14} />
      <AppWindow size={16} /><span>Artifact</span>
    </nav>
    <DenPageHeader size="compact" title={preview?.title ?? folder.title}
      description={preview?.description && preview.description !== preview.text ? preview.description : undefined}
      className="max-sm:flex-col max-sm:gap-3 max-sm:[&>div]:ml-0"
      action={<div className="flex items-center gap-2">
        <DenButton size="sm" variant="ghost" icon={RefreshCw} aria-label="Refresh preview" disabled={query.isFetching} onClick={() => void query.refetch()} />
        <DenButton size="sm" href={href} icon={ArrowUpRight}>Open artifact</DenButton>
      </div>} />
    {query.error ? <DenNotice tone="error" presentation="inline" message={query.error.message} /> : null}
    {query.isPending ? <ItemRowsSkeleton label="Opening artifact" rows={3} /> : null}
    {preview && !query.error ? <>
      <ItemSection variant="rule" title="Preview">
        <div className="min-w-0 overflow-auto py-3 wrap-anywhere"><WorkflowMarkdownPreview markdown={preview.text} /></div>
      </ItemSection>
      {preview.sync ? <DenNotice presentation="inline" tone="neutral" message={preview.sync === "retrying"
        ? "The latest changes haven’t reached My Drive yet. Check the available storage. OpenWork will try again."
        : "Saving changes to My Drive…"} /> : null}
      <ItemSection title="Storage" meta={stamp}>
        <ItemPanel>
          <ItemRow logo={<AppWindow size={18} strokeWidth={1.5} />} title="App" status={formatBytes(preview.appBytes)} statusOnNarrow />
          {preview.collections.length || preview.databaseBytes ? <ItemRow logo={<Database size={18} strokeWidth={1.5} />}
            title="Database" description={preview.collections.join(", ")} wrapDescription
            status={formatBytes(preview.databaseBytes)} statusOnNarrow /> : null}
        </ItemPanel>
      </ItemSection>
    </> : null}
  </div>;
}
