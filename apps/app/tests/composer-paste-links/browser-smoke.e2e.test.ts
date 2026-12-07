import { expect } from "vitest";
import { test, attachSurface, screenshot } from "@openwork/testkit";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a protocol object");
  return Object.fromEntries(Object.entries(value));
}

async function protocol(cdpUrl: string) {
  const targets: unknown = await (await fetch(`${cdpUrl}/json/list`)).json();
  if (!Array.isArray(targets)) throw new Error("Missing browser targets");
  const page = targets.map(record).find((entry) => entry.type === "page" && String(entry.url).startsWith("http://127.0.0.1:"));
  if (!page || typeof page.webSocketDebuggerUrl !== "string") throw new Error("Missing isolated app page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let nextId = 0;
  let enabled = false;
  let featureRequests = 0;
  let pageLoads = 0;
  const featureResponses: { enabled: boolean; method: string; url: string }[] = [];
  const errors: string[] = [];
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Protocol timeout: ${method}`)); }, 15_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  socket.onmessage = (event) => {
    const message = record(JSON.parse(String(event.data)));
    if (typeof message.id === "number") {
      const call = pending.get(message.id);
      if (!call) return;
      clearTimeout(call.timer);
      pending.delete(message.id);
      if (message.error) call.reject(new Error(JSON.stringify(message.error)));
      else call.resolve(message.result);
      return;
    }
    if (message.method === "Runtime.exceptionThrown") {
      const details = record(record(message.params).exceptionDetails);
      const exception = details.exception ? record(details.exception) : {};
      errors.push(String(exception.description ?? details.text).split("\n").slice(0, 2).join("\n"));
      return;
    }
    if (message.method === "Page.loadEventFired") { pageLoads++; return; }
    if (message.method !== "Fetch.requestPaused") return;
    const params = record(message.params);
    const request = record(params.request);
    const responseValue = enabled;
    void send("Fetch.fulfillRequest", {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [
        { name: "Content-Type", value: "application/json" },
        { name: "Access-Control-Allow-Origin", value: new URL(String(page.url)).origin },
        { name: "Access-Control-Allow-Credentials", value: "true" },
        { name: "Access-Control-Allow-Headers", value: "content-type,x-openwork-org-id" },
        { name: "Access-Control-Allow-Methods", value: "GET,OPTIONS" },
      ],
      body: Buffer.from(JSON.stringify(request.method === "OPTIONS" ? {} : { features: { composerPasteLinks: enabled } })).toString("base64"),
    }).then(() => { featureRequests++; featureResponses.push({ enabled: responseValue, method: String(request.method), url: new URL(String(request.url)).origin + new URL(String(request.url)).pathname }); }).catch((error: unknown) => errors.push(error instanceof Error ? error.message : String(error)));
  };
  await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("Cannot connect to isolated Chrome")); });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/v1/features", requestStage: "Request" }] });
  const evaluate = async (expression: string) => {
    const result = record(await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }));
    if (result.exceptionDetails) throw new Error("Browser evaluation failed");
    return record(result.result).value;
  };
  return {
    send, evaluate, errors, featureResponses, requests: () => featureRequests, loads: () => pageLoads,
    setEnabled: (value: boolean) => { enabled = value; },
    close: async () => {
      await send("Fetch.disable");
      socket.close();
      for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error("Browser connection closed")); }
      pending.clear();
    },
  };
}

const editorText = '(() => { const editor = document.querySelector("[data-composer-editor]"); return !editor ? null : !editor.textContent ? "" : [...editor.children].map(paragraph => paragraph.innerText).join("\\n"); })()';
function paste(plainText: string, html: string) {
  return `(() => {
    const editor = document.querySelector("[data-composer-editor]");
    if (!editor) throw new Error("Missing real app composer");
    editor.focus();
    const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(plainText)});
    data.setData("text/html", ${JSON.stringify(html)});
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
    return event.defaultPrevented;
  })()`;
}

test("real app: normal paste keeps links only when enabled, with plain-text and folded-paste recovery", async ({ evidence }) => {
  const cdpUrl = process.env.OPENWORK_PASTE_CDP_URL;
  if (!cdpUrl) throw new Error("Start the isolated dev-app-web world and set OPENWORK_PASTE_CDP_URL to its CDP URL");
  const connection = await protocol(cdpUrl);
  await using surface = await attachSurface({ name: "composer-paste-links-browser", kind: "chrome", hostKind: "local", cdpUrl });
  const ready = () => expect.poll(() => connection.evaluate('Boolean(document.querySelector("[data-composer-editor]"))'), { timeout: 30_000 }).toBe(true);
  const reload = async () => {
    const before = connection.loads();
    await connection.send("Page.reload", { ignoreCache: true });
    await expect.poll(connection.loads, { timeout: 30_000 }).toBeGreaterThan(before);
    await ready();
    await connection.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await connection.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };
  const appendPaste = async (text: string, html: string) => {
    await connection.evaluate('(() => { const editor = document.querySelector("[data-composer-editor]"); editor.focus(); const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event("selectionchange")); return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))); })()');
    const result = await connection.evaluate(paste(text, html));
    expect(result).toBe(true);
  };
  const plain = "Read the Guide before starting.";
  const html = 'Read the <a href="https://example.com/guide">Guide</a> before starting.';
  try {
    await reload();
    await expect.poll(connection.requests, { timeout: 30_000 }).toBeGreaterThan(0);
    const initialText = await connection.evaluate(editorText);
    expect(typeof initialText).toBe("string");
    let expected = `${initialText}${plain}`;
    await appendPaste(plain, html);
    await expect.poll(() => connection.evaluate(editorText)).toBe(expected);
    evidence.recordAssertionEvidence("Flag off keeps the original plain-text paste", plain, await connection.evaluate(editorText) === expected);
    await screenshot(surface, { caption: "Flag off: the real composer keeps the original visible text without a restored destination." });

    connection.setEnabled(true);
    const before = connection.requests();
    await reload();
    await expect.poll(connection.requests, { timeout: 30_000 }).toBeGreaterThan(before);
    expect(connection.featureResponses.some((response) => response.enabled && response.method === "GET")).toBe(true);
    const markdown = "Read the [Guide](https://example.com/guide) before starting.";
    const beforeRichPaste = expected;
    await appendPaste(plain, html);
    await expect.poll(() => connection.evaluate(editorText)).toBe(beforeRichPaste + markdown);
    evidence.recordAssertionEvidence("Flag on restores the label and destination in the real composer", markdown, await connection.evaluate(editorText) === beforeRichPaste + markdown);
    await screenshot(surface, { caption: "Flag on: the same browser paste keeps Guide and its destination as Markdown, with a plain-text action." });
    await connection.evaluate('(() => { const action = [...document.querySelectorAll("button")].find(button => button.textContent === "Paste as plain text"); if (!action) throw new Error("Missing revert action"); action.click(); })()');
    expected = beforeRichPaste + plain;
    await expect.poll(() => connection.evaluate(editorText)).toBe(expected);

    await appendPaste(plain, "");
    expected += plain;
    await expect.poll(() => connection.evaluate(editorText)).toBe(expected);
    const lines = Array.from({ length: 40 }, (_, index) => `Guide ${index}`);
    const pageHtml = lines.map((label, index) => `<a href="https://example.com/${index}">${label}</a>`).join("<br>");
    await appendPaste(lines.join("\n"), pageHtml);
    await expect.poll(() => connection.evaluate('document.querySelector("[data-composer-editor]")?.textContent ?? ""')).toContain("40 links");
    await screenshot(surface, { caption: "A long paste folds into the real composer chip with 40 restored links." });
    await connection.evaluate('(() => { const toast = [...document.querySelectorAll("[data-sonner-toast]")].find(item => item.textContent.includes("Kept 40 links")); const action = toast && [...toast.querySelectorAll("button")].find(button => button.textContent === "Paste as plain text"); if (!action) throw new Error("Missing folded-paste revert"); action.click(); })()');
    await expect.poll(() => connection.evaluate(editorText)).toBe(expected + lines.join("\n"));
    evidence.recordAssertionEvidence("Folded-paste recovery restores all original lines and preserves the previous draft", `${lines.length} original lines`, await connection.evaluate(editorText) === expected + lines.join("\n"));
    expect(connection.errors).toEqual([]);
  } finally {
    await connection.close();
  }
});
