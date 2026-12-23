"use client";

import { useQuery } from "@tanstack/react-query";
import { FileText, RefreshCw } from "lucide-react";
import { useState } from "react";
import { DenButton } from "../../_components/ui/button";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenPageHeader } from "../../_components/ui/page-header";
import { ConfirmDialog, ItemPanel, ItemRow, ItemRowsSkeleton } from "../_components/item-list";
import { formatBytes, type driveClient, type WorkspaceFile } from "./files";

export function WorkspacePicker({ api, folderId, scope, close }: {
  api: ReturnType<typeof driveClient>; folderId: string; scope: string; close: () => void;
}) {
  const [search, setSearch] = useState("");
  const [count, setCount] = useState(30);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [replacing, setReplacing] = useState<WorkspaceFile | null>(null);
  const query = useQuery({
    queryKey: ["drive-workspace", scope, folderId],
    queryFn: ({ signal }) => api.workspace(folderId, signal),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const items = query.data?.items.filter(item => item.path.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? [];
  async function save(item: WorkspaceFile) {
    if (!query.data || busy) return;
    setBusy(item.path);
    setError("");
    try {
      await api.saveCopy(folderId, query.data.workspaceId, item);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t save the file. Refresh and try again.");
    } finally {
      setReplacing(null);
      setBusy("");
    }
  }

  return <>
    <DenPageHeader size="compact" title="Add from workspace" description="Choose a file up to 32 MiB. Future changes stay in your workspace until you save another copy."
      className="max-sm:flex-col max-sm:gap-3 max-sm:[&>div]:ml-0"
      action={<div className="flex gap-2">
        <DenButton size="sm" variant="ghost" icon={RefreshCw} aria-label="Refresh workspace"
          disabled={query.isFetching || !!busy} onClick={() => { setError(""); void query.refetch(); }} />
        <DenButton size="sm" variant="secondary" disabled={!!busy} onClick={close}>Cancel</DenButton>
      </div>} />
    {error || query.error ? <DenNotice tone="error" presentation="inline" message={error || query.error?.message} /> : null}
    {query.isPending ? <ItemRowsSkeleton label="Opening workspace" rows={3} /> : null}
    {query.data?.incomplete ? <DenNotice tone="neutral" presentation="inline" message="Some directories couldn’t be listed or the workspace has more than 10,000 files." /> : null}
    {query.data?.items.length ? <DenInput type="search" aria-label="Find a workspace file" placeholder="Find a workspace file"
      className="!h-9 !px-3 !text-[13px]" value={search} onChange={event => { setSearch(event.target.value); setCount(30); }} /> : null}
    {query.isSuccess && !items.length ? <DenNotice tone="neutral" presentation="inline" message={search ? "No matching files." : "No files to add."} /> : null}
    {items.length ? <ItemPanel>
      {items.slice(0, count).map(item => <ItemRow key={item.path} logo={<FileText size={18} strokeWidth={1.5} />}
        title={item.path} status={formatBytes(item.size)} statusOnNarrow
        action={<DenButton size="sm" variant="secondary" disabled={!!busy || query.isFetching || item.size > 32 * 1024 ** 2}
          loading={busy === item.path} onClick={() => item.expectedVersion ? setReplacing(item) : void save(item)}>
          {item.expectedVersion ? "Replace copy" : "Save copy"}
        </DenButton>} />)}
    </ItemPanel> : null}
    {items.length > count ? <DenButton size="sm" variant="secondary" onClick={() => setCount(count + 30)}>Show more</DenButton> : null}
    <ConfirmDialog destructive confirm={replacing && {
      title: "Replace " + replacing.path + "?", description: "The current copy in My Drive will be permanently removed.", action: "Replace copy",
    }} onClose={() => setReplacing(null)} onConfirm={async () => { if (replacing) await save(replacing); }} />
  </>;
}
