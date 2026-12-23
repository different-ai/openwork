export function focusPaneComposerSoon(pane: "primary" | "secondary", options: { root?: ParentNode; frames?: number } = {}) {
  const root = options.root ?? document;
  let left = options.frames ?? 30;
  let handle = 0;
  const tick = () => {
    const editor = root.querySelector<HTMLElement>(`[data-workbench-pane="${pane}"][data-workbench-pane-focused="true"] [data-composer-editor][contenteditable="true"]`)
      ?? root.querySelector<HTMLElement>(`[data-workbench-pane="${pane}"] [data-composer-editor][contenteditable="true"]`);
    if (editor) {
      editor.focus({ preventScroll: true });
      return;
    }
    left -= 1;
    if (left > 0) handle = requestAnimationFrame(tick);
  };
  handle = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(handle);
}
