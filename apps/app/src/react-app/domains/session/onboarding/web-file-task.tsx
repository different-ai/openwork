import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { availableWebWorkspace, isWebChatComputer, type CloudChatBinding, type CloudChatComputers } from "@openwork/types/den/remote-sessions";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { currentWebAccount, type WebSetupActions } from "@/react-app/kernel/web-setup-context";
import { pendingCheckout } from "@/react-app/kernel/web-chat-handoff";
import { UsageLimitCard } from "@/react-app/design-system/usage-limit-card";
import { cloudComputerDirectory } from "../chat/cloud-computer-preference";
import { cloudChatBindingKey, useCloudChatBinding } from "../remote-threads/cloud-chat-computer-picker";
import { StartWebComputer } from "./web-setup-checkout";

type Computer = CloudChatComputers["computers"][number];
const tools = new Set(["read", "write", "edit", "glob", "grep", "bash", "shell"]);

export function waitingFileRequest(messages: readonly UIMessage[]) {
  const index = messages.findLastIndex(message => message.role === "user");
  if (index === -1) return null;
  const request = messages[index];
  const last = messages.slice(index + 1).flatMap(message => message.role === "assistant" ? message.parts : [])
    .findLast(part => part.type === "dynamic-tool");
  return last && tools.has(last.toolName) && last.state === "output-error"
    && /^(?:Error:\s*)?No computer selected for this chat\.$/i.test(last.errorText.trim()) ? request.id : null;
}

export type ContinueFileTask = (messageId: string, revision: string, current: () => boolean) => Promise<boolean>;

export function sameComputer(before: Computer, now: Computer) {
  return now.online && !now.startsWhenNeeded && now.id === before.id && now.label === before.label
    && now.folder === before.folder && now.kind === before.kind;
}

