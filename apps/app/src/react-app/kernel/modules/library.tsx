import { librarySections, librarySubmitAction, type ModuleLibrarySection as LibrarySurface, type ModuleView } from "@openwork/types/modules";
import { useCallback, useContext, useId, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { TextComposerSlot } from "../text-composer-slot";
import { sectionId } from "./manifest-ui";
import { performAction } from "./actions";
import { ModuleViewLink } from "./view-link";
import { ModuleControls } from "./controls";
import { ModuleApprovalRequired, moduleInstance, useModules } from "./runtime";

type ModuleRuntime = ReturnType<typeof useModules>;

function ModuleLibrarySection({ module, surface, runtime, section }: {
  section: string;
  module: ModuleView;
  surface: LibrarySurface;
  runtime: ModuleRuntime;
}) {
  const TextComposer = useContext(TextComposerSlot);
  const titleId = useId();
  const scope = `library:${module.id}:${titleId}`;
  const root = useRef<HTMLElement>(null);
  const confirmation = useRef<((approved: boolean) => void) | null>(null);
  const [reviewText, setReviewText] = useState<string | null>(null);
  const attachRoot = useCallback((element: HTMLElement | null) => {
    root.current = element;
    if (!element) {
      confirmation.current?.(false);
      confirmation.current = null;
    }
  }, []);
  const settle = (approved: boolean) => {
    confirmation.current?.(approved);
    confirmation.current = null;
    setReviewText(null);
  };
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ revision: number; text: string; failed?: boolean } | null>(null);
  const pending = useRef(false);
  const { revision, run, setLayout } = runtime;
  const live = useRef({ module, revision });
  live.current = { module, revision };
  const Composer = surface.composer ? TextComposer : null;
  const defaultRun = librarySubmitAction(surface, module.actions);
  const insert = (text: string) => setDraft((value) => value ? `${value}\n${text}` : text);

  const submit = async () => {
    if (!Composer || !defaultRun || pending.current || !draft.trim()) return;
    const current = () => runtime.current() && root.current?.isConnected === true && !root.current.closest("[hidden], [inert]")
      && live.current.module === module && live.current.revision === revision;
    let declined = false;
    pending.current = true;
    setSending(true);
    setFeedback((previous) => previous?.failed ? null : previous);
    try {
      const text = await performAction(module, defaultRun, {
        draft,
        insert,
        run,
        setLayout,
        confirm: (message) => new Promise<boolean>((resolve) => {
          confirmation.current = (approved) => {
            declined = !approved;
            resolve(approved);
          };
          setReviewText(message);
        }),
        current,
      });
      if (current()) setFeedback(defaultRun.result === "insert" || !text ? null : { revision, text });
    } catch (error) {
      const text = error instanceof ModuleApprovalRequired ? error.message : "Couldn’t run this action. Try again.";
      if (current() && !declined) setFeedback({ revision, text, failed: true });
    } finally {
      pending.current = false;
      if (root.current) setSending(false);
    }
  };

  const title = <h2 id={titleId} className="w-fit text-sm font-medium text-foreground">{surface.title}</h2>;
  return (
    <section ref={attachRoot} data-module-library={module.id} data-public-ui={section} aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3 border-b border-border pb-4">
      {surface.description ? (
        <Tooltip>
          <TooltipTrigger id={titleId} render={title} tabIndex={0} />
          <TooltipContent className="wrap-anywhere">{surface.description}</TooltipContent>
        </Tooltip>
      ) : title}
      {Composer && (
        <Composer
          scope={scope}
          label={module.surfaces?.composer?.placeholder ?? surface.title}
          draft={draft}
          onDraftChange={setDraft}
          onSend={submit}
          disabled={!defaultRun}
          sending={sending}
          sendLabel={defaultRun?.title ?? "Run action"}
        />
      )}
      {surface.views && module.permissions.includes("library.launch") && (
        <div className="flex flex-wrap items-start gap-2">
          {surface.views.map((view, order) => <ModuleViewLink key={view.binding} publicId={section + "/view/" + order} {...view} />)}
        </div>
      )}
      {surface.buttons.length > 0 && (
        <div className="flex flex-wrap items-start gap-2">
          <ModuleControls
            surface="library"
            section={section}
            buttons={surface.buttons}
            sectionTitle={surface.title}
            only={module.id}
            scope={scope}
            draft={Composer ? draft : undefined}
            insert={Composer ? insert : undefined}
            disabled={sending}
          />
        </div>
      )}
      {reviewText !== null && defaultRun && (
        <AlertDialog open onOpenChange={(open) => { if (!open) settle(false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{defaultRun.title}</AlertDialogTitle>
              <AlertDialogDescription className="max-h-[50dvh] overflow-y-auto whitespace-pre-wrap wrap-anywhere">
                {reviewText}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel type="button" size="sm">Cancel</AlertDialogCancel>
              <AlertDialogAction type="button" size="sm" onClick={() => settle(true)}>
                {defaultRun.kind === "local" ? "Use draft" : "Share draft"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {feedback?.revision === revision && (
        <p role={feedback.failed ? "alert" : "status"} dir="auto" className="whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground">
          {feedback.text}
        </p>
      )}
    </section>
  );
}

export function ModuleLibrary() {
  const runtime = useModules();
  const sections = runtime.modules.flatMap((module) => {
    if (!module.permissions.includes("library.add")) return [];
    return librarySections(module.surfaces?.library).map((surface, index) => (
      <ModuleLibrarySection section={sectionId(module, index)} key={`${module.id}:${moduleInstance(runtime, module.id)}:${index}`} module={module} surface={surface} runtime={runtime} />
    ));
  });
  return sections.length ? <div className="mb-5 flex flex-col gap-4">{sections}</div> : null;
}
