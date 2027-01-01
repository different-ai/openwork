/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, CalendarDays, FileText, Globe, NotebookPen, Plug, Table2, X, Zap, type LucideIcon } from "lucide-react";
import type { Glyph } from "@openwork/ui/modules";

import { DEFAULT_MODEL } from "@/app/constants";
import { cn } from "@/lib/utils";
import { ProjectChatList, ProjectInfo, type ProjectDetails } from "./project-details";
import { useIsMobile } from "@/hooks/use-mobile";
import { DescriptiveButton, DescriptiveButtonTitle } from "@/components/descriptive-button";
import type { ComposerAttachment } from "@/app/types";
import { resolveOrganizationPromptCardContent } from "@/components/chat/task-suggestions";
import { useCheckDesktopRestriction, useOrgRestrictions } from "@/react-app/domains/cloud/desktop-config-provider";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import {
  getOpenWorkModelsActionUrl,
  hideOpenWorkModelsPromo,
  isOpenWorkModelsPromoHidden,
  openWorkModelsPromoChangedEvent,
  useOpenWorkModelsPromoEligibility,
} from "@/react-app/domains/cloud/openwork-models-promo";
import { usePlatform } from "@/react-app/kernel/platform";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { SignInHandoffNotice } from "@/react-app/domains/cloud/sign-in-handoff-notice";
import { RemoteAccessAsk } from "@/react-app/domains/devices/remote-access-ask";
import { useCloudSignIn } from "@/react-app/domains/cloud/sign-in-return";
import { persistableComposerDraftText, useComposerStateStore } from "@/react-app/domains/session/surface/composer-state-store";
import { useNewTaskDraftState } from "@/react-app/domains/session/sync/draft-store";
import { restoreWebDraft } from "@/react-app/domains/session/sync/web-draft-parts";
import {
  NewTaskComposer,
  type NewTaskComposerContext,
  type NewTaskComposerHandoff,
} from "./new-task-composer";
import { consumePendingChatSeed, pendingChatSeedEvent } from "./pending-chat-seed";
import { hideEmptyHeroIntroduction } from "./empty-hero-introduction";
import { hasOrganizationStarterPrompts } from "./connected-app-starters";
import { onboardingConnectorLogo } from "@/react-app/design-system/connector-logos";
import { startFirstTask } from "@/app/lib/analytics";
import { saveVisitorDraft, visitorDraft } from "@/react-app/kernel/web-chat-handoff";
import { WebChatGreeting, WebChatStarters } from "../onboarding/web-chat-welcome";
import { useWebSetup } from "@/react-app/kernel/web-setup-context";
import { Button } from "@/components/ui/button";

type HeroSuggestion = {
  title: string;
  description: string;
  prompt: string;
  open?: () => void;
  requiresEmptyDraft?: boolean;
  icon?: LucideIcon;
  logo?: string;
  sample?: boolean;
} & (
  | { kind: "summary" | "spreadsheet" | "document" | "browser" }
  | { kind: "organization" | "connectedApp" }
  | { kind: "connection" | "skill"; icon: LucideIcon; open: () => void }
);

const DEFAULT_SUGGESTIONS: HeroSuggestion[] = [
  {
    kind: "summary",
    title: "Summarize my week",
    icon: CalendarDays,
    description: "Pull highlights from email and calendar.",
    prompt: "Summarize my week: pull the highlights from my connected email and calendar and give me a short digest of what happened and what needs my attention.",
  },
  {
    kind: "spreadsheet",
    title: "Clean up a spreadsheet",
    icon: Table2,
    description: "Drop in a CSV and describe the result you want.",
    sample: true,
    prompt: "Create a sample CSV file with 20 rows of fake customer data (name, email, company, revenue). Then show me a summary of the data.",
  },
  {
    kind: "document",
    title: "Draft a document",
    icon: FileText,
    description: "Reports, emails, or briefs from a few bullet points.",
    prompt: "Draft a one-page project brief. Ask me for the bullet points you need, then turn them into a clear, well-structured document.",
  },
  {
    kind: "browser",
    title: "Automate a web task",
    icon: Globe,
    description: "Use the built-in browser for repetitive steps.",
    prompt: "Open craigslist.org in the browser and search for couches for sale. Show me the top 5 results with prices.",
  },
];

