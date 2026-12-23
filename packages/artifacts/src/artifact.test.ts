import { describe, expect, test } from "bun:test";
import {
  OPENWORK_APP_MEDIA_TYPE,
  THUMBNAIL_CSP,
  artifactKind,
  artifactLabel,
  artifactTitle,
  documentExcerpt,
  documentTitle,
  htmlTitle,
  openworkAppId,
  staticAppHtml,
  tabType,
  visualOfficeKind,
} from "./artifact";
import { answerAppRequest } from "./openwork-app";

describe("@openwork/artifacts classification", () => {
  test("visual Office routing requires an explicit opt-in and preserves legacy classification", () => {
    const file = (name: string) => ({ name, mediaType: "application/octet-stream" });
    for (const [name, kind] of [["deck.PPTX", "slides"], ["template.potx", "slides"], ["doc.docx", "document"], ["data.xlsx", "sheet"]] as const) {
      expect(visualOfficeKind(file(name))).toBeNull();
      expect(visualOfficeKind(file(name), false)).toBeNull();
      expect(visualOfficeKind(file(name), true)).toBe(kind);
    }
    expect(artifactLabel(file("template.potx"))).toBe("File");
    expect(artifactLabel(file("template.potx"), true)).toBe("Presentation");
    expect(visualOfficeKind(file("data.csv"), true)).toBeNull();
    expect(visualOfficeKind({ name: "deck.pptx", mediaType: OPENWORK_APP_MEDIA_TYPE }, true)).toBeNull();
  });

  test("classifies files and OpenWork Apps accurately", () => {
    expect(artifactKind({ name: "Pipeline Dashboard", mediaType: OPENWORK_APP_MEDIA_TYPE })).toBe("app");
    expect(artifactLabel({ name: "Pipeline Dashboard", mediaType: OPENWORK_APP_MEDIA_TYPE })).toBe("Artifact");
    expect(openworkAppId({ id: "app:cob_123", mediaType: OPENWORK_APP_MEDIA_TYPE })).toBe("cob_123");
    expect(openworkAppId({ id: "fl_123", mediaType: "text/html" })).toBeNull();

    expect(artifactKind({ name: "demo.html", mediaType: "text/html" })).toBe("html");
    expect(artifactLabel({ name: "demo.html", mediaType: "text/html" })).toBe("Web page");
    expect(artifactKind({ name: "deck.pptx", mediaType: "application/octet-stream" })).toBe("slides");
    expect(artifactKind({ name: "memo.docx", mediaType: "application/octet-stream" })).toBe("document");
    expect(artifactKind({ name: "deals.xlsx", mediaType: "application/octet-stream" })).toBe("sheet");
    expect(artifactKind({ name: "outreach.csv", mediaType: "text/csv" })).toBe("csv");
    expect(artifactKind({ name: "notes.md", mediaType: "text/markdown" })).toBe("markdown");
    expect(artifactKind({ name: "report.pdf", mediaType: "application/pdf" })).toBe("pdf");
    expect(artifactKind({ name: "chart.png", mediaType: "image/png" })).toBe("image");
  });

  test("extracts HTML titles and strips file extensions for display titles", () => {
    expect(htmlTitle("<html><head><title>Sales &amp; Pipeline</title></head><body>Hi</body></html>")).toBe("Sales & Pipeline");
    expect(artifactTitle({ name: "plan.html", mediaType: "text/html" }, "<title>Weekly Plan</title>")).toBe("Weekly Plan");
    expect(artifactTitle({ name: "Weekly Plan.pdf", mediaType: "application/pdf" })).toBe("Weekly Plan");
    expect(artifactTitle({ name: "Q4.Sales.App", mediaType: OPENWORK_APP_MEDIA_TYPE })).toBe("Q4.Sales.App");
  });

  test("maps safe blob MIME types for new-tab viewing", () => {
    expect(tabType("report.pdf")).toBe("application/pdf");
    expect(tabType("photo.png")).toBe("image/png");
    expect(tabType("index.html")).toBeNull();
    expect(tabType("archive.zip")).toBeNull();
  });

  test("returns null from staticAppHtml when DOMParser is absent", () => {
    expect(staticAppHtml("<html><body><p>Hello world from an artifact</p></body></html>", null)).toBeNull();
    expect(THUMBNAIL_CSP).toContain("default-src 'none'");
  });
});

