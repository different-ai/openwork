import { describe, expect, test } from "bun:test";
import { Parser } from "htmlparser2";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { compile } from "tailwindcss";

import {
  createStreamingMarkdownRenderer,
  renderHighlightedMarkdownHtml,
  renderMarkdownHtml,
  type MarkdownPresentation,
} from "../src/components/markdown/markdown-primitive";

const SAMPLE_MARKDOWN = [
  "# Top Heading",
  "",
  "## Section Heading",
  "",
  "### Subsection Heading",
  "",
  "#### Fourth Heading",
  "",
  "##### Fifth Heading",
  "",
  "###### Sixth Heading",
  "",
  "First synthetic paragraph explaining the summary.",
  "",
  "Second synthetic paragraph with **bold** and *italic* emphasis.",
  "",
  "- Tight bullet one",
  "- Tight bullet two",
  "",
  "Bridge paragraph before loose unordered list.",
  "",
  "- Loose bullet one",
  "",
  "- Loose bullet two",
  "",
  "1. First ordered step",
  "2. Second ordered step",
  "",
  "Bridge paragraph before loose ordered list.",
  "",
  "1. Loose ordered step one",
  "",
  "2. Loose ordered step two",
  "",
  "> Synthetic quoted line for verification.",
  "",
  "```ts",
  "const value = 42;",
  "```",
  "",
  "```mermaid",
  "graph TD",
  "  A[Start] --> B[End]",
  "```",
  "",
  "---",
  "",
  "| Column A | Column B |",
  "| --- | --- |",
  "| Alpha | Beta |",
  "",
  "![Remote illustration](https://example.com/diagram.png)",
  "",
  "![Local illustration](./assets/preview.png)",
  "",
  "[Remote clip](https://example.com/clip.mp4)",
  "",
  "`./clips/demo.mp4`",
].join("\n");

type ParsedElement = {
  tag: string;
  attributes: Record<string, string>;
  classes: string[];
};

function parseElements(html: string): ParsedElement[] {
  const elements: ParsedElement[] = [];
  const parser = new Parser({
    onopentag(tag, attributes) {
      const classes = (attributes.class ?? "").split(/\s+/).filter(Boolean);
      elements.push({ tag, attributes, classes });
    },
  });
  parser.end(html);
  return elements;
}

const LOGICAL_VERTICAL_MARGIN = /(?:^|:)-?(?:my|mbs|mbe)-/;

async function compileTailwindUtilities(candidates: string[]): Promise<string> {
  const require = createRequire(import.meta.url);
  const entryPath = require.resolve("tailwindcss/index.css");
  const entryCss = await readFile(entryPath, "utf8");
  const compiler = await compile(entryCss, {
    base: dirname(entryPath),
    loadStylesheet: async (id, base) => {
      const stylesheetPath = resolve(base, id);
      return {
        path: stylesheetPath,
        base: dirname(stylesheetPath),
        content: await readFile(stylesheetPath, "utf8"),
      };
    },
  });
  return compiler.build(candidates);
}

