/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { OfficeVisualReviewEnabled } from "../src/lib/target-provider";
import { MarkdownPreview } from "../src/react-app/domains/session/artifacts/preview";

let ownsDom = false;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeAll(() => {
  ownsDom = !GlobalRegistrator.isRegistered;
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

async function render(content: string, enabled: boolean, mermaidSource = false) {
  await act(async () => {
    root.render(
      <OfficeVisualReviewEnabled.Provider value={enabled}>
        <MarkdownPreview content={content} mermaidSource={mermaidSource} />
      </OfficeVisualReviewEnabled.Provider>,
    );
  });
}

const report = [
  "# Ticket volume",
  "Support requests fell by **8%** this month.",
  "## By channel",
  "| Channel | Requests |\n| --- | ---: |\n| Email | 120 |",
  "### Next steps",
  "- Review the backlog",
].join("\n\n");

test("gates the report layout without adding a title or toolbar and updates when content changes", async () => {
  await render(report, false);
  expect(host.querySelector(".artifact-markdown-reader")).toBeNull();
  expect(host.querySelector("[data-openwork-markdown-preview]")?.classList.contains("p-4")).toBe(true);

  await render(report, true);
  const reader = host.querySelector(".artifact-markdown-reader > .markdown-content");
  expect(reader).not.toBeNull();
  expect(Array.from(host.querySelectorAll("h1, h2, h3"), (heading) => heading.textContent)).toEqual([
    "Ticket volume", "By channel", "Next steps",
  ]);
  expect(host.querySelector("[role=toolbar], button")).toBeNull();
  expect(reader?.querySelector("strong")?.textContent).toBe("8%");
  expect(reader?.querySelector("li")?.textContent).toBe("Review the backlog");
  expect(reader?.querySelector("[data-openwork-table-scroll] table th[style]")?.getAttribute("style")).toContain("text-align: right");
  expect(reader?.querySelector("table tbody td:nth-child(2)")?.textContent).toBe("120");

  await render("# Revised report", true);
  expect(host.querySelector("h1")?.textContent).toBe("Revised report");
  expect(host.querySelector("table")).toBeNull();
});

test("keeps report image captions and explicit links without mounting resource URLs", async () => {
  const content = [
    "![Daily volume][chart]",
    "[Source](https://example.test/source)",
    '[chart]: //example.test/chart.png',
    '<img data-openwork-shiki="true" alt="Raw chart" src="https://example.test/raw.png" srcset="https://example.test/large.png">',
    '<div data-openwork-shiki="true" style="background-image: url(https://example.test/raw.png)">Notes</div>',
  ].join("\n\n");
  await render(content, true);
  expect(host.querySelector(".markdown-content p")?.textContent).toBe("Daily volume");
  expect(host.textContent).toContain("Raw chart");
  expect(host.querySelector("img, [src], [srcset], [style*='url(']")).toBeNull();
  expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.test/source");
});

test("keeps source controls for embedded Mermaid and the dedicated diagram preview", async () => {
  const source = 'flowchart TD\nA --> B\nclick A "https://example.test/"';
  await render(`# Process\n\n![Process notes](https://example.test/process.png)\n\n\`\`\`mermaid\n${source}\n\`\`\``, true);
  expect(host.querySelector(".artifact-markdown-reader [data-openwork-mermaid-source]")?.textContent).toBe(source);
  expect(host.querySelector("[data-openwork-mermaid-view=source]")?.textContent).toBe("Source");

  const diagramWithBackticks = `${source}\nB[\`\`\`\` example]`;
  await render(diagramWithBackticks, true, true);
  expect(host.querySelector(".artifact-markdown-reader")).toBeNull();
  expect(host.querySelector("[data-openwork-mermaid-artifact] [data-openwork-mermaid-source]")?.textContent).toBe(diagramWithBackticks);
});