export function WebFileTask({ account, sessionId, messageId, resume }: {
  account: WebSetupActions; sessionId: string; messageId: string; resume: ContinueFileTask;
}) {
  const { org, scope, client } = account;
  const panel = useRef<HTMLDivElement>(null);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<"mine" | "cloud" | "skip" | null>(null);
  const [notice, setNotice] = useState("");
  const cache = useQueryClient();
  const binding = useCloudChatBinding({ org, scope, client, sessionId });
  const directory = useQuery(cloudComputerDirectory(client, org, scope));
  const details = useQuery({
    queryKey: ["den", "web-setup", scope], queryFn: ({ signal }) => client.getChatSetup(org, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: "always",
  });
  const currentChat = () => document.visibilityState === "visible" && currentWebAccount(account) && account.sessionId === sessionId;
  const current = () => Boolean(panel.current?.isConnected && !panel.current.closest("[inert],[aria-hidden=true]") && currentChat());
  const verified = !directory.isError && !binding.isError && !!binding.data && !!directory.data;
  const computers = verified ? directory.data?.computers ?? [] : [];
  const own = computers.filter(row => row.kind === "member_machine");
  const hosted = computers.filter(row => isWebChatComputer(row.id));
  const info = details.isError ? null : details.data;
  const canStart = !!info?.canStartComputer && info.hasComputer;
  const canBuy = !pendingCheckout(scope) && info?.offers.some(item => item.product === "web");
  const reload = () => {
    setNotice("");
    void binding.refetch();
    void directory.refetch();
    void details.refetch();
  };
  const choose = (target: typeof choice) => {
    if (locked.current) return;
    setChoice(target);
    if (target !== "skip") reload();
  };
  const run = async (target: Computer, expected: CloudChatBinding) => {
    if (locked.current || !current() || !info?.canResumeFiles) return;
    locked.current = true;
    setBusy(true);
    setNotice("");
    const key = cloudChatBindingKey(org, scope, sessionId);
    try {
      const [latest, selected, listing] = await Promise.all([
        client.getCloudChatRuns(org, sessionId), client.getCloudChatBinding(org, sessionId), client.listCloudChatComputers(org),
      ]);
      const turn = latest.runs[0];
      if (!current() || latest.conversation.nativeSessionId !== sessionId || turn?.messageId !== messageId
        || turn.status !== "completed" || turn.computerId !== null || expected.revision !== selected.revision
        || expected.computerId !== selected.computerId || !listing.computers.some(row => sameComputer(target, row))) {
        setNotice("The chat or computer changed. Review your request and check again.");
        return;
      }
      const saved = selected.computerId === target.id && selected.folder === target.folder ? selected
        : await client.setCloudChatBinding(org, sessionId, { computerId: target.id, revision: selected.revision });
      if (!current() || saved.computerId !== target.id || saved.folder !== target.folder || !saved.revision) {
        setNotice("Check the computer selected in this chat before continuing.");
        return;
      }
      await cache.cancelQueries({ queryKey: key, exact: true });
      if (!current()) return;
      cache.setQueryData(key, saved);
      const continued = await resume(messageId, saved.revision, currentChat);
      if (!continued) setNotice("Review the latest message before trying again.");
    } catch {
      setNotice("Couldn’t confirm the request. Check this chat and the selected computer.");
    } finally {
      locked.current = false;
      setBusy(false);
      void cache.invalidateQueries({ queryKey: key, exact: true });
    }
  };
  if (choice === "skip" || !info?.canResumeFiles) return null;
  const use = (computer: Computer) => <PublicPart key={computer.id} path="session.webSetup.continueOn" value={{ label: computer.label }}>
    {({ label }) => <Button type="button" className="h-11 max-w-full" size="sm" variant="outline" disabled={busy || !computer.online}
      onClick={() => binding.data && void run(computer, binding.data)}>
      <span className="truncate">{computer.online ? `Continue on ${label}` : `${label} is offline`}</span>
    </Button>}
  </PublicPart>;
  return <PublicPart path="session.webSetup.fileTask" value={{}}>
    <div ref={panel} className="mx-2 max-h-[40dvh] overflow-y-auto">
      <UsageLimitCard testId="computer-needed" kind="computer" title="This task needs a computer" reset={null} saved={false} actions={<>
        {choice === "mine" ? <>
          {own.map(use)}
          <PublicPart path="session.webSetup.fileDesktop" value={{}}>
            <Button type="button" variant="ghost" className="h-11" size="sm" disabled={busy} onClick={() => account.open("desktop")}>Get the desktop app</Button>
          </PublicPart>
        </> : choice === "cloud" && canStart && verified && hosted.length <= 1 && !notice ? (
          <StartWebComputer account={account} close={() => choose(null)} task={{
            target: hosted[0]?.id ?? null, current, resume: async computer => { if (binding.data) await run(computer, binding.data); },
          }} />
        ) : !choice && <>
          <PublicPart path="session.webSetup.useOwn" value={{}}>
            <Button type="button" className="h-11" size="sm" variant="outline" disabled={busy} onClick={() => choose("mine")}>Use my own</Button>
          </PublicPart>
          {canStart && hosted.length === 1 && availableWebWorkspace(hosted[0]) && !hosted[0].startsWhenNeeded
            ? use(hosted[0]) : (canBuy || canStart) && <PublicPart path="session.webSetup.fileCloud" value={{}}>
              <Button type="button" variant="ghost" size="sm" className="h-11" disabled={busy}
                onClick={() => canStart ? choose("cloud") : account.open("computer")}>Cloud computer</Button>
            </PublicPart>}
        </>}
        {(notice || choice === "mine" || directory.isError || binding.isError || details.isError) && <PublicPart path="session.webSetup.fileRefresh" value={{}}>
          <Button type="button" size="sm" variant="ghost" className="h-11" disabled={busy} onClick={reload}>Check again</Button>
        </PublicPart>}
        {(!choice || choice === "mine" || !canStart || !verified || hosted.length > 1 || notice) && <PublicPart path="session.webSetup.fileSkip" value={{}}>
          <Button type="button" size="sm" variant="ghost" className="h-11" disabled={busy} onClick={() => choose(choice ? null : "skip")}>{choice ? "Other options" : "Skip"}</Button>
        </PublicPart>}
      </>}>
        {notice ? <p className="text-xs">{notice}</p> : choice === "mine" && !own.length && verified
          ? <p className="text-xs text-muted-foreground">On your computer, open OpenWork → Settings → Devices. Turn on computer sharing, allow Cloud chats and share a folder.</p>
          : choice && (!verified || hosted.length > 1 && choice === "cloud")
            ? <p className="text-xs text-muted-foreground">Check which computers are available in this chat.</p> : null}
      </UsageLimitCard>
    </div>
  </PublicPart>;
}
