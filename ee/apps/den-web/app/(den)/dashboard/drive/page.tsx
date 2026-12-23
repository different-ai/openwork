"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { AppWindow, ArrowUpRight, ChevronRight, Download, FileText, Folder, FolderPlus, Globe, HardDrive, MessagesSquare, RefreshCw, Trash2, Upload, UserRound } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useDeferredValue, useRef, useState } from "react";
import { DenButton } from "../../_components/ui/button";
import { DASHBOARD_PAGE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenPageHeader } from "../../_components/ui/page-header";
import { DenUsageMeter } from "../../_components/ui/usage-meter";
import { getMyComputersRoute, orgFeatureEnabled } from "../../_lib/den-org";
import { ConfirmDialog, ItemPanel, ItemRow, ItemRowsSkeleton, ItemSection } from "../_components/item-list";
import { workbotEntryHref } from "../_lib/workbot-entry";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { consentText, driveClient, formatBytes, type DriveItem } from "./files";
import { ArtifactPreview } from "./artifact-preview";
import { WorkspacePicker } from "./workspace-picker";

const icons = { file: FileText, folder: Folder, artifact: AppWindow, workbot: MessagesSquare, agent: UserRound, workspace: Globe };
const rank = (item: DriveItem) => item.kind === "folder" ? 0 : item.kind === "file" ? 2 : 1;
function destination(item: DriveItem, orgId: string) {
  switch (item.kind) {
    case "artifact": return "/artifact?" + new URLSearchParams({ id: item.resourceId ?? "", org: orgId });
    default: return undefined;
  }
}

export default function DrivePage() {
  const { orgContext } = useOrgDashboard();
  if (!orgContext) return <ItemRowsSkeleton label="Opening My Drive" />;
  if (!orgFeatureEnabled(orgContext, "personalDrives") || !orgContext.capabilities.personalDrive) {
    return <DenNotice tone="neutral" message="My Drive is off. An administrator can enable it in organization settings." />;
  }
  const key = orgContext.organization.id + "/" + orgContext.currentMember.id;
  return <Browser key={key} scope={key} orgId={orgContext.organization.id} />;
}

