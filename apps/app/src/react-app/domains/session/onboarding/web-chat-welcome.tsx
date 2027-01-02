import { useState, type ReactNode, type Ref } from "react";
import { ArrowLeft, FileText, ListChecks, Mail, Presentation } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DescriptiveButton, DescriptiveButtonTitle } from "@/components/descriptive-button";
import { saveVisitorDraft, slackReview, visitorDraft } from "@/react-app/kernel/web-chat-handoff";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useDeploymentFeatures } from "@/react-app/kernel/use-deployment-feature";
import { TextComposer } from "../surface/composer/text-composer";
import { cn } from "@/lib/utils";

const starters = [
  { title: "Turn notes into a plan", icon: ListChecks, prompt: "Turn these notes into a plan: launch is Friday, the copy is still a draft, QA needs an owner, and the team needs the final link." },
  { title: "Draft an email", icon: Mail, prompt: "Draft a short, friendly email asking for the launch copy by Tuesday." },
  { title: "Summarize an update", icon: FileText, prompt: "Summarize this in five bullet points: Friday’s launch is on track, but the copy is still a draft, QA has no owner, legal approved the pricing page, and support needs the final link by Thursday." },
  { title: "Prepare for a meeting", icon: Presentation, prompt: "Help me prepare for a 30-minute launch review. Ask me what you need to know first." },
];

export function WebTexture({ className }: { className: string }) {
  return <PublicPart path="session.webSetup.texture" value={{}}>
    <img className={cn("pointer-events-none w-full bg-neutral-900 object-cover", className)}
      src={new URL("./web-setup-dither.png", import.meta.url).href} alt="" />
  </PublicPart>;
}

export function WebChatStarters({ draft, onSelect }: { draft: string; onSelect: (value: string) => void }) {
  return <div data-empty-suggestions className="grid shrink-0 gap-x-2 gap-y-0.5 sm:grid-cols-2">
    {starters.map(({ title, icon: Icon, prompt }) => (
      <PublicPart key={title} path="session.webSetup.starter" value={{
        label: title,
        invoke: () => onSelect(draft.trim() && !starters.some(row => row.prompt === draft) ? `${draft}\n${prompt}` : prompt),
      }}>
        {({ label, invoke }) => <DescriptiveButton onClick={invoke}
          className="min-h-12 items-center gap-2.5 rounded-xl border-transparent px-2 py-2 text-[15px] font-normal text-dls-secondary hover:bg-muted/60 hover:text-foreground">
          <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.5} />
          <DescriptiveButtonTitle>{label}</DescriptiveButtonTitle>
        </DescriptiveButton>}
      </PublicPart>
    ))}
  </div>;
}

export function WebChatGreeting() {
  return <PublicPart path="session.webSetup.greeting" value={{ label: "What do you need done?" }}>
    {({ label }) => <div data-empty-greeting className="shrink-0 px-2 pt-4">
      <img className="mb-5 size-7 object-contain dark:invert" src="/openwork-sidebar-mark.svg" alt="" />
      <h1 className="text-2xl font-semibold tracking-tight text-balance">{label}</h1>
    </div>}
  </PublicPart>;
}

export function WebChatWelcome({ name, logo, onContinue, error, busy, ref, fallback }: {
  name: string; logo?: string | null; onContinue: (mode: "sign-in" | "sign-up") => void;
  error?: string | null; busy: boolean; ref?: Ref<HTMLDivElement>; fallback: ReactNode;
}) {
  const phone = useDeploymentFeatures(features => features.cloudChats === true);
  const [draft, setDraft] = useState(() => visitorDraft());
  const [editing, setEditing] = useState(false);
  const [focus, setFocus] = useState(0);
  const [storageError, setStorageError] = useState(false);
  if (phone.isError || phone.data !== true) return fallback;
  const change = (value: string) => {
    setDraft(value);
    setStorageError(!saveVisitorDraft(value));
  };
  const proceed = (mode: "sign-in" | "sign-up") => {
    if (busy) return;
    if (draft && !saveVisitorDraft(draft, true)) {
      setStorageError(true);
      return;
    }
    onContinue(mode);
  };
  const notice = storageError ? "Your browser couldn’t save the draft. Copy it somewhere safe and clear it before continuing." : error;
  return <div ref={ref} className="flex h-dvh w-full flex-col overflow-y-auto bg-background text-foreground">
    <PublicPart path="session.webSetup.account" value={{}}>
      {editing ? <main className="mx-auto flex w-full max-w-[640px] flex-1 flex-col gap-4 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[env(safe-area-inset-top)]">
        <PublicPart path="session.webSetup.welcomeBack" value={{}}>
        <Button type="button" variant="ghost" className="h-11 self-start" onClick={() => setEditing(false)}>
          <ArrowLeft aria-hidden="true" />Back
        </Button>
        </PublicPart>
        <div className="grow" />
        <WebChatGreeting />
        <PublicPart path="session.webSetup.starters" value={{}}>
          <WebChatStarters draft={draft} onSelect={value => { change(value); setFocus(count => count + 1); }} />
        </PublicPart>
        <div className="grow" />
        <div className="sticky bottom-0 bg-background pt-2">
          <TextComposer scope="web-visitor" draft={draft} label="Describe your task" focusRequest={focus}
            onDraftChange={change} disabled={busy} sending={false} sendLabel="Continue to sign in" onSend={() => setEditing(false)} />
          <p className="mt-2 text-center text-xs text-muted-foreground">Sign in to review and send your draft.</p>
          {notice && <p role="alert" className="mt-2 text-sm">{notice}</p>}
        </div>
      </main> : <>
        <WebTexture className="min-h-28 flex-1 [@media(max-height:480px)]:hidden" />
        <main className="mx-auto w-full max-w-[388px] shrink-0 px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-7">
          <div className="flex items-center gap-2 text-[15px] font-medium tracking-tight">
            <img src={logo ?? "/openwork-sidebar-mark.svg"} alt="" className={cn("size-5 object-contain", !logo && "dark:invert")} />{name}
          </div>
          <h1 className="my-6 text-[28px] font-semibold leading-[1.15] tracking-tight text-balance">
            {slackReview() ? "Review your Slack request" : draft.trim() ? "Sign in to continue" : `Get started with ${name}`}
          </h1>
          {slackReview() && <p className="mb-4 text-sm text-muted-foreground">Sign in to the workspace you use with Slack. You’ll review the request before sending it.</p>}
          {notice && <p role="alert" className="mb-3 text-sm">{notice}</p>}
          <PublicPart path="session.webSetup.signUp" value={{}}>
            <Button type="button" className="h-11 w-full" disabled={busy} onClick={() => proceed("sign-up")}>Create an account</Button>
          </PublicPart>
          <PublicPart path="session.webSetup.signIn" value={{}}>
            <Button type="button" className="mt-2 h-11 w-full" variant="outline" disabled={busy} onClick={() => proceed("sign-in")}>Sign in</Button>
          </PublicPart>
          <p className="mt-3 text-center text-xs text-muted-foreground">{draft.trim() ? "Your draft will be here to review." : "Free to start. No card needed."}</p>
          <PublicPart path="session.webSetup.draft" value={{ label: draft ? "Edit draft" : "Write a draft first", invoke: () => setEditing(true) }}>
            {({ label, invoke }) => <Button type="button" variant="ghost" disabled={busy} className="mt-2 h-11 w-full text-[13px] text-muted-foreground" onClick={invoke}>{label}</Button>}
          </PublicPart>
        </main>
      </>}
    </PublicPart>
  </div>;
}
