"use client";

import { PublicPart } from "@openwork/ui/modules";
import { useInfiniteQuery } from "@tanstack/react-query";
import { FileText, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { DenButton } from "../../_components/ui/button";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenPageHeader } from "../../_components/ui/page-header";
import { ConfirmDialog, ItemPanel, ItemRow, ItemRowsSkeleton } from "../_components/item-list";
import { formatBytes, type driveClient, type WorkspaceFile } from "./files";

export function WorkspacePicker({ api, folderId, scope, close, onSaved }: {
  api: ReturnType<typeof driveClient>; folderId: string; scope: string; close: () => void; onSaved: () => Promise<void>;
}) {
  const searchForm = useId();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [replacing, setReplacing] = useState<WorkspaceFile | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["drive-workspace", scope, folderId, filter],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) => api.workspace(folderId, signal, filter, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const first = query.data?.pages[0];
  const items = query.data?.pages.flatMap(page => page.items) ?? [];
  async function save(item: WorkspaceFile) {
    if (!first || busy) return;
    setBusy(item.path);
    setError("");
    try {
      await api.saveCopy(folderId, first.workspaceId, item);
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t save the file. Refresh and try again.");
    } finally {
      setReplacing(null);
      setBusy("");
    }
  }

  return <>
    <PublicPart path="dashboard.drive.workspace.heading" value={{ title: "Add from workspace" }}>
      {({ title }) => (
        <DenPageHeader size="compact" title={title} description="Choose a file up to 32 MiB. Future changes stay in your workspace until you save another copy."
          className="max-sm:flex-col max-sm:gap-3 max-sm:[&>div]:ml-0"
          action={<div className="flex gap-2">
            <PublicPart path="dashboard.drive.workspace.refresh" value={{ disabled: query.isFetching || !!busy, label: "Refresh workspace" }}>
              {({ label }) => (
                <DenButton size="sm" variant="ghost" icon={RefreshCw} aria-label={label}
                  disabled={query.isFetching || !!busy} onClick={() => { setError(""); void query.refetch(); }} />
              )}
            </PublicPart>
            <PublicPart path="dashboard.drive.workspace.cancel" value={{ disabled: !!busy, label: "Cancel" }}>
              {({ label }) => <DenButton size="sm" variant="secondary" disabled={!!busy} onClick={close}>{label}</DenButton>}
            </PublicPart>
          </div>} />
      )}
    </PublicPart>
    {error || query.error ? <PublicPart path="dashboard.drive.workspace.error" value={{}}>
      <DenNotice tone="error" presentation="inline" message={error || query.error?.message} />
    </PublicPart> : null}
    {query.isPending ? <PublicPart path="dashboard.drive.workspace.loading" value={{}}>
      <ItemRowsSkeleton label="Opening workspace" rows={3} />
    </PublicPart> : null}
    {first?.incomplete ? <PublicPart path="dashboard.drive.workspace.incomplete" value={{}}>
      <DenNotice tone="neutral" presentation="inline" message="Some directories couldn’t be listed or the workspace has more than 10,000 files." />
    </PublicPart> : null}
    {first || search || filter ? <PublicPart path="dashboard.drive.workspace.search" value={{}}>
      <div className="flex items-center gap-2">
        <PublicPart path="dashboard.drive.workspace.search.input" value={{ disabled: !!busy, placeholder: "Find a workspace file" }}>
          {({ placeholder }) => (
            <DenInput form={searchForm} type="search" aria-label="Find a workspace file" placeholder={placeholder} maxLength={255}
              className="!h-9 !px-3 !text-[13px]" value={search} disabled={!!busy}
              onChange={event => { setSearch(event.target.value); if (!event.target.value) setFilter(""); }} />
          )}
        </PublicPart>
        <PublicPart path="dashboard.drive.workspace.search.submit" value={{ disabled: !!busy, label: "Search" }}>
          {({ label }) => (
            <form id={searchForm} onSubmit={event => {
              event.preventDefault();
              setFilter(search.trim());
            }}>
              <DenButton size="sm" type="submit" variant="secondary" disabled={!!busy}>{label}</DenButton>
            </form>
          )}
        </PublicPart>
      </div>
    </PublicPart> : null}
    {query.isSuccess && !items.length ? <PublicPart path="dashboard.drive.workspace.empty" value={{}}>
      <DenNotice tone="neutral" presentation="inline" message={filter ? "No matching files." : "No files to add."} />
    </PublicPart> : null}
    {items.length ? <PublicPart path="dashboard.drive.workspace.list" value={{}}>
      <ItemPanel>
        {items.map(item => <PublicPart key={item.path} path="dashboard.drive.workspace.list.row" value={{}}>
          <ItemRow logo={<FileText size={18} strokeWidth={1.5} />}
            title={item.path} status={formatBytes(item.size)} statusOnNarrow
            action={<PublicPart path="dashboard.drive.workspace.list.row.save" value={{}}>
              <DenButton size="sm" variant="secondary" disabled={!!busy || query.isFetching || item.size > 32 * 1024 ** 2}
                loading={busy === item.path} onClick={() => item.expectedVersion ? setReplacing(item) : void save(item)}>
                {item.expectedVersion ? "Replace copy" : "Save copy"}
              </DenButton>
            </PublicPart>} />
        </PublicPart>)}
      </ItemPanel>
    </PublicPart> : null}
    {query.hasNextPage ? <PublicPart path="dashboard.drive.workspace.more" value={{ disabled: query.isFetching || !!busy, label: "Show more" }}>
      {({ label }) => <DenButton size="sm" variant="secondary" disabled={query.isFetching || !!busy} onClick={() => void query.fetchNextPage()}>{label}</DenButton>}
    </PublicPart> : null}
    <PublicPart path="dashboard.drive.workspace.replace" value={{}}>
      <ConfirmDialog destructive confirm={replacing && {
        title: "Replace " + replacing.path + "?", description: "The current copy in My Drive will be permanently removed.", action: "Replace copy",
      }} onClose={() => setReplacing(null)} onConfirm={async () => { if (replacing) await save(replacing); }} />
    </PublicPart>
  </>;
}