describe("document titles and excerpts", () => {
  test("reads an actual Markdown heading, not front matter or example code", () => {
    const content = "\uFEFF---\r\ntitle: Hidden metadata\r\n---\r\n```md\r\n# Example only\r\n```\r\n## **Weekly** [plan](/private/internal.md) &amp; notes ##";
    expect(documentTitle("fallback.md", content)).toBe("Weekly plan & notes");
    expect(documentTitle("fallback.md", "Launch **plan**\n==========")).toBe("Launch plan");
  });

  test("humanizes filename stems without exposing parent folders", () => {
    expect(documentTitle("/private/work/weekly_plan-v2.md", "No heading here.")).toBe("Weekly plan v2");
    expect(documentTitle("C:\\private\\work\\Q4-results.DOCX", "# /private/internal.md")).toBe("Q4 results");
    expect(documentTitle("Release Notes")).toBe("Release Notes");
    expect(documentTitle("/private/work/")).toBe("Document");
  });

  test("takes readable prose without heading, code, markup, or path details", () => {
    const content = [
      "# Report", "", "~~~", "do_not_show()", "~~~", "", "    another_example()", "",
      "<!-- hidden -->", "", "Keep **this** [label](../private/report.md) and `C:\\private\\setup.ps1` review the notes.",
    ].join("\n");
    expect(documentExcerpt(content)).toBe("Keep this label and review the notes.");
    expect(documentExcerpt('"C:\\Private Folder\\data.xlsx"\n\n/private/report.md\n\n./workspace/report.md\n\nRead the summary.')).toBe("Read the summary.");
    expect(documentExcerpt("# No prose\n\n```\nexample()\n```\n\n`only_code`\n\n/private/data.xlsx")).toBe("");
    expect(documentExcerpt("- Read the *summary*.\n- Review the details.")).toBe("Read the summary.");
    expect(documentExcerpt("\n ")).toBe("");
  });

  test("bounds output and prefers to truncate at a word boundary", () => {
    const excerpt = documentExcerpt("A readable sentence with details. ".repeat(40));
    expect(excerpt.length).toBeLessThanOrEqual(200);
    expect(excerpt).toMatch(/[a-z.]…$/);
    const title = documentTitle("fallback.md", `# ${"😀".repeat(80)} Report`);
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title).toBe(`${"😀".repeat(59)}…`);
  });
});

describe("answerAppRequest", () => {
  test("answers initialize, initialized, tools/call, open-link, and refuses unsupported methods", async () => {
    const replies: unknown[] = [];
    const refusals: string[] = [];
    const notifications: Array<{ method: string; params: unknown }> = [];
    const openedLinks: string[] = [];
    const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

    const host = {
      opened: { structuredContent: { ready: true } },
      hostName: "OpenWork",
      theme: "dark" as const,
      callTool: async (name: string, args: Record<string, unknown>) => {
        toolCalls.push({ name, args });
        return { content: [{ type: "text", text: "ok" }] };
      },
      openLink: (url: string) => {
        openedLinks.push(url);
      },
    };
    const send = {
      reply: (result: unknown) => { replies.push(result); },
      refuse: (message: string) => { refusals.push(message); },
      notify: (method: string, params: unknown) => { notifications.push({ method, params }); },
    };

    await answerAppRequest({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26" } }, host, send);
    await answerAppRequest({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, host, send);
    await answerAppRequest({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_deals", arguments: { stage: "open" } } }, host, send);
    await answerAppRequest({ jsonrpc: "2.0", id: 3, method: "ui/open-link", params: { url: "https://openworklabs.com" } }, host, send);
    await answerAppRequest({ jsonrpc: "2.0", id: 4, method: "ui/open-link", params: { url: "javascript:alert(1)" } }, host, send);
    await answerAppRequest({ jsonrpc: "2.0", id: 5, method: "ui/send-message", params: { text: "nope" } }, host, send);

    expect(replies).toHaveLength(3);
    expect(notifications).toEqual([
      { method: "ui/notifications/tool-input", params: { arguments: { input: {} } } },
      { method: "ui/notifications/tool-result", params: { structuredContent: { ready: true } } },
    ]);
    expect(toolCalls).toEqual([{ name: "list_deals", args: { stage: "open" } }]);
    expect(openedLinks).toEqual(["https://openworklabs.com/"]);
    expect(refusals).toEqual(["Only web links can be opened.", "OpenWork does not support that request."]);
  });
});
