export const promptEditorSelector = '[data-composer-editor][contenteditable="true"]';
const dialogSelector = '[role="dialog"], [role="alertdialog"], dialog[open]';
const closedDialogSelector = '[hidden], [inert], [data-closed], [data-state="closed"]';

function isTextEntry(element: Element) {
  if (element instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes(element.type);
  }
  return element instanceof HTMLElement && (element.isContentEditable
    || Boolean(element.closest('[contenteditable="true"]')) || element.matches("textarea, select"));
}

export function isSelectedPrompt(root: HTMLElement) {
  const pane = root.closest("[data-workbench-pane]");
  return !pane || pane.getAttribute("data-workbench-pane-focused") === "true";
}

export function requestPromptFocus(findEditor: () => HTMLElement | null | undefined, options: {
  restoreSelection?: () => void;
  isCurrent?: () => boolean;
  transferBetweenPanes?: boolean;
  onSettled?: () => void;
} = {}) {
  let frame = 0;
  const observer = new MutationObserver(schedule);
  function cancel() {
    observer.disconnect();
    cancelAnimationFrame(frame);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(attempt);
  }
  function attempt() {
    frame = 0;
    if (options.isCurrent && !options.isCurrent()) {
      cancel();
      return;
    }
    const editor = findEditor();
    const dialogOpen = [...document.querySelectorAll<HTMLElement>(dialogSelector)]
      .some(dialog => !dialog.closest(closedDialogSelector) && dialog.getClientRects().length > 0);
    if (!editor || editor.closest("[inert], [hidden]") || dialogOpen) {
      observer.observe(document.body, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["contenteditable", "data-closed", "data-state", "data-workbench-pane-focused", "hidden", "inert", "open", "role"],
      });
      return;
    }
    cancel();
    const active = document.activeElement;
    const previousPrompt = options.transferBetweenPanes && active?.closest("[data-workbench-pane] [data-composer-editor]");
    if (editor.isConnected && active !== editor
      && (!active || !isTextEntry(active) || previousPrompt || active.closest(dialogSelector)?.closest(closedDialogSelector))) {
      options.restoreSelection?.();
      if (document.activeElement !== editor) editor.focus({ preventScroll: true });
    }
    options.onSettled?.();
  }
  schedule();
  return cancel;
}

export function focusPromptSoon() {
  requestAnimationFrame(() => window.dispatchEvent(new Event("openwork:focusPrompt")));
}
