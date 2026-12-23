import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { createBrowserTaskHost } from "./browser-task.mjs";

// Opt in to real Chromium without adding a browser binary to package installs.
const chromium = process.env.OPENWORK_TEST_CHROMIUM;
test("styled upload labels attach approved files through the real browser host", { skip: !chromium, timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "browser-upload-"));
  const child = spawn(chromium, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-port=0", `--user-data-dir=${directory}`, "about:blank"], { stdio: "ignore" });
  const server = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><title>Upload a document</title>
      <style>input[type=file]{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}label{display:inline-block;padding:20px;background:#ddd}</style>
      <input type="file" id="document"><label for="document"><span>Choose document</span></label>
      <label>Choose nested document<input type="file" id="nested"></label>
      <output id="result"></output>
      <script>document.getElementById('document').onchange=async e=>document.getElementById('result').textContent=await e.target.files[0].text()</script>`);
  });
  let socket;
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { port = Number((await readFile(join(directory, "DevToolsActivePort"), "utf8")).split("\n")[0]); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(port, "Chromium starts");
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    const pending = new Map(), listeners = new Set(); let nextId = 0;
    socket.addEventListener("message", event => {
      const message = JSON.parse(event.data);
      if (message.id) { const waiter = pending.get(message.id); pending.delete(message.id); message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result); }
      else for (const listener of listeners) listener({}, message.method, message.params);
    });
    const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
    const url = `http://127.0.0.1:${server.address().port}/`;
    await command("Page.enable");
    await command("Page.navigate", { url });
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await command("Runtime.evaluate", { expression: "document.readyState==='complete' && !!document.querySelector('label')", returnByValue: true })).result.value) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const { frameTree } = await command("Page.getFrameTree");
    const { executionContextId } = await command("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "upload-test" });
    const contents = {
      isDestroyed: () => false, isLoading: () => false, getURL: () => url, getTitle: () => "Upload a document",
      async executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
        const response = await command("Runtime.evaluate", { expression: code, contextId: executionContextId, returnByValue: true, awaitPromise: true });
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
        return response.result.value;
      },
      debugger: { isAttached: () => true, on: (_event, listener) => listeners.add(listener), removeListener: (_event, listener) => listeners.delete(listener), sendCommand: command },
    };
    const tab = { tabId: "upload", webMcpRevision: 1, webMcpToolCount: 0, view: { webContents: contents } };
    const file = join(directory, "document.txt"); await writeFile(file, "Approved document contents");
    let approvals = 0;
    const host = createBrowserTaskHost({
      getTab: () => tab, tabsFor: () => [tab], ownerOf: () => "upload-session", activeFor: () => "upload", isVisible: () => true,
      allowed: async () => true, enabled: () => true, changed: () => {},
      siteTools: async () => ({ ok: true, tools: [] }), runSiteTool: async () => ({ ok: true }),
      approveFiles: async (_session, request) => { approvals++; assert.deepEqual(request.files, [file]); return true; },
      checkFiles: async files => { assert.deepEqual(files, [file]); await readFile(file); },
    });
    const request = (operation, args) => host.request({ sessionId: "upload-session", operation, args });
    const observation = await request("observe", { mode: "interactive" });
    assert.equal(observation.ok, true);
    const label = observation.elements.find(item => item.role === "button" && item.name === "Choose document");
    assert.ok(label, "a styled file label has a usable upload ref");
    assert.equal(label.type, "file");
    assert.ok(observation.elements.some(item => item.role === "button" && item.name === "Choose nested document" && item.type === "file"));
    const receipt = await request("act", { observationId: observation.observationId, actions: [{ type: "attach", ref: label.ref, files: [file] }] });
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    assert.equal(approvals, 1);
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await command("Runtime.evaluate", { expression: "document.getElementById('result').textContent", returnByValue: true });
      if (result.result.value === "Approved document contents") return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail("the file reaches the page through its change event");
  } finally {
    socket?.close(); child.kill(); server.close();
    await once(child, "exit").catch(() => {});
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});