export type SessionEmptyHeroProps = {
  project?: ProjectDetails;
  providerCount: number;
  busy?: boolean;
  onRunTask: (
    prompt: string,
    attachments: ComposerAttachment[],
    handoff?: NewTaskComposerHandoff,
  ) => void | Promise<void>;
  onOpenProviderAuth?: () => void;
  onLibraryStart?: (kind: "connection" | "skill") => void;
  connectedAppSuggestions?: Array<Pick<HeroSuggestion, "title" | "description" | "prompt">>;
  composer?: NewTaskComposerContext | null;
  onOpenCloudChat?: NonNullable<NewTaskComposerContext["onOpenCloudChat"]>;
};

export function SessionEmptyHero(props: SessionEmptyHeroProps) {
  const setup = useWebSetup();
  const phone = Boolean(setup && !props.composer?.destination?.parent && !props.project);
  const persistedDraft = useNewTaskDraftState(props.composer?.draftScope, props.composer?.workspaceId, props.composer?.draftSessionId);
  const [restored] = useState(() => !useComposerStateStore.getState().sessions[persistedDraft.scopeKey]
    ? restoreWebDraft(persistedDraft.scopeKey, persistedDraft.snapshot?.text ?? "") : undefined);
  const [prompt, setPromptState] = useState(() => restored?.draft ?? (
    props.composer?.draftOwnerKey ? useComposerStateStore.getState().sessions[props.composer.draftOwnerKey]?.draft : undefined
  ) ?? persistedDraft.snapshot?.text ?? "");
  const promptRef = useRef(prompt);
  const restoreFocus = useRef(!props.composer?.workspaceId && Boolean(prompt));
  const sendInFlightRef = useRef(false);
  const [sendInFlight, setSendInFlight] = useState(false);
  const [composing, setComposing] = useState(false);
  const [visitor, setVisitor] = useState("");
  const composerDockRef = useRef<HTMLDivElement>(null);
  const openCloudChat = props.onOpenCloudChat;
  const isMobile = useIsMobile();
  const hideIntroduction = hideEmptyHeroIntroduction(isMobile, composing, prompt, sendInFlight || Boolean(props.busy));

  useEffect(() => {
    const frame = restoreFocus.current ? requestAnimationFrame(() => {
      const editor = composerDockRef.current?.querySelector<HTMLElement>('[data-composer-editor][contenteditable="true"]');
      if (!editor || (document.activeElement !== document.body && document.activeElement !== editor)) return;
      editor.focus({ preventScroll: true });
      document.getSelection()?.collapse(editor, editor.childNodes.length);
    }) : undefined;
    const leaveComposer = (event: Event) => {
      if (event.target instanceof Node && !composerDockRef.current?.contains(event.target)) {
        setComposing(false);
      }
    };
    document.addEventListener("pointerdown", leaveComposer);
    document.addEventListener("focusin", leaveComposer);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", leaveComposer);
      document.removeEventListener("focusin", leaveComposer);
    };
  }, []);
  const persistPrompt = persistedDraft.save;
  const setPrompt = useCallback((value: string) => {
    setPromptState(value);
    promptRef.current = value;
    if (sendInFlightRef.current) return;
    persistPrompt({ text: persistableComposerDraftText(value), mode: "prompt" });
  }, [persistPrompt]);
  const orgRestrictions = useOrgRestrictions();
  const checkDesktopRestriction = useCheckDesktopRestriction();
  const canAddProviders = !checkDesktopRestriction({ restriction: "allowCustomProviders" });
  const platform = usePlatform();
  const denAuth = useDenAuth();
  const signIn = useCloudSignIn();
  const openWorkModelsPromoEligible = useOpenWorkModelsPromoEligibility();
  const [modelsPromoHidden, setModelsPromoHidden] = useState(isOpenWorkModelsPromoHidden);

  useEffect(() => {
    const handlePromoChanged = () => setModelsPromoHidden(isOpenWorkModelsPromoHidden());
    window.addEventListener(openWorkModelsPromoChangedEvent, handlePromoChanged);
    return () => window.removeEventListener(openWorkModelsPromoChangedEvent, handlePromoChanged);
  }, []);

  const visitorScope = phone && persistedDraft.scopeKey && !props.composer?.destination?.groupId && !props.composer?.destination?.sectionId
    && setup?.scope === props.composer?.draftScope ? setup?.scope : undefined;
  useEffect(() => {
    const seed = () => {
      if (!props.composer) return;
      const pending = consumePendingChatSeed(props.composer.destination?.parent ? props.composer.draftOwnerKey : undefined);
      if (pending) {
        if (pending.agent) props.composer.onSelectAgent(pending.agent);
        if (pending.draft) setPrompt(pending.draft);
        if (!props.composer.destination?.parent) window.dispatchEvent(new Event("openwork:focusPrompt"));
      }
      const text = visitorScope && visitorDraft(visitorScope);
      if (!text) return;
      if (promptRef.current && promptRef.current !== text) {
        setVisitor(text);
      } else {
        setPrompt(text);
        saveVisitorDraft("");
      }
    };
    seed();
    window.addEventListener(pendingChatSeedEvent, seed);
    return () => window.removeEventListener(pendingChatSeedEvent, seed);
  }, [props.composer, setPrompt, visitorScope]);

  const onFreeStarterModel = props.composer?.selectedModel.providerID === DEFAULT_MODEL.providerID;
  const showModelsHint =
    !setup &&
    openWorkModelsPromoEligible &&
    !modelsPromoHidden &&
    !props.composer?.openWorkModelsEntitled &&
    onFreeStarterModel;

  const organizationPrompts = orgRestrictions.onboardingPrompts;
  const useOrganizationStarters = organizationPrompts !== undefined && ((!phone && !props.onLibraryStart) || hasOrganizationStarterPrompts(organizationPrompts));
  const starterSource = useOrganizationStarters ? "organization" : props.onLibraryStart ? "library" : "default";
  const suggestions: HeroSuggestion[] = useOrganizationStarters
    ? organizationPrompts.map<HeroSuggestion>((orgPrompt, index) => {
      const card = resolveOrganizationPromptCardContent({
        prompt: orgPrompt,
        description: orgRestrictions.onboardingPromptDescriptions?.[index],
        index,
      });
      return { kind: "organization", title: card.title, description: card.description, prompt: card.selectionPrompt };
    })
    : props.onLibraryStart ? ([
      ...(props.connectedAppSuggestions ?? []).map<HeroSuggestion>(suggestion => ({ ...suggestion, kind: "connectedApp", logo: onboardingConnectorLogo(suggestion.title), icon: Plug, requiresEmptyDraft: true })),
      { kind: "connection", title: "Connect an app", icon: Plug, description: "Choose a connector from your Library.", prompt: "", open: () => props.onLibraryStart?.("connection") },
      { kind: "skill", title: "Create a skill", icon: NotebookPen, description: "Save reusable instructions in your Library.", prompt: "", open: () => props.onLibraryStart?.("skill") },
      DEFAULT_SUGGESTIONS[1],
      DEFAULT_SUGGESTIONS[2],
    ] satisfies HeroSuggestion[]).slice(0, 4) : DEFAULT_SUGGESTIONS;

  const submit = async (
    resolvedPrompt: string,
    attachments: ComposerAttachment[],
    handoff?: NewTaskComposerHandoff,
  ) => {
    const trimmedPrompt = resolvedPrompt.trim();
    if ((!trimmedPrompt && !attachments.length) || props.busy) return;
    sendInFlightRef.current = true;
    setSendInFlight(true);
    try {
      const work = props.onRunTask(trimmedPrompt, attachments, handoff);
      persistedDraft.clear();
      await work;
    } catch (error) {
      sendInFlightRef.current = false;
      setSendInFlight(false);
      persistPrompt({ text: persistableComposerDraftText(promptRef.current), mode: "prompt" });
      throw error;
    }
  };

  const fillPrompt = (value: string) => {
    setPrompt(value);
    window.dispatchEvent(new Event("openwork:focusPrompt"));
  };

  return (
    <div data-chat-empty-hero className={cn("mx-auto flex w-full min-w-0 flex-col px-4 max-lg:h-full max-lg:min-h-0 max-lg:gap-4 max-lg:overflow-y-auto max-lg:px-3 max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6", props.project ? "max-w-[684px] gap-8" : "max-w-[640px] gap-6")}>
      {phone ? !hideIntroduction && <>
        <div className="grow" />
        <WebChatGreeting />
        {!useOrganizationStarters && <PublicPart path="session.webSetup.starters" value={{}}>
          <WebChatStarters draft={prompt} onSelect={value => { startFirstTask("starter"); fillPrompt(value); }} />
        </PublicPart>}
        {!useOrganizationStarters && <div className="grow" />}
      </> : props.project ? (
        <div data-empty-greeting hidden={hideIntroduction} className="shrink-0 max-lg:pt-6">
          <ProjectInfo project={props.project} />
        </div>
      ) : (
        <div data-empty-greeting hidden={hideIntroduction} className="text-center max-lg:pt-6">
          <PublicPart path="session.newTask.greeting" value={{ label: "What do you need done?" }} active={!hideIntroduction}>
            {({ label }) => <h2 className="text-xl font-semibold tracking-tight text-foreground">{label}</h2>}
          </PublicPart>
        </div>
      )}

      <div ref={composerDockRef} onFocusCapture={() => setComposing(true)} data-empty-composer-dock data-cloud-start-composer={openCloudChat ? "" : undefined} className="max-lg:sticky max-lg:bottom-0 max-lg:order-last max-lg:mt-auto max-lg:shrink-0 max-lg:bg-dls-surface">
      <RemoteAccessAsk />
      <SignInHandoffNotice workspaceId={props.composer?.workspaceId} sessionId={null} hasDraft={Boolean(persistableComposerDraftText(prompt).trim())} />
      {phone && visitor && <PublicPart path="session.webSetup.review" value={{}}>
        <div className="mb-2 flex flex-wrap items-center gap-1 text-sm">
          <span className="grow">You also wrote a draft before signing in.</span>
          <PublicPart path="session.webSetup.addDraft" value={{}}>
          <Button type="button" variant="outline" onClick={() => {
            fillPrompt([promptRef.current, visitor].filter(Boolean).join("\n"));
            setVisitor("");
            saveVisitorDraft("");
          }}>Add to draft</Button>
          </PublicPart>
          <PublicPart path="session.webSetup.skipDraft" value={{}}>
            <Button type="button" variant="ghost" onClick={() => { setVisitor(""); saveVisitorDraft(""); }}>Skip</Button>
          </PublicPart>
        </div>
      </PublicPart>}
      <NewTaskComposer
        initialComposer={restored}
        draft={prompt}
        onDraftChange={setPrompt}
        onRunTask={submit}
        busy={props.busy ?? false}
        firstTaskStarter={props.project || !suggestions.length ? "none" : starterSource}
        context={props.composer && openCloudChat ? {
          ...props.composer,
          onOpenCloudChat: (threadKey) => {
            if (composerDockRef.current?.isConnected) openCloudChat(threadKey);
          },
        } : props.composer ?? null}
      />
      </div>

      {showModelsHint ? (
        <div
          className="flex items-center justify-center gap-2 text-[12px] text-muted-foreground"
          data-testid="openwork-models-hint"
        >
          <PublicPart path="session.newTask.models.hint" value={{ label: "Using the free starter model." }}>
            {({ label }) => <span>{label}</span>}
          </PublicPart>
          <PublicPart path="session.newTask.models.upgrade" value={{ label: "Get frontier models with no API keys", Icon: ArrowRight }}>
            {({ label, Icon }) => (
              <button
                type="button"
                className="flex items-center gap-1 font-medium text-blue-10 transition-colors hover:text-blue-11"
                onClick={() => {
                  const url = getOpenWorkModelsActionUrl(denAuth.isSignedIn, "sign-up");
                  if (denAuth.isSignedIn) platform.openLink(url);
                  else signIn({ url, workspaceId: props.composer?.workspaceId, fallback: () => platform.openLink(url) });
                }}
              >
                {label}
                <Icon className="size-3" />
              </button>
            )}
          </PublicPart>
          <PublicPart path="session.newTask.models.dismiss" value={{ label: "Hide OpenWork Models hint", Icon: X, invoke: hideOpenWorkModelsPromo }}>
            {({ label, Icon, invoke }) => (
              <button
                type="button"
                className="flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:text-foreground"
                onClick={invoke}
                aria-label={label}
              >
                <Icon className="size-3" />
              </button>
            )}
          </PublicPart>
        </div>
      ) : null}

      {!setup && !showModelsHint && canAddProviders && props.providerCount === 0 && props.onOpenProviderAuth ? (
        <PublicPart path="session.newTask.models.connect" value={{ label: "Connect a model provider", Icon: Zap }}>
          {({ label, Icon }) => (
            <button
              type="button"
              className="flex w-full items-start gap-3 rounded-xl border border-blue-7/50 bg-blue-2/40 p-3.5 text-left transition-colors hover:bg-blue-3/50"
              onClick={props.onOpenProviderAuth}
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-blue-10" />
              <div>
                <div className="text-[13px] font-medium text-foreground">{label}</div>
                <div className="mt-0.5 text-[12px] text-muted-foreground">
                  Add an API key for Anthropic, OpenAI, Google, or other providers so tasks can run.
                </div>
              </div>
            </button>
          )}
        </PublicPart>
      ) : null}

      {phone && !useOrganizationStarters ? null : props.project ? !hideIntroduction && <ProjectChatList project={props.project} /> : <div data-empty-suggestions hidden={hideIntroduction} className={hideIntroduction ? "hidden" : "grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-x-2 gap-y-0.5"}>
        <PublicPart path="session.newTask.starters" active={!hideIntroduction} value={{ count: suggestions.length, source: starterSource }}>
          {suggestions.map((suggestion) => {
            const disabled = suggestion.requiresEmptyDraft && Boolean(prompt);
            const activate = suggestion.open ?? (() => {
              if (suggestion.requiresEmptyDraft && promptRef.current) return;
              if (suggestion.prompt) startFirstTask(suggestion.sample ? "sample" : "starter");
              fillPrompt(phone && promptRef.current.trim() ? `${promptRef.current}\n${suggestion.prompt}` : suggestion.prompt);
            });
            const button = (label: string, onClick: () => void, Icon: Glyph | undefined = suggestion.icon) => (
              <DescriptiveButton
                className="min-h-10 items-center gap-2.5 rounded-xl border-transparent px-4 py-2 font-normal text-dls-secondary hover:bg-muted/60 hover:text-foreground max-lg:min-h-11"
                aria-label={`${label}: ${suggestion.description}`}
                disabled={disabled}
                title={disabled ? "Clear the draft to use this starter." : undefined}
                onClick={onClick}
              >
                {suggestion.logo ? <img src={suggestion.logo} alt="" className="size-4 shrink-0 object-contain" />
                  : Icon && <Icon aria-hidden="true" className="size-4 shrink-0 group-hover/button:text-foreground" strokeWidth={1.5} />}
                <DescriptiveButtonTitle>{label}</DescriptiveButtonTitle>
                {suggestion.open && <ArrowRight aria-hidden="true" className="ml-auto size-4 shrink-0 text-muted-foreground/70 transition-transform duration-150 ease-out motion-safe:group-hover/button:translate-x-0.5 motion-reduce:transition-none" strokeWidth={1.5} />}
              </DescriptiveButton>
            );
            const kind = suggestion.kind;
            if (kind === "organization" || kind === "connectedApp") {
              return (
                <PublicPart key={suggestion.title} path="session.newTask.starters.custom" active={!hideIntroduction} value={{ source: kind, disabled: Boolean(disabled) }}>
                  {button(suggestion.title, activate)}
                </PublicPart>
              );
            }
            if (kind === "connection" || kind === "skill") {
              return (
                <PublicPart key={kind} path="session.newTask.starters.library" active={!hideIntroduction} value={{ kind, label: suggestion.title, Icon: suggestion.icon, invoke: activate }}>
                  {({ label, invoke, Icon }) => button(label, invoke, Icon)}
                </PublicPart>
              );
            }
            return (
              <PublicPart key={kind} path="session.newTask.starters.prompt" active={!hideIntroduction} value={{ kind, label: suggestion.title, invoke: activate }}>
                {({ label, invoke }) => button(label, invoke)}
              </PublicPart>
            );
          })}
        </PublicPart>
      </div>}
    </div>
  );
}
