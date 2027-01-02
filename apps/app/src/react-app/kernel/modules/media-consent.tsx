import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Accessibility, AppWindow, Camera, CircleCheck, CircleDashed, LoaderCircle, Mic, ScreenShare, Volume2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { ComputerPermission } from "@openwork/types/desktop-ipc";
import type { MediaSourceKind } from "@openwork/types/extensions";

const sources: Record<MediaSourceKind, { Icon: LucideIcon; ask: string; allow: string }> = {
  microphone: { Icon: Mic, ask: "use your microphone", allow: "Allow" },
  camera: { Icon: Camera, ask: "use your camera", allow: "Allow" },
  screen: { Icon: ScreenShare, ask: "see a screen or window", allow: "Choose what to share" },
  tabAudio: { Icon: Volume2, ask: "hear a browser tab", allow: "Choose tab" },
  appAudio: { Icon: AppWindow, ask: "hear one of your apps", allow: "Choose app" },
};
const system: Record<ComputerPermission, { Icon: LucideIcon; label: string }> = {
  accessibility: { Icon: Accessibility, label: "Accessibility" },
  screenRecording: { Icon: ScreenShare, label: "Screen Recording" },
};

type Prompt = { name: string; source: MediaSourceKind; purpose: string; problem?: string; settings?: () => void };
export type GuideStage = "ask" | "waiting" | "on";
type Guide = { name: string; purpose: string; permission: ComputerPermission; helper: string; reopen: () => void };

let busy = false;
export function beginPermissionPrompt() {
  if (busy) return;
  busy = true;
  return () => { busy = false; };
}

function ConsentFrame({ Icon, title, detail, close, children, actions }: {
  Icon?: LucideIcon; title: ReactNode; detail: string; close: () => void; children?: ReactNode; actions: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent showCloseButton={false} className="gap-5 lg:max-w-sm lg:rounded-3xl">
        <div className="grid justify-items-start gap-4">
          {Icon && <span aria-hidden className="flex size-10 items-center justify-center rounded-xl bg-muted text-foreground"><Icon className="size-5" strokeWidth={1.5} /></span>}
          <div className="grid gap-1.5 break-words">
            <DialogTitle className="text-base leading-snug font-semibold tracking-tight text-balance">{title}</DialogTitle>
            <DialogDescription className="text-pretty">{detail}</DialogDescription>
          </div>
        </div>
        {children}
        <div className="flex justify-end gap-2">{actions}</div>
      </DialogContent>
    </Dialog>
  );
}

function MediaConsent({ prompt, answer }: { prompt: Prompt; answer: (yes: boolean) => void }) {
  const { Icon, ask, allow } = sources[prompt.source];
  const { problem, settings } = prompt;
  return (
    <ConsentFrame Icon={Icon} close={() => answer(false)} detail={problem ?? prompt.purpose}
      title={problem ? <>Couldn’t start {prompt.source === "microphone" ? "the microphone" : "sharing"}</> : <><bdi>{prompt.name}</bdi> wants to {ask}</>}
      actions={<>
        <Button type="button" variant="ghost" onClick={() => answer(false)}>{problem ? "Cancel" : "Don’t allow"}</Button>
        {settings && <Button type="button" variant="outline" onClick={settings}>Open System Settings</Button>}
        <Button type="button" onClick={event => { if (event.isTrusted) answer(true); }}>{problem ? "Try again" : allow}</Button>
      </>} />
  );
}

const states = {
  ask: { Icon: CircleDashed, label: "Off", tone: "text-muted-foreground" },
  waiting: { Icon: LoaderCircle, label: "Waiting for macOS", tone: "text-muted-foreground" },
  on: { Icon: CircleCheck, label: "On", tone: "text-green-11" },
};

function PermissionGuide({ guide, stage, start, close }: { guide: Guide; stage: GuideStage; start: () => void; close: () => void }) {
  const { Icon, label } = system[guide.permission];
  const state = states[stage];
  return (
    <ConsentFrame Icon={Icon} title={`Turn on ${label}`} detail={`${guide.name}: ${guide.purpose}`} close={close}
      actions={<>
        <Button type="button" variant="ghost" disabled={stage === "on"} onClick={close}>{stage === "ask" ? "Not now" : "Cancel"}</Button>
        {stage === "ask"
          ? <Button type="button" onClick={event => { if (event.isTrusted) start(); }}>Open System Settings</Button>
          : <Button type="button" variant="outline" disabled={stage === "on"} onClick={guide.reopen}>Open again</Button>}
      </>}>
      <div className="flex min-h-11 items-center gap-3 border-y border-border py-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">{guide.helper}</span>
        <span role="status" className={`flex shrink-0 items-center gap-1.5 ${state.tone}`}>
          <state.Icon aria-hidden className={`size-4 ${stage === "waiting" ? "animate-spin motion-reduce:animate-none" : ""}`} strokeWidth={1.5} />{state.label}
        </span>
      </div>
    </ConsentFrame>
  );
}

