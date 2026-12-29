import { describe, expect, test } from "bun:test";
import { Parser } from "htmlparser2";
import { readFileSync } from "node:fs";

import { createStreamingMarkdownRenderer, renderHighlightedMarkdownHtml, renderMarkdownHtml } from "../src/components/markdown/markdown-primitive";

const TABLE = "| PR | Status |\n| --- | --- |\n| [#5138](https://github.com/different-ai/openwork/pull/5138) | \"Ready\" |";

function expectScrollableTable(html: string, presentation: "chat" | "remote" | "surface") {
  const elements: { tag: string; attributes: Record<string, string>; parent: number | undefined }[] = [];
  const stack: number[] = [];
  const parser = new Parser({
    onopentag(tag, attributes) {
      elements.push({ tag, attributes, parent: stack.at(-1) });
      stack.push(elements.length - 1);
    },
    onclosetag() { stack.pop(); },
  });
  parser.end(html);

  const scrolls = elements.filter((element) => "data-openwork-table-scroll" in element.attributes);
  expect(scrolls.length).toBe(1);
  const scroll = scrolls[0];
  const table = elements.find((element) => element.tag === "table");
  expect(scroll?.attributes.class?.split(" ")).toContain("overflow-x-auto");
  expect(scroll?.attributes.class?.split(" ")).toContain("overscroll-x-contain");
  expect(table?.parent).toBe(elements.findIndex((element) => element === scroll));
  expect(table?.attributes.class).toBe("w-full border-collapse");
  expect(scroll?.attributes.tabindex).toBeUndefined();
  expect(scroll?.attributes.role).toBeUndefined();

  const wrapper = elements.find((element) => "data-openwork-table" in element.attributes);
  const button = elements.find((element) => "data-openwork-table-expand" in element.attributes);
  if (presentation === "surface") {
    expect(wrapper).toBeUndefined();
    expect(button).toBeUndefined();
    expect(scroll?.attributes.class).toBe("mt-4 mb-4 overflow-x-auto overscroll-x-contain");
    return;
  }

  expect(wrapper?.attributes.class).toBe("group/table relative mt-4 mb-4");
  const children = elements.filter((element) => element.parent === elements.findIndex((candidate) => candidate === wrapper));
  expect(children.map((element) => element.tag)).toEqual(["button", "div"]);
  expect(children[0]).toBe(button);
  expect(children[1]).toBe(scroll);
  expect(scroll?.attributes.class).toBe("overflow-x-auto overscroll-x-contain");
  expect(button?.attributes.class?.split(" ")).toContain("absolute");
  expect(button?.attributes.class?.split(" ")).toContain("right-1.5");
  expect(button?.attributes.class?.split(" ")).toContain("top-1.5");
  expect(button?.attributes["aria-label"]).toBe("Expand table");
  expect(button?.attributes["data-openwork-table-expand"]).toBe(TABLE);
}

describe("markdown table scrolling", () => {
  test("the expanded table dialog owns scrolling on both axes", () => {
    const source = readFileSync(new URL("../src/components/markdown/markdown.tsx", import.meta.url), "utf8");
    const dialog = source.match(/<DialogContent className="([^"]+)">\s*<DialogTitle className="sr-only">\{t\("chat\.table"\)\}<\/DialogTitle>([\s\S]*?)<\/DialogContent>/);
    const contentClasses = dialog?.[1].split(" ");
    const markdownClasses = dialog?.[2].match(/className="([^"]+)"/)?.[1].split(" ");

    expect(contentClasses).toContain("block");
    expect(contentClasses).toContain("max-h-[90vh]");
    expect(contentClasses).toContain("overflow-auto");
    expect(contentClasses).toContain("lg:w-[min(96vw,1400px)]");
    expect(markdownClasses).toContain("[&_[data-openwork-table-scroll]]:overflow-visible");
    expect(markdownClasses).toContain("[&_[data-openwork-table-expand]]:hidden");
  });

  for (const presentation of ["chat", "remote", "surface"] as const) {
    test(`${presentation} tables contain overflow without scrolling their expand button`, () => {
      const html = renderMarkdownHtml(`Before\n\n${TABLE}\n\nAfter`, presentation);
      expectScrollableTable(html, presentation);
      expect(html).toContain('href="https://github.com/different-ai/openwork/pull/5138"');
      expect(html).toContain(">Before</p>");
      expect(html).toContain(">After</p>");
    });

    test(`${presentation} highlighted tables keep the same scroll structure`, async () => {
      expectScrollableTable(await renderHighlightedMarkdownHtml(TABLE, presentation), presentation);
    });

    test(`${presentation} streamed tables keep the same scroll structure`, () => {
      const renderer = createStreamingMarkdownRenderer(presentation);
      renderer.render(TABLE.slice(0, TABLE.lastIndexOf("\n")));
      expectScrollableTable(renderer.render(TABLE).map((block) => block.__html).join(""), presentation);
    });
  }
});
