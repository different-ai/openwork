import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";

import { decorateGitHubReferences } from "../src/components/markdown/github-references";
import {
  CODE_RUN_BUTTON_HTML,
  renderMarkdownHtml,
} from "../src/components/markdown/markdown-primitive";

const ownedDom = !GlobalRegistrator.isRegistered;

beforeAll(() => {
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
});

afterAll(async () => {
  if (ownedDom) await GlobalRegistrator.unregister();
});

const SAMPLE_MARKDOWN = [
  "Intro paragraph with [Docs](https://example.com/guide), [PR](https://github.com/different-ai/openwork/pull/123), and [notes.md](./docs/notes.md).",
  "",
  "> Quoted sentence that should remain selectable.",
  "",
  "```bash",
  "echo hello",
  "```",
  "",
  "```mermaid",
  "graph TD",
  "  A --> B",
  "```",
  "",
  "| Col A | Col B |",
  "| --- | --- |",
  "| 1 | 2 |",
].join("\n");

describe("markdown and reply helper chrome exclude themselves from native selection copy", () => {
  test("every markdown helper control and decorative icon carries select-none while prose stays selectable", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdownHtml(SAMPLE_MARKDOWN, "chat");
    const codeBlock = root.querySelector("[data-openwork-code-block]");
    expect(codeBlock).not.toBeNull();
    codeBlock?.insertAdjacentHTML("afterbegin", CODE_RUN_BUTTON_HTML);
    decorateGitHubReferences(root);

    const helperSelectors = [
      "[data-openwork-quote-copy]",
      "[data-openwork-code-copy]",
      "[data-openwork-code-wrap]",
      "[data-openwork-code-run-button]",
      "[data-openwork-table-expand]",
      "[data-openwork-link-chevron]",
      'a[data-openwork-link-href="./docs/notes.md"] > svg',
      'a[href="https://example.com/guide"] > img[aria-hidden="true"]',
      "svg[data-github-reference-glyph]",
      "[data-openwork-mermaid] > div:first-child",
      "[data-openwork-mermaid-status]",
    ];

    for (const selector of helperSelectors) {
      const element = root.querySelector(selector);
      expect(element, `Expected helper element for ${selector}`).not.toBeNull();
      expect(element?.classList.contains("select-none"), `Expected select-none on ${selector}`).toBe(true);
    }

    const selectableSelectors = [
      "p",
      "blockquote p",
      "pre[data-openwork-code-scroll] code",
      "pre[data-openwork-mermaid-source] code",
      "table td",
      'a[data-openwork-link-href="./docs/notes.md"]',
    ];
    for (const selector of selectableSelectors) {
      const element = root.querySelector(selector);
      expect(element, `Expected selectable content for ${selector}`).not.toBeNull();
      expect(element?.classList.contains("select-none"), `Did not expect select-none on ${selector}`).toBe(false);
    }
  });

  test("reply metadata chrome in message-list.tsx marks rails and footer select-none", () => {
    const source = readFileSync(new URL("../src/components/chat/message-list.tsx", import.meta.url), "utf8");
    expect(source).toContain('data-testid="completed-work-rail" data-completed-work-rail="open" className="mx-auto flex w-full max-w-3xl select-none px-2 md:px-10"');
    const trigger = source.slice(source.indexOf("function StepRun("), source.indexOf("</CollapsibleTrigger>", source.indexOf("function StepRun(")));
    expect(trigger).toMatch(/<CollapsibleTrigger\s+className=\{cn\("[^"]*\bselect-none\b/);
    expect(source).toContain('className="mx-auto flex w-full max-w-3xl select-none flex-wrap items-center gap-2 px-2 md:px-8"');
  });
});