function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  return { root, remove: () => queueMicrotask(() => { root.unmount(); container.remove(); }) };
}

export function confirmMedia(prompt: Prompt, signal: AbortSignal) {
  return confirmAction(signal, answer => <MediaConsent prompt={prompt} answer={answer} />);
}

export function confirmChat(
  name: string,
  purpose: string,
  chat: { title: string; prompt?: string; computerLabel?: string },
  signal: AbortSignal,
) {
  return confirmAction(signal, answer => <ChatConsent name={name} purpose={purpose} chat={chat} answer={answer} />);
}

type ChannelParticipant = { name: string; description?: string; title: string };

export function confirmSessionChannel(
  name: string,
  purpose: string,
  participants: readonly ChannelParticipant[],
  signal: AbortSignal,
): Promise<boolean> {
  return confirmAction(signal, answer => <ChatConsent name={name} purpose={purpose} participants={participants} answer={answer} />);
}

function ChatConsent({ name, purpose, answer, ...request }: {
  name: string; purpose: string; answer: (yes: boolean) => void;
} & ({ chat: { title: string; prompt?: string; computerLabel?: string } } | { participants: readonly ChannelParticipant[] })) {
  const messaging = "participants" in request;
  return <ConsentFrame Icon={messaging ? undefined : AppWindow} close={() => answer(false)}
    title={messaging
      ? <>Allow chats from <bdi>{name}</bdi> to exchange messages?</>
      : <>Start a private Cloud chat from <bdi>{name}</bdi>?</>}
    detail={messaging
      ? "These chats can share message text with one another without asking each time. Stopping the exchange won’t undo messages already sent."
      : purpose}
    actions={<>
      <Button type="button" variant="ghost" onClick={() => answer(false)}>Cancel</Button>
      <Button type="button" onClick={event => { if (event.isTrusted) answer(true); }}>{messaging ? "Allow messages" : "Start chat"}</Button>
    </>}>
    <div className="max-h-[40vh] overflow-auto break-words border-y border-border py-3 text-sm">
      {messaging ? <>
        <p className="text-muted-foreground">Extension’s reason: <bdi>{purpose}</bdi></p>
        <ul role="list" aria-label="Participating chats" className="mt-2 divide-y divide-border">
          {request.participants.map(participant => <li key={participant.name} className="py-2">
            <strong dir="auto" className="font-medium">{participant.name}</strong>
            <p className="text-muted-foreground">Chat: <bdi>{participant.title}</bdi></p>
            {participant.description && <p dir="auto" className="text-muted-foreground">{participant.description}</p>}
          </li>)}
        </ul>
      </> : <>
        <strong dir="auto">{request.chat.title}</strong>
        {request.chat.prompt
          ? <p dir="auto" className="mt-2 whitespace-pre-wrap">{request.chat.prompt}</p>
          : <p className="mt-2 text-muted-foreground">No initial message will be sent.</p>}
        {request.chat.computerLabel && <p className="mt-2 text-xs text-muted-foreground">Computer: <bdi>{request.chat.computerLabel}</bdi></p>}
      </>}
    </div>
  </ConsentFrame>;
}

function confirmAction(signal: AbortSignal, render: (answer: (yes: boolean) => void) => ReactNode) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const { root, remove } = mount();
    let finished = false;
    const abort = () => answer(false);
    function answer(yes: boolean) {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      remove();
      resolve(yes);
    }
    signal.addEventListener("abort", abort, { once: true });
    root.render(render(answer));
  });
}

export function openPermissionGuide(guide: Guide, signal: AbortSignal) {
  const { root, remove } = mount();
  const closed = new AbortController();
  const started = Promise.withResolvers<boolean>();
  function close() {
    if (closed.signal.aborted) return;
    signal.removeEventListener("abort", close);
    closed.abort();
    started.resolve(false);
    remove();
  }
  function show(stage: GuideStage) {
    if (!closed.signal.aborted) root.render(<PermissionGuide guide={guide} stage={stage} start={() => started.resolve(true)} close={close} />);
  }
  signal.addEventListener("abort", close, { once: true });
  show("ask");
  return { started: started.promise, closed: closed.signal, show, close };
}