function Browser({ scope, orgId }: { scope: string; orgId: string }) {
  const [folder, setFolder] = useState("");
  const [managed, setManaged] = useState<DriveItem | null>(null);
  const requested = useSearchParams().get("request");
  const [search, setSearch] = useState("");
  const filter = useDeferredValue(search.trim());
  const [newName, setNewName] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ item: DriveItem; source?: File } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const newFolderButton = useRef<HTMLSpanElement>(null);
  const api = driveClient(orgId);
  const query = useInfiniteQuery({
    queryKey: ["personal-drive", scope, folder, filter],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) => api.list(folder, signal, pageParam, filter),
    getNextPageParam: last => last.nextCursor ?? undefined,
    refetchOnWindowFocus: "always",
    refetchInterval: state => state.state.data?.pages.some(page => page.items.some(item => item.sync === "saving")) ? 5000 : 30_000,
    retry: false,
    gcTime: 0,
  });
  const drive = query.data?.pages[0];
  const approvals = drive?.approvals.filter(item => !requested || item.id === requested) ?? [];
  const loaded = query.data?.pages.flatMap(page => page.items) ?? [];
  const items = loaded.slice()
    .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, undefined, { numeric: true }));
  const parts = folder ? folder.split("/") : [];

  function open(path: string) {
    setFolder(path);
    setSearch("");
    setNewName(null);
    setNotice("");
    setError("");
  }

  async function run(operation: () => Promise<unknown>, message = "") {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      setNotice(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t save the change. Try again.");
    } finally {
      setProgress("");
      await query.refetch();
      setBusy(false);
    }
  }

  function send(selection: FileList | null) {
    if (!selection?.length || !drive || busy || confirm) return;
    const files = Array.from(selection);
    const source = files[0];
    const current = loaded.find(item => item.kind === "file" && item.title === source.name.normalize("NFC"));
    if (files.length === 1 && current) {
      setConfirm({ item: current, source });
      return;
    }
    void run(async () => {
      let saved = 0;
      const failures: string[] = [];
      for (const [index, file] of files.entries()) {
        if (!input.current) break;
        setProgress(files.length === 1 ? "Uploading " + file.name : `Uploading ${index + 1} of ${files.length} files…`);
        try {
          await api.upload(folder, file, drive);
          saved++;
        } catch (cause) {
          if (files.length === 1) throw cause;
          failures.push(file.name + ". " + (cause instanceof Error ? cause.message : "Upload failed."));
        }
      }
      if (failures.length) {
        const remaining = failures.length > 1 ? ` ${failures.length - 1} more failed.` : "";
        throw new Error(`Uploaded ${saved} of ${files.length} files. Couldn’t upload ${failures[0]}${remaining}`);
      }
      setSearch("");
    }, files.length === 1 ? "Uploaded " + source.name : `Uploaded ${files.length} files.`);
  }

  function dismissFolder() {
    setNewName(null);
    newFolderButton.current?.querySelector("button")?.focus();
  }

  if (managed) {
    const close = () => { setManaged(null); void query.refetch(); };
    const href = destination(managed, orgId);
    if (href) return <ArtifactPreview scope={scope} orgId={orgId} folder={managed} href={href} close={close} />;
    return <SavedFiles scope={scope} orgId={orgId} folder={managed} close={close} />;
  }

  return (
    <div className={DASHBOARD_PAGE_CLASS + " grid gap-5"} data-testid="my-drive"
      onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        if (Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
          setError("Drop files here. Use New folder to create a folder.");
          return;
        }
        send(event.dataTransfer.files);
      }}>
      <DenPageHeader size="compact" className="max-sm:flex-col max-sm:gap-3 max-sm:[&>div]:ml-0" title="My Drive" action={
        <div className="flex items-center gap-2">
          <DenButton size="sm" variant="ghost" aria-label="Refresh My Drive" icon={RefreshCw} disabled={busy || query.isFetching} onClick={() => void query.refetch()} />
          <span ref={newFolderButton}><DenButton size="sm" variant="secondary" icon={FolderPlus} disabled={!drive || busy} onClick={() => setNewName("")}>New folder</DenButton></span>
          <DenButton size="sm" icon={Upload} disabled={!drive || busy} onClick={() => input.current?.click()}>Upload</DenButton>
          <input ref={input} type="file" multiple hidden aria-label="Upload file" onChange={event => { send(event.target.files); event.target.value = ""; }} />
        </div>
      } />
      {requested && drive && !approvals.length && !notice ? <DenNotice tone="neutral" presentation="inline" message="This request is no longer pending in this organization." /> : null}
      {approvals.length ? <ItemSection variant="rule" title="Chat requests">
        {approvals.map(request => <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--den-list-line)] py-3">
          <div className="min-w-0 flex-1 basis-60 text-[13px]">
            <div className="wrap-anywhere font-medium">{consentText(request)}</div>
            <div className="text-[12px] text-[var(--dls-text-secondary)]">Request {request.id.slice(0, 8)} · Expires at {new Date(request.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</div>
          </div>
          <div className="flex gap-2">
            <DenButton size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => api.decide(request.id, false), "Request declined.")}>Decline</DenButton>
            <DenButton size="sm" disabled={busy} onClick={() => void run(() => api.decide(request.id, true), "Allowed once. Return to the chat to continue.")}>Allow once</DenButton>
          </div>
        </div>)}
      </ItemSection> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Folder path" className="flex min-w-0 flex-wrap items-center gap-1 text-[13px]">
          <DenButton variant="plain" size="inline" disabled={busy} icon={HardDrive} onClick={() => open("")}>My Drive</DenButton>
          {parts.map((name, index) => <span key={index} className="flex min-w-0 items-center gap-1">
            <ChevronRight size={14} className="text-[var(--dls-text-secondary)]" />
            <DenButton variant="plain" size="inline" onClick={() => open(parts.slice(0, index + 1).join("/"))} disabled={busy}><span className="max-w-40 truncate">{name}</span></DenButton>
          </span>)}
        </nav>
        <DenInput aria-label="Find in this folder" type="search" maxLength={255} placeholder="Find in this folder" value={search} onChange={e => setSearch(e.target.value)} className="!h-8 !w-48 !px-3 !text-[13px]" />
      </div>
      {newName !== null ? <form className="flex items-center gap-2" onSubmit={e => {
        e.preventDefault();
        if (newName.includes("/")) { setError("Use a folder name without slashes."); return; }
        void run(async () => { await api.mkdir([...parts, newName].join("/")); dismissFolder(); }, "Folder created.");
      }}>
        <DenInput autoFocus aria-label="Folder name" placeholder="Folder name" required value={newName} disabled={busy} onChange={e => setNewName(e.target.value)}
          onKeyDown={e => { if (e.key === "Escape") dismissFolder(); }} className="!h-9 !px-3 !text-[13px]" />
        <DenButton type="button" size="sm" variant="ghost" onClick={dismissFolder} disabled={busy}>Cancel</DenButton>
        <DenButton type="submit" size="sm" disabled={busy || !newName.trim()}>Create folder</DenButton>
      </form> : null}
      {error || query.error ? <DenNotice presentation="inline" tone="error" message={error || query.error?.message} action={
        <DenButton variant="secondary" size="sm" onClick={() => { setError(""); void query.refetch(); }}>Refresh</DenButton>
      } /> : null}
      {progress ? <div role="status" className="wrap-anywhere text-[13px] text-[var(--dls-text-secondary)]">{progress}</div> : null}
      {notice && !error ? <DenNotice tone="success" presentation="inline" message={notice} /> : null}
      {query.isPending ? <ItemRowsSkeleton label="Opening folder" rows={4} /> : null}
      {drive && !items.length ? <div className="grid justify-items-center gap-3 py-12 text-[13px] text-[var(--dls-text-secondary)]">
        <Folder size={28} strokeWidth={1.5} />
        <span>{search ? "No matching files" : "This folder is empty. Drop a file here or choose Upload."}</span>
      </div> : null}
      {items.length ? <ItemPanel>
        {items.map(item => {
          const Icon = icons[item.kind];
          const href = destination(item, orgId);
          const packageItem = item.path === null;
          const label = item.sync === "retrying" ? "Backup delayed. Check available storage." : item.sync ? "Saving to Drive" : item.preview;
          return <ItemRow key={item.id} testId={"drive-" + item.kind} logo={<Icon size={18} strokeWidth={1.5} />}
            title={<DenButton size="inline" variant="plain" disabled={busy}
              onClick={() => packageItem ? setManaged(item) : item.kind === "folder" ? open(item.path ?? "") : void run(() => api.download(item))}>
              <span className="max-w-60 truncate">{item.title}</span>
            </DenButton>} description={packageItem ? label : undefined} wrapDescription
            status={item.kind !== "folder" ? formatBytes(item.sizeBytes) : undefined} statusOnNarrow
            action={packageItem ? (href ? <DenButton variant="ghost" size="sm" icon={ArrowUpRight} aria-label={"Open " + item.title} href={href} /> : <DenButton variant="ghost" size="sm" icon={ChevronRight} aria-label={"Open " + item.title} onClick={() => setManaged(item)} />) : <div className="flex gap-1">
              {item.kind === "file" ? <DenButton size="sm" variant="ghost" icon={Download} disabled={busy} aria-label={"Download " + item.title} onClick={() => void run(() => api.download(item))} /> : null}
              <DenButton size="sm" variant="ghost" icon={Trash2} disabled={busy} aria-label={"Delete " + item.title} onClick={() => setConfirm({ item })} />
            </div>} />;
        })}
      </ItemPanel> : null}
      {query.hasNextPage ? <DenButton size="sm" variant="secondary" disabled={busy || query.isFetching} onClick={() => void query.fetchNextPage()}>Show more</DenButton> : null}
      {drive ? <DenUsageMeter className="max-w-sm" label="Storage" used={Math.ceil(40 * (drive.usedBytes + drive.reservedBytes) / drive.quotaBytes)} total={40}
        readout={formatBytes(drive.usedBytes) + " of " + formatBytes(drive.quotaBytes)}
        caption={drive.reservedBytes ? formatBytes(drive.reservedBytes) + " reserved for transfers" : undefined} /> : null}
      <ConfirmDialog destructive confirm={confirm && {
        title: (confirm.source ? "Replace " : "Delete ") + confirm.item.title + "?",
        description: "The current version will be permanently removed.", action: confirm.source ? "Replace file" : "Delete",
      }} onClose={() => setConfirm(null)} onConfirm={async () => {
        if (!confirm || !drive) return;
        if (confirm.source) await api.upload(folder, confirm.source, drive, confirm.item.id);
        else await api.remove(confirm.item.id);
        setConfirm(null);
        setError("");
        setNotice("");
        await query.refetch();
      }} />
    </div>
  );
}

