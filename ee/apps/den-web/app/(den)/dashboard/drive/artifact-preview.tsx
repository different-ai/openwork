"use client";

import { PublicPart } from "@openwork/ui/modules";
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
    <PublicPart path="dashboard.drive.artifact.breadcrumbs" value={{}}>
      <nav aria-label="Folder path" className="flex min-w-0 items-center gap-2 text-[13px]">
        <PublicPart path="dashboard.drive.artifact.breadcrumbs.home" value={{ label: "My Drive" }}>
          {({ label }) => <DenButton variant="plain" size="inline" icon={HardDrive} onClick={close}>{label}</DenButton>}
        </PublicPart>
        <ChevronRight size={14} />
        <AppWindow size={16} /><span>Artifact</span>
      </nav>
    </PublicPart>
    <PublicPart path="dashboard.drive.artifact.heading" value={{}}>
      <DenPageHeader size="compact" title={preview?.title ?? folder.title}
        description={preview?.description && preview.description !== preview.text ? preview.description : undefined}
        className="max-sm:flex-col max-sm:gap-3 max-sm:[&>div]:ml-0"
        action={<div className="flex items-center gap-2">
          <PublicPart path="dashboard.drive.artifact.refresh" value={{ disabled: query.isFetching, label: "Refresh preview" }}>
            {({ label }) => <DenButton size="sm" variant="ghost" icon={RefreshCw} aria-label={label} disabled={query.isFetching} onClick={() => void query.refetch()} />}
          </PublicPart>
          <PublicPart path="dashboard.drive.artifact.open" value={{ label: "Open artifact" }}>
            {({ label }) => <DenButton size="sm" href={href} icon={ArrowUpRight}>{label}</DenButton>}
          </PublicPart>
        </div>} />
    </PublicPart>
    {query.error ? <PublicPart path="dashboard.drive.artifact.error" value={{}}>
      <DenNotice tone="error" presentation="inline" message={query.error.message} />
    </PublicPart> : null}
    {query.isPending ? <PublicPart path="dashboard.drive.artifact.loading" value={{}}>
      <ItemRowsSkeleton label="Opening artifact" rows={3} />
    </PublicPart> : null}
    {preview && !query.error ? <>
      <PublicPart path="dashboard.drive.artifact.preview" value={{ title: "Preview" }}>
        {({ title }) => (
          <ItemSection variant="rule" title={title}>
            <div className="min-w-0 overflow-auto py-3 wrap-anywhere"><WorkflowMarkdownPreview markdown={preview.text} /></div>
          </ItemSection>
        )}
      </PublicPart>
      {preview.sync ? <PublicPart path="dashboard.drive.artifact.sync" value={{}}>
        <DenNotice presentation="inline" tone="neutral" message={preview.sync === "retrying"
          ? "The latest changes haven’t reached My Drive yet. Check the available storage. OpenWork will try again."
          : "Saving changes to My Drive…"} />
      </PublicPart> : null}
      <PublicPart path="dashboard.drive.artifact.storage" value={{ title: "Storage" }}>
        {({ title }) => (
          <ItemSection title={title} meta={stamp}>
            <ItemPanel>
              <PublicPart path="dashboard.drive.artifact.storage.app" value={{ title: "App" }}>
                {({ title }) => <ItemRow logo={<AppWindow size={18} strokeWidth={1.5} />} title={title} status={formatBytes(preview.appBytes)} statusOnNarrow />}
              </PublicPart>
              {preview.collections.length || preview.databaseBytes ? <PublicPart path="dashboard.drive.artifact.storage.database" value={{ title: "Database" }}>
                {({ title }) => (
                  <ItemRow logo={<Database size={18} strokeWidth={1.5} />}
                    title={title} description={preview.collections.join(", ")} wrapDescription
                    status={formatBytes(preview.databaseBytes)} statusOnNarrow />
                )}
              </PublicPart> : null}
            </ItemPanel>
          </ItemSection>
        )}
      </PublicPart>
    </> : null}
  </div>;
}
