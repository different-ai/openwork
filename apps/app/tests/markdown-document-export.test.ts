import { afterAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  canPrintMarkdownDocument,
  printMarkdownDocument,
  renderedMarkdownText,
} from "../src/react-app/domains/session/artifacts/markdown-document-export";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

function preview(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

test("copies rendered text with structural breaks and without preview controls or Markdown syntax", () => {
  const root = preview(`<h1>Launch <em>plan</em></h1>
<p>Read <a href="/details">the details</a><br>before Friday.</p>
<ol start="3"><li>Review</li><li>Publish</li></ol>
<div><button>Copy code block</button><pre><code>first\n\n\n  second\n</code></pre></div>
<table><tbody><tr><td>Owner</td><td>Date</td></tr><tr><td>Riley</td><td>Friday</td></tr></tbody></table>
<span hidden>Not visible</span>`);
  expect(renderedMarkdownText(root)).toBe("Launch plan\n\nRead the details\nbefore Friday.\n\n3. Review\n4. Publish\n\nfirst\n\n\n  second\n\nOwner\tDate\nRiley\tFriday");
});

test("printing is only offered with browser print support", () => {
  const { print } = window;
  try {
    Reflect.set(window, "print", undefined);
    expect(canPrintMarkdownDocument("web")).toBe(false);
    Reflect.set(window, "print", () => {});
    expect(canPrintMarkdownDocument("web")).toBe(true);
    expect(canPrintMarkdownDocument("desktop")).toBe(false);
  } finally {
    Reflect.set(window, "print", print);
  }
});

test("prints only passive document markup in a sandbox, never the parent chat", () => {
  const chat = document.body.appendChild(preview("<p>Private chat</p>"));
  const root = preview(`<h1 style="background:url(https://example.invalid/tracker)">Launch plan</h1>
<p><a href="https://example.invalid/link">Details</a> <img src="https://example.invalid/image" alt="Schedule"></p>
<button>Run</button><script>untrusted()</script><iframe src="https://example.invalid/frame"></iframe>`);
  const parentPrint = spyOn(window, "print");
  let didPrint = false;
  let didRemove = false;
  const appendSpy = spyOn(document.body, "append").mockImplementation((...nodes) => {
    const frame = nodes[0] as HTMLIFrameElement;
    const printed = document.implementation.createHTMLDocument();
    const child = new EventTarget();
    Object.defineProperties(frame, {
      contentDocument: { value: printed },
      contentWindow: { value: child },
      remove: { value: () => { didRemove = true; } },
    });
    Reflect.set(child, "print", () => {
      didPrint = true;
      expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-modals");
      expect(printed.title).toBe("<Launch & plan>");
      expect(printed.querySelector("main h1")?.textContent).toBe("Launch plan");
      expect(printed.body.textContent).toContain("Details Schedule");
      expect(printed.body.textContent).not.toContain("Private chat");
      expect(printed.body.textContent).not.toContain("Run");
      expect(printed.body.querySelector("[href], [src], [style], img, iframe, script, button")).toBeNull();
      child.dispatchEvent(new Event("afterprint"));
    });
  });
  try {
    printMarkdownDocument(root, "<Launch & plan>");
    expect(didPrint).toBe(true);
    expect(parentPrint).not.toHaveBeenCalled();
    expect(didRemove).toBe(true);
  } finally {
    appendSpy.mockRestore();
    parentPrint.mockRestore();
    chat.remove();
  }
});
