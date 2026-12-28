import { useRef, useState, type RefObject } from "react";
import type { ModuleAction } from "@openwork/types/modules";
import { Button } from "@/components/ui/button";
import { runLocalAction } from "@/react-app/kernel/modules/local";
import type { LexicalPromptEditorHandle } from "./editor";

type Review = {
  editor: LexicalPromptEditorHandle;
  selection: NonNullable<ReturnType<LexicalPromptEditorHandle["selectionEdit"]>>;
  proposal: string;
};

export function SelectionRewrite({ action, editor, current, disabled, publicId }: {
  publicId?: string;
  action: ModuleAction;
  editor: RefObject<LexicalPromptEditorHandle | null>;
  current: () => boolean;
  disabled: boolean;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function preview() {
    if (pending.current || !current() || !action.code) return;
    const target = editor.current;
    const selection = target?.selectionEdit();
    if (!target || !selection) { setError("Select text within one paragraph in this composer."); return; }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const proposal = await runLocalAction(action.code, action.id, selection.text);
      if (!current() || editor.current !== target) return;
      if (proposal === selection.text) { setError("No changes to review."); return; }
      if (!proposal.trim() || proposal.length > 16_384 || /[\r\n\u0000]/.test(proposal)) throw new Error();
      setReview({ editor: target, selection, proposal });
    } catch { setError("Couldn’t rewrite the selection. Try again."); }
    finally { pending.current = false; setBusy(false); }
  }
  function apply() {
    if (!review) return;
    if (!current() || editor.current !== review.editor || !review.selection.apply(review.proposal)) {
      setError("The text changed. Select it again to review a new edit.");
    }
    setReview(null);
  }
  return review ? (
    <section aria-label="Review selection edit" className="flex w-full flex-col gap-2 rounded-xl border border-border p-3 text-sm">
      <del className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground"><bdi>{review.selection.text}</bdi></del>
      <ins className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere"><bdi>{review.proposal}</bdi></ins>
      <div className="flex justify-end gap-2">
        <Button size="sm" type="button" variant="outline" onClick={() => setReview(null)}>Cancel edit</Button>
        <Button size="sm" type="button" disabled={disabled} onClick={apply}>Replace selection</Button>
      </div>
    </section>
  ) : <>
    <Button type="button" data-public-ui={publicId} variant="outline" size="sm" disabled={disabled || busy}
      onMouseDown={event => event.preventDefault()} onClick={() => void preview()}>{busy ? "Rewriting…" : action.title}</Button>
    {error && <span role="status" className="text-xs text-muted-foreground">{error}</span>}
  </>;
}
