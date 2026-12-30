import { promptEditorSelector, requestPromptFocus } from "../surface/composer/prompt-focus";
import type { WorkbenchPane } from "./workbench-store";

export function focusPaneComposerSoon(pane: WorkbenchPane) {
  return requestPromptFocus(() => document.querySelector<HTMLElement>(
    `[data-workbench-pane="${pane}"][data-workbench-pane-focused="true"] ${promptEditorSelector}`,
  ), { transferBetweenPanes: true });
}