describe("markdown physical vertical margins", () => {
  const presentations: MarkdownPresentation[] = ["chat", "surface", "remote"];

  for (const presentation of presentations) {
    test(`${presentation} markdown emits physical mt-*/mb-* classes and zero my-* classes`, () => {
      const html = renderMarkdownHtml(SAMPLE_MARKDOWN, presentation);
      const elements = parseElements(html);
      const allClasses = elements.flatMap((element) => element.classes);

      const logicalClasses = allClasses.filter((cls) => LOGICAL_VERTICAL_MARGIN.test(cls));
      expect(logicalClasses).toEqual([]);

      const byTag = (tag: string) => elements.filter((element) => element.tag === tag);

      expect(byTag("h1")[0]?.classes).toContain("mt-5");
      expect(byTag("h1")[0]?.classes).toContain("mb-5");
      expect(byTag("h2")[0]?.classes).toContain("mt-4");
      expect(byTag("h2")[0]?.classes).toContain("mb-4");
      for (const headingTag of ["h3", "h4", "h5", "h6"]) {
        expect(byTag(headingTag)[0]?.classes).toContain("mt-3");
        expect(byTag(headingTag)[0]?.classes).toContain("mb-3");
      }

      const paragraphs = byTag("p").filter((el) => !("data-openwork-mermaid-status" in el.attributes));
      expect(paragraphs.length).toBeGreaterThanOrEqual(4);
      for (const paragraph of paragraphs) {
        expect(paragraph.classes).toContain("mt-3");
        expect(paragraph.classes).toContain("mb-3");
      }

      expect(byTag("ul").length).toBe(2);
      for (const list of byTag("ul")) {
        expect(list.classes).toContain("mt-3");
        expect(list.classes).toContain("mb-3");
      }

      expect(byTag("ol").length).toBe(2);
      for (const list of byTag("ol")) {
        expect(list.classes).toContain("mt-3");
        expect(list.classes).toContain("mb-3");
      }

      expect(byTag("li").length).toBe(8);
      for (const item of byTag("li")) {
        expect(item.classes).toContain("mt-1");
        expect(item.classes).toContain("mb-1");
      }

      const blockquote = byTag("blockquote")[0];
      expect(blockquote?.classes).toContain("mt-4");
      expect(blockquote?.classes).toContain("mb-4");

      const hr = byTag("hr")[0];
      expect(hr?.classes).toContain("mt-6");
      expect(hr?.classes).toContain("mb-6");

      const mermaid = elements.find((el) => "data-openwork-mermaid" in el.attributes);
      expect(mermaid?.classes).toContain("mt-4");
      expect(mermaid?.classes).toContain("mb-4");

      if (presentation === "surface") {
        const tableScroll = elements.find((el) => "data-openwork-table-scroll" in el.attributes);
        expect(tableScroll?.classes).toContain("mt-4");
        expect(tableScroll?.classes).toContain("mb-4");

        const codePre = byTag("pre").find((el) => !("data-openwork-mermaid-source" in el.attributes));
        expect(codePre?.classes).toContain("mt-4");
        expect(codePre?.classes).toContain("mb-4");

        const images = byTag("img");
        expect(images.length).toBe(2);
        for (const image of images) {
          expect(image.classes).toContain("mt-4");
          expect(image.classes).toContain("mb-4");
        }
      } else {
        const tableWrapper = elements.find((el) => "data-openwork-table" in el.attributes);
        expect(tableWrapper?.classes).toContain("mt-4");
        expect(tableWrapper?.classes).toContain("mb-4");

        const codeBlock = elements.find((el) => "data-openwork-code-block" in el.attributes);
        expect(codeBlock?.classes).toContain("mt-4");
        expect(codeBlock?.classes).toContain("mb-4");

        if (presentation === "chat") {
          const imagePreviews = elements.filter((el) => "data-openwork-image-preview" in el.attributes);
          expect(imagePreviews.length).toBe(2);
          for (const preview of imagePreviews) {
            expect(preview.classes).toContain("mt-4");
            expect(preview.classes).toContain("mb-4");
          }

          const videos = elements.filter((el) => "data-openwork-video" in el.attributes);
          expect(videos.length).toBe(2);
          for (const video of videos) {
            expect(video.classes).toContain("mt-3");
            expect(video.classes).toContain("mb-3");
          }
        }
      }
    });

    test(`${presentation} highlighted and streamed markdown emit zero logical vertical margin classes`, async () => {
      const highlightedHtml = await renderHighlightedMarkdownHtml(SAMPLE_MARKDOWN, presentation);
      const highlightedElements = parseElements(highlightedHtml);
      expect(
        highlightedElements.flatMap((el) => el.classes).filter((cls) => LOGICAL_VERTICAL_MARGIN.test(cls)),
      ).toEqual([]);

      const shikiContainer = highlightedElements.find((el) => el.attributes["data-openwork-shiki"] === "true");
      expect(shikiContainer?.classes).toContain("mt-4");
      expect(shikiContainer?.classes).toContain("mb-4");

      const streamer = createStreamingMarkdownRenderer(presentation);
      const streamedHtml = streamer.render(SAMPLE_MARKDOWN).map((block) => block.__html).join("");
      const streamedElements = parseElements(streamedHtml);
      expect(
        streamedElements.flatMap((el) => el.classes).filter((cls) => LOGICAL_VERTICAL_MARGIN.test(cls)),
      ).toEqual([]);
    });
  }

  test("expanded table dialog overrides physical margins instead of my-0", () => {
    const source = readFileSync(new URL("../src/components/markdown/markdown.tsx", import.meta.url), "utf8");
    const dialog = source.match(/<DialogContent className="([^"]+)">\s*<DialogTitle className="sr-only">\{t\("chat\.table"\)\}<\/DialogTitle>([\s\S]*?)<\/DialogContent>/);
    const markdownClasses = dialog?.[2].match(/className="([^"]+)"/)?.[1].split(/\s+/) ?? [];

    expect(markdownClasses).toContain("[&_[data-openwork-table]]:mt-0");
    expect(markdownClasses).toContain("[&_[data-openwork-table]]:mb-0");
    expect(markdownClasses).not.toContain("[&_[data-openwork-table]]:my-0");
  });

  test("Tailwind CSS v4 compiles markdown margin utilities to physical margin-top/margin-bottom and not margin-block", async () => {
    const renderedClasses = new Set<string>();
    for (const presentation of presentations) {
      const syncHtml = renderMarkdownHtml(SAMPLE_MARKDOWN, presentation);
      const highlightedHtml = await renderHighlightedMarkdownHtml(SAMPLE_MARKDOWN, presentation);
      for (const element of [...parseElements(syncHtml), ...parseElements(highlightedHtml)]) {
        for (const cls of element.classes) {
          renderedClasses.add(cls);
        }
      }
    }

    const compiledRenderedCss = await compileTailwindUtilities([...renderedClasses]);
    const utilitiesSection = compiledRenderedCss.slice(compiledRenderedCss.indexOf("@layer utilities"));

    expect(utilitiesSection).toContain(".mt-1");
    expect(utilitiesSection).toContain(".mb-1");
    expect(utilitiesSection).toContain(".mt-3");
    expect(utilitiesSection).toContain(".mb-3");
    expect(utilitiesSection).toContain(".mt-4");
    expect(utilitiesSection).toContain(".mb-4");
    expect(utilitiesSection).toContain(".mt-5");
    expect(utilitiesSection).toContain(".mb-5");
    expect(utilitiesSection).toContain(".mt-6");
    expect(utilitiesSection).toContain(".mb-6");
    expect(utilitiesSection).toMatch(/\.mt-3\s*\{\s*margin-top:\s*calc\(var\(--spacing\)\s*\*\s*3\);?\s*\}/);
    expect(utilitiesSection).toMatch(/\.mb-3\s*\{\s*margin-bottom:\s*calc\(var\(--spacing\)\s*\*\s*3\);?\s*\}/);
    expect(utilitiesSection).not.toContain("margin-block");

    // Sanity check: confirm Tailwind CSS v4 actually compiles my-3 to margin-block,
    // so the negative assertion above would fail if my-* were reintroduced.
    const logicalComparisonCss = await compileTailwindUtilities(["my-3"]);
    expect(logicalComparisonCss).toContain("margin-block");
  });
});
