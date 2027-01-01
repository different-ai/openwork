import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronDown, ChevronRight } from "lucide-react";
import { z } from "zod";
import type { ActivationState } from "@openwork/types/den/activation";
import type { RemoteDevice } from "@openwork/types/den/remote-devices";
import { readWebHandoff, writeWebHandoff } from "@/react-app/kernel/web-chat-handoff";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useActivation } from "../domains/cloud/activation/use-activation";
import { WebTexture } from "../domains/session/onboarding/web-chat-welcome";
import { WebApps } from "../domains/session/onboarding/web-setup-apps";
import { StartWebComputer, useWebCheckout, WebPurchase, WebReceipt } from "../domains/session/onboarding/web-setup-checkout";
import { currentWebAccount, monthlyPrice, WebSetupContext, type WebAccount, type WebSetupDetails, type WebSetupPage } from "../kernel/web-setup-context";
import { DesktopStep, WebInvitations } from "../domains/session/onboarding/web-setup-people";

type Step = "answer" | "connect" | "invite" | "download";
const savedPage = z.object({
  page: z.enum(["setup", "apps", "computer", "models", "desktop"]),
  step: z.enum(["answer", "connect", "invite", "download", "none"]).nullable(),
  chat: z.string().nullable(),
});
const names = { answer: "Get your first answer", connect: "Connect an app", invite: "Invite your team", download: "Get the desktop app" };
export function desktopSignedIn(devices?: RemoteDevice[]) {
  return devices?.some(row => row.kind === "desktop" && row.source === "desktop_app" && row.access === "mine"
    && row.disconnectedAt === null && row.lastSeenAt !== null) ?? false;
}

export function webProgress(state: ActivationState | null, info: WebSetupDetails | undefined, desktop: boolean) {
  const complete = (id: string) => state?.steps.some(step => step.id === id && step.done) ?? false;
  const steps: Step[] = ["answer", "connect", ...(info?.invitations ? ["invite" as const] : []), "download"];
  const done = { answer: complete("first_response"), connect: complete("connector"), invite: complete("invite_teammate"), download: desktop };
  const count = steps.filter(id => done[id]).length;
  return { steps, done, count, next: steps.find(id => !done[id]) };
}

export function WebSetup({ account, chat, newChat, library, children }: {
  account: WebAccount | null; chat: string | null; newChat: () => void; library: () => void; children: ReactNode;
}) {
  if (!account) return children;
  return <PublicPart path="session.webSetup.host" value={{}}>
    <MemberSetup key={account.scope} account={account} chat={chat} newChat={newChat} library={library}>{children}</MemberSetup>
  </PublicPart>;
}

