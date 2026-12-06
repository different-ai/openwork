import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { markdownLivePreview } from "../src/react-app/domains/session/artifacts/markdown-live-preview";

test("live-preview table widgets contain margins without adding a second scroller", () => {
  const state = EditorState.create({ extensions: markdownLivePreview() });
  const css = state.facet(EditorView.styleModule).map((module) => module.getRules()).join("\n");
  const tableRule = css.match(/\.cm-md-table\s*\{([^}]*)\}/)?.[1];

  expect(tableRule).toBeDefined();
  expect(tableRule).toMatch(/display:\s*flow-root(?:;|$)/);
  expect(tableRule).toMatch(/contain:\s*inline-size(?:;|$)/);
  expect(tableRule).not.toMatch(/overflow(?:-x|-y)?:/);
});
