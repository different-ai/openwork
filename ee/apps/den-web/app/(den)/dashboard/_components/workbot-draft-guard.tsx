import { AlertDialog } from "@base-ui/react/alert-dialog";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";

type Draft = { save: () => Promise<boolean>; discard: () => void };
type GuardNavigation = (action: () => void) => void;

const DraftContext = createContext<RefObject<Set<Draft>> | null>(null);

export function useWorkbotDraft(dirty: boolean, save: Draft["save"], discard: Draft["discard"]) {
  const draftsRef = useContext(DraftContext);

  useLayoutEffect(() => {
    if (!draftsRef || !dirty) return;
    const drafts = draftsRef.current;
    const draft = { save, discard };
    drafts.add(draft);
    return () => { drafts.delete(draft); };
  }, [draftsRef, dirty, save, discard]);

  useEffect(() => {
    if (!draftsRef || !dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [draftsRef, dirty]);
}

export function WorkbotDraftGuard({ children }: { children: (guard: GuardNavigation) => ReactNode }) {
  const parentDrafts = useContext(DraftContext);
  const ownDrafts = useRef(new Set<Draft>());
  const draftsRef = parentDrafts ?? ownDrafts;
  const pendingAction = useRef<(() => void) | null>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  useLayoutEffect(() => () => { pendingAction.current = null; }, []);

  const guard: GuardNavigation = (action) => {
    if (pendingAction.current) return;
    if (draftsRef.current.size === 0) {
      action();
      return;
    }
    pendingAction.current = action;
    setOpen(true);
  };

  function close() {
    pendingAction.current = null;
    setSaveFailed(false);
    setOpen(false);
  }

  function discardAndContinue() {
    const action = pendingAction.current;
    for (const draft of [...draftsRef.current]) draft.discard();
    close();
    action?.();
  }

  async function saveAndContinue() {
    const action = pendingAction.current;
    if (!action || saving) return;
    setSaving(true);
    setSaveFailed(false);
    let allSaved = true;
    for (const draft of [...draftsRef.current]) {
      try {
        if (!(await draft.save())) allSaved = false;
      } catch {
        allSaved = false;
      }
      if (pendingAction.current !== action) return;
    }
    setSaving(false);
    if (!allSaved) {
      setSaveFailed(true);
      return;
    }
    close();
    action();
  }

  return (
    <DraftContext.Provider value={draftsRef}>
      {children(guard)}
      <AlertDialog.Root open={open} onOpenChange={(next, details) => {
        if (saving) details.cancel();
        else if (!next) close();
      }}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
          <AlertDialog.Popup
            initialFocus={stayRef}
            aria-busy={saving}
            data-testid="workbot-draft-dialog"
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--dls-border)] bg-[var(--dls-surface)] p-5 outline-none"
          >
            <AlertDialog.Title className="text-[15px] font-medium text-[var(--dls-text-primary)]">Save changes before switching?</AlertDialog.Title>
            {saveFailed ? <DenNotice className="mt-3" tone="error" presentation="inline" icon={null} message="Some changes couldn’t be saved. Try again or stay to review them." /> : null}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <AlertDialog.Close ref={stayRef} disabled={saving} className={buttonVariants({ variant: "secondary", size: "sm" })}>Stay</AlertDialog.Close>
              <DenButton size="sm" variant="secondary" disabled={saving} onClick={discardAndContinue}>Discard</DenButton>
              <DenButton size="sm" aria-label="Save" loading={saving} onClick={() => void saveAndContinue()}>Save</DenButton>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </DraftContext.Provider>
  );
}