function SavedFiles({ scope, orgId, folder, close }: { scope: string; orgId: string; folder: DriveItem; close: () => void }) {
  const api = driveClient(orgId);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [picking, setPicking] = useState(false);
  const [removing, setRemoving] = useState<DriveItem | null>(null);
  const workspace = folder.kind === "workspace" && folder.resourceId !== "cloud-chats";
  const query = useInfiniteQuery({
    queryKey: ["drive-assets", scope, folder.id],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) => api.assets(folder.id, signal, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
    retry: false,
    gcTime: 0,
  });
  const items = query.data?.pages.flatMap(page => page.items) ?? [];
  async function download(item: DriveItem) {
    setBusy(item.id);
    setError("");
    try { await api.download(item, folder.id); }
    catch { setError("This file is unavailable. Refresh the folder and try again."); }
    finally { setBusy(""); }
  }
  const Icon = icons[folder.kind];
  return <div className={DASHBOARD_PAGE_CLASS + " grid gap-5"}>
    <nav aria-label="Folder path" className="flex items-center gap-2 text-[13px]">
      <DenButton variant="plain" size="inline" icon={HardDrive} onClick={close}>My Drive</DenButton>
      <ChevronRight size={14} />
      <Icon size={16} /><span className="truncate">{folder.title}</span>
    </nav>
    {workspace && picking ? <WorkspacePicker folderId={folder.id} scope={scope} api={api}
      close={() => { setPicking(false); void query.refetch(); }} /> : <>
    <DenPageHeader size="compact" className="max-sm:flex-col max-sm:gap-3 max-sm:[&>div]:ml-0" title="Saved files" action={
      <div className="flex items-center gap-2">
        <DenButton size="sm" variant="ghost" aria-label="Refresh files" icon={RefreshCw} disabled={query.isFetching} onClick={() => void query.refetch()} />
        {workspace ? <DenButton size="sm" icon={Globe} onClick={() => setPicking(true)}>Add from workspace</DenButton> : null}
        {folder.kind === "workbot" ? <DenButton size="sm" href={workbotEntryHref(orgId)} icon={MessagesSquare}>Open Workbot</DenButton> : null}
        {folder.kind !== "workspace" ? <DenButton size="sm" variant="secondary" href={getMyComputersRoute()}>My Computers</DenButton> : null}
      </div>
    } />
    {error || query.error ? <DenNotice tone="error" presentation="inline" message={error || query.error?.message} /> : null}
    {query.isPending ? <ItemRowsSkeleton label="Reading saved files" rows={3} /> : null}
    {query.isSuccess && !items.length ? <DenNotice tone="neutral" presentation="inline" message="No saved files yet." /> : null}
    {items.length ? <ItemPanel>
      {items.map(item => <ItemRow key={item.id} logo={<FileText size={18} strokeWidth={1.5} />}
        title={item.title} description={new Date(item.updatedAt).toLocaleString()} status={formatBytes(item.sizeBytes)} statusOnNarrow
        action={<div className="flex gap-1">
          <DenButton variant="ghost" size="sm" disabled={!!busy} loading={busy === item.id}
            aria-label={"Download " + item.title} icon={Download} onClick={() => void download(item)} />
          {workspace ? <DenButton variant="ghost" size="sm" disabled={!!busy} icon={Trash2}
            aria-label={"Remove copy of " + item.title} onClick={() => setRemoving(item)} /> : null}
        </div>} />)}
    </ItemPanel> : null}
    {query.hasNextPage ? <DenButton size="sm" variant="secondary" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>Show more</DenButton> : null}
    <ConfirmDialog destructive confirm={removing && {
      title: "Remove " + removing.title + " from My Drive?", description: "The original file will stay in your workspace.", action: "Remove copy",
    }} onClose={() => setRemoving(null)} onConfirm={async () => {
      if (!removing) return;
      await api.removeCopy(folder.id, removing.id);
      setRemoving(null);
      await query.refetch();
    }} />
    </>}
  </div>;
}