function MemberSetup({ account, chat, newChat, library, children }: {
  account: WebAccount; chat: string | null; newChat: () => void; library: () => void; children: ReactNode;
}) {
  const { org, client, scope } = account;
  const key = `page:${scope}`;
  const [saved, setSaved] = useState(() => readWebHandoff(key, savedPage));
  const page = saved?.chat === chat ? saved.page : null;
  const choice = saved?.chat === chat ? saved.step : null;
  const select = useCallback((page: WebSetupPage | null, step: Step | "none" | null) => {
    if (!currentWebAccount(account)) return;
    const value = page ? { page, step, chat } : null;
    setSaved(value);
    writeWebHandoff(key, value);
  }, [account, chat, key]);
  const { state, hidden, hide, refetch } = useActivation();
  const answered = state?.steps.some(step => step.id === "first_response" && step.done) ?? false;
  const details = useQuery({
    queryKey: ["den", "web-setup", scope], queryFn: ({ signal }) => client.getChatSetup(org, signal),
    enabled: !!page, retry: false, gcTime: 0, refetchOnWindowFocus: "always",
  });
  const devices = useQuery({
    queryKey: ["den", "cloud-computer-setup", org, scope], queryFn: () => client.listRemoteDevices(org),
    enabled: !!page, retry: false, gcTime: 0, refetchOnWindowFocus: "always",
  });
  const refresh = useCallback(() => {
    void refetch();
    void details.refetch();
    void devices.refetch();
  }, [refetch, details.refetch, devices.refetch]);
  const open = useCallback((target: WebSetupPage) => {
    if (!currentWebAccount(account)) return;
    select(target, target === "apps" ? "connect" : target === "desktop" ? "download"
      : readWebHandoff(`connect:${scope}`, z.string()) ? "connect" : null);
    void refetch();
  }, [account, refetch, scope, select]);
  const openReceipt = useCallback(() => open("setup"), [open]);
  const checkout = useWebCheckout(account, chat, refresh, openReceipt);
  const close = () => {
    if (checkout.busy && checkout.result?.state === "starting") return;
    select(null, null);
    checkout.dismiss();
  };
  const info = details.isError ? undefined : details.data;
  const desktop = desktopSignedIn(devices.data);
  const { steps, count, done, next } = webProgress(state, info, desktop);
  const finished = !next && !!info && !!state && !devices.isError;
  const selected = choice ?? next;
  const showSetup = page === "setup" || page === "desktop" || page === "apps";
  const heading = page === "computer" ? "Cloud computer" : page === "models" ? "OpenWork Models"
    : page === "apps" ? "Connect an app" : finished ? "You’re all set" : "Get set up";
  const offer = info?.offers.find(item => item.product === (page === "computer" ? "web" : "inference"));
  const optional = info?.offers.filter(item => item.product !== "web" || !desktop) ?? [];
  const startComputer = info?.canStartComputer && info.hasComputer;
  const goToChat = () => { close(); if (chat) newChat(); };
  const suggestSetup = answered && !finished && !hidden && !state?.dismissed && !checkout.pending;
  const actions = useMemo(() => ({ ...account, sessionId: chat, open, hide, suggestSetup }), [account, chat, open, hide, suggestSetup]);
  const apps = info && <WebApps account={account} canManage={info.canManageConnections} expanded={page === "apps"}
    expand={() => open("apps")} refresh={refresh} close={close} library={() => { close(); library(); }} />;
  const chatButton = <PublicPart path="session.webSetup.chat" value={{ label: finished ? "Start a new chat" : "Start a chat", invoke: goToChat }}>
    {({ label, invoke }) => <Button type="button" className="h-11" variant="outline" onClick={invoke}>{label}</Button>}
  </PublicPart>;
  return <WebSetupContext.Provider value={actions}>
    {children}
    <PublicPart path="session.webSetup.dialog" value={{}}>
    <Dialog open={page !== null} onOpenChange={value => { if (!value) close(); }}>
      <DialogContent showCloseButton={false} initialFocus={false} className="flex h-dvh flex-col gap-0 bg-background p-0 text-foreground max-lg:top-0 max-lg:max-h-dvh max-lg:rounded-none max-lg:pb-0 lg:h-[min(90dvh,850px)] lg:max-w-[560px]">
        <PublicPart path="session.webSetup" value={{ phone: true }}>
          <div key={page} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="mx-auto w-full max-w-[560px] px-5 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[env(safe-area-inset-top)]">
              <PublicPart path="session.webSetup.back" value={{
                label: page === "setup" ? "Back to chat" : "Back",
                invoke: () => page === "setup" ? close() : open("setup"),
              }}>
                {({ label, invoke }) => <Button type="button" variant="ghost" className="-ms-3 my-1 h-11" onClick={invoke}><ArrowLeft aria-hidden="true" />{label}</Button>}
              </PublicPart>
              {page === "setup" && <WebTexture className="h-24 rounded-2xl" />}
              <div className="mt-6 flex items-baseline justify-between gap-3">
                <PublicPart path="session.webSetup.heading" value={{ label: heading }}>
                  {({ label }) => <DialogTitle className="text-xl font-semibold tracking-tight">{label}</DialogTitle>}
                </PublicPart>
                {showSetup && page !== "apps" && info && state && <span className="text-[13px] tabular-nums text-muted-foreground">{count} of {steps.length}</span>}
              </div>
              <WebReceipt checkout={checkout} close={close} details={info} />
              {!info ? details.isError ? <div className="mt-4 space-y-2">
                <p role="alert">Couldn’t load setup. Your chat is still available.</p>
                <Button type="button" variant="outline" onClick={refresh}>Retry</Button>
              </div> : <p className="mt-4 text-muted-foreground" role="status">Checking your workspace…</p>
                : page === "apps" ? <div className="mt-4">{apps}</div> : showSetup ? <>
                  {state ? <PublicPart path="session.webSetup.progress" value={{ completed: count, total: steps.length }}>
                    <div className="mt-4 flex gap-1.5" role="progressbar" aria-label="Setup progress" aria-valuenow={count} aria-valuemax={steps.length}>
                      {steps.map((id, index) => <span key={id} className={cn("h-[3px] flex-1 rounded-full", index < count ? "bg-foreground" : "bg-foreground/10")} />)}
                    </div>
                  </PublicPart> : <Button type="button" variant="ghost" onClick={refresh}>Check progress</Button>}
                  {finished && <div className="mt-4">{chatButton}</div>}
                  <ol className="mt-4 divide-y divide-border">
                    {steps.map(id => {
                      const expanded = selected === id;
                      const disabled = done[id] && id === "answer";
                      return <li key={id}>
                        <PublicPart path="session.webSetup.step" value={{ label: names[id], done: done[id], expanded }}>
                          {({ label }) => <button type="button" className="flex min-h-[52px] w-full items-center gap-3 text-start text-sm" disabled={disabled}
                            aria-expanded={disabled ? undefined : expanded} onClick={() => select(page, expanded ? "none" : id)}>
                            {done[id] ? <span className="grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-background">
                              <Check className="size-3" strokeWidth={2.5} aria-label="Done" /></span>
                              : <span className="size-5 shrink-0 rounded-full border-[1.5px] border-foreground/25" aria-hidden="true" />}
                            <span className={cn("flex-1", done[id] ? "text-muted-foreground" : "font-medium")}>{label}</span>
                            {!disabled && <ChevronDown aria-hidden="true" className={cn("size-4 text-muted-foreground", expanded && "rotate-180")} />}
                          </button>}
                        </PublicPart>
                        {expanded && !disabled && <div className="pb-5 ps-8 pt-1">
                          {id === "answer" ? chatButton : id === "connect" ? apps : id === "invite" && info.invitations
                            ? <WebInvitations account={account} info={info.invitations} refresh={refresh} canBill={info.canManageBilling} pending={!!checkout.pending} />
                             : <DesktopStep refresh={refresh} checking={devices.isFetching} unavailable={devices.isError} connected={desktop} />}
                        </div>}
                      </li>;
                    })}
                  </ol>
                  {!checkout.pending && (optional.length > 0 || startComputer) && <>
                    <PublicPart path="session.webSetup.optional" value={{ label: "Optional" }}>
                      {({ label }) => <h2 className="mt-9 text-[13px] font-medium text-muted-foreground">{label}</h2>}
                    </PublicPart>
                    <div className="mt-1 divide-y divide-border">
                      {startComputer && <OfferRow label="Cloud computer" detail="Start" invoke={() => open("computer")} />}
                      {optional.map(item => <OfferRow key={item.product}
                        label={item.product === "web" ? "Cloud computer" : "OpenWork Models"}
                        detail={`${monthlyPrice(item.unitAmount)}/person/mo`} invoke={() => open(item.product === "web" ? "computer" : "models")} />)}
                    </div>
                  </>}
                </> : page === "computer" && startComputer ? <StartWebComputer account={account} close={close} />
                  : !checkout.pending && offer ? <WebPurchase offer={offer} checkout={checkout} own={() => open("desktop")} close={close} />
                  : !checkout.pending && !checkout.result && <p className="mt-4">Your workspace manages access. Check with an admin or continue chatting.</p>}
            </div>
          </div>
        </PublicPart>
      </DialogContent>
    </Dialog>
    </PublicPart>
  </WebSetupContext.Provider>;
}

function OfferRow({ label, detail, invoke }: { label: string; detail: string; invoke: () => void }) {
  return <PublicPart path="session.webSetup.offer" value={{ label }}>
    {part => <button type="button" className="flex min-h-12 w-full items-center gap-2 text-start text-sm" onClick={invoke}>
      <span className="grow">{part.label}</span><span className="text-[13px] text-muted-foreground">{detail}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>}
  </PublicPart>;
}
