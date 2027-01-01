import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { buildDenAuthUrl } from "../src/app/lib/den";
import * as deployment from "../src/app/lib/openwork-deployment";
import { clearWebHandoffs, isHostedPhone, WEB_HANDOFF_PREFIX } from "../src/app/lib/gateway-runtime";
import { publishVerifiedDenIdentity } from "../src/react-app/kernel/den-auth-context";
import {
  captureCheckoutReturn, captureSlackReview, checkoutIntent, pendingCheckout, saveCheckout,
  saveVisitorDraft, slackReview, visitorDraft, writeWebHandoff, type WebCheckout,
} from "../src/react-app/kernel/web-chat-handoff";
import {
  claimComposerSessionDraftScope, persistableComposerDraftText, releaseComposerSessionDraftScope,
  useComposerStateStore, type ComposerSessionState,
} from "../src/react-app/domains/session/surface/composer-state-store";
import { cloudSessionDraftScope, getSessionDraft, saveSessionDraft, sessionDraftScopeKey } from "../src/react-app/domains/session/sync/draft-store";
import { restoreWebDraft, startWebDraftParts, webDraftsReady } from "../src/react-app/domains/session/sync/web-draft-parts";
import { createPastedTextChip, resolvePastedTextPlaceholders } from "../src/react-app/domains/session/surface/composer/pasted-text";

const ownDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const identity = { principalId: "author", organizationId: "team" };
const scope = cloudSessionDraftScope(identity)!;
const session = "ses_first";
const workspace = "cloud";
const key = sessionDraftScopeKey(scope, workspace, session);
const checkout: WebCheckout = {
  product: "inference", reference: crypto.randomUUID(), currency: "usd", interval: "month", unitAmount: 1000,
  quantity: 1, otherMonthlyTotal: 0, sessionId: "cs_fixture", chat: session,
};
const userAgent = (value: string) => Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
let stop: (() => void) | undefined;
let original: PropertyDescriptor | undefined;

beforeAll(() => {
  if (ownDom) GlobalRegistrator.register({ url: "https://web.example.test/" });
  original = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
});
beforeEach(() => {
  userAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)");
  window.__OPENWORK_GATEWAY__ = { version: 1 };
  publishVerifiedDenIdentity(identity);
  claimComposerSessionDraftScope(session, key);
  stop = startWebDraftParts();
});
afterEach(() => {
  stop?.();
  publishVerifiedDenIdentity(null);
  releaseComposerSessionDraftScope(session, key);
  useComposerStateStore.setState({ sessions: {}, queuedDrafts: {}, pendingMessages: {}, failedDrafts: {} });
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
});
afterAll(async () => {
  if (original) Object.defineProperty(window.navigator, "userAgent", original);
  else Reflect.deleteProperty(window.navigator, "userAgent");
  if (ownDom) await GlobalRegistrator.unregister();
});

test("only a hosted phone gets the phone composer", () => {
  expect(isHostedPhone()).toBe(true);
  userAgent("Android 15 Mobile Safari/537.36");
  expect(isHostedPhone()).toBe(true);
  for (const other of ["Android 15", "iPad", "Macintosh", "Windows NT", "Unknown"]) {
    userAgent(other);
    expect(isHostedPhone()).toBe(false);
  }
  Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
  userAgent("iPhone");
  expect(isHostedPhone()).toBe(false);
});

test("a hosted phone asks which account to use on every Web return, including direct chat links", () => {
  const web = spyOn(deployment, "isWebDeployment").mockReturnValue(true);
  const desktop = spyOn(deployment, "isDesktopDeployment").mockReturnValue(false);
  const link = (mode: "sign-in" | "sign-up") => new URL(buildDenAuthUrl("https://den.example.test", mode)).searchParams;
  try {
    for (const mode of ["sign-in", "sign-up"] as const) {
      expect(link(mode).get("webAuthReturn")).toBe(window.location.origin);
      expect(link(mode).get("prompt")).toBe("select_account");
    }
    userAgent("Macintosh");
    expect(link("sign-in").has("prompt")).toBe(false);
    userAgent("Android Mobile");
    web.mockReturnValue(false);
    desktop.mockReturnValue(true);
    expect(link("sign-in").has("desktopAuth")).toBe(true);
    expect(link("sign-in").has("prompt")).toBe(false);
  } finally {
    web.mockRestore();
    desktop.mockRestore();
  }
});

test("a visitor must choose sign-in before one verified workspace can restore a draft", () => {
  expect(saveVisitorDraft("Review my notes")).toBe(true);
  expect(visitorDraft(scope)).toBe("");
  expect(visitorDraft()).toBe("Review my notes");
  saveVisitorDraft("Review my notes", true);
  expect(visitorDraft(scope)).toBe("Review my notes");
  expect(visitorDraft("another")).toBe("");
  expect(visitorDraft()).toBe("");
  writeWebHandoff("visitor", { started: Date.now() - 3_600_001, text: "Expired", returning: true, scope });
  expect(visitorDraft(scope)).toBe("");
  expect(window.localStorage.length).toBe(0);
});

test("a checkout return must match the tab, workspace, reference, purchase and Stripe session", () => {
  const url = new URL("https://web.example.test/?keep=1#history");
  url.searchParams.set("checkout_ref", checkout.reference);
  url.searchParams.set("return", "models");
  url.searchParams.set("session_id", "cs_fixture");
  expect(saveCheckout(scope, checkout)).toBe(true);
  captureCheckoutReturn(new URL(url));
  expect(window.location.search + window.location.hash).toBe("?keep=1#history");
  expect(checkoutIntent(pendingCheckout(scope))).toBe("check");
  expect(checkoutIntent(pendingCheckout("other"))).toBe("mismatch");
  for (const change of [{ sessionId: "cs_other" }, { reference: crypto.randomUUID() }, { product: "web" as const }]) {
    expect(checkoutIntent({ ...checkout, ...change })).toBe("mismatch");
  }
  url.searchParams.set("checkout", "canceled");
  captureCheckoutReturn(new URL(url));
  expect(checkoutIntent(checkout)).toBe("mismatch");
  url.searchParams.delete("session_id");
  captureCheckoutReturn(new URL(url));
  expect(checkoutIntent(checkout)).toBe("withdraw");
  url.searchParams.append("return", "models");
  captureCheckoutReturn(url);
  expect(checkoutIntent(checkout)).toBe("mismatch");
  clearWebHandoffs();
  expect(checkoutIntent(checkout)).toBeNull();
  expect(pendingCheckout(scope)).toBeNull();
});

test("only the root Slack review link is captured and its private fragment is removed", () => {
  const id = "a".repeat(64);
  captureSlackReview(new URL(`https://web.example.test/another#slack_review=${id}`));
  captureSlackReview(new URL("https://web.example.test/#slack_review=short"));
  expect(slackReview()).toBeNull();
  captureSlackReview(new URL(`https://web.example.test/?keep=1#slack_review=${id}`));
  expect(slackReview()).toBe(id);
  expect(window.location.search + window.location.hash).toBe("?keep=1");
  clearWebHandoffs();
  expect(slackReview()).toBeNull();
});

function draft(file = new File(["original"], "notes.txt", { type: "text/plain", lastModified: 1234 })): ComposerSessionState {
  const paste = createPastedTextChip("First line\n$& stays literal", 0, { editorOwnsDraft: true });
  return {
    draft: `Read this [attachment original] and [pasted text ${paste.label}]`,
    attachments: [{ id: "original", name: file.name, size: file.size, mimeType: file.type, file, kind: "file" }],
    pasteParts: [paste], mentions: {}, revertMessageId: null,
  };
}

function save(row: ComposerSessionState, id = session) {
  const text = persistableComposerDraftText(row.draft);
  expect(saveSessionDraft(scope, workspace, id, { text, mode: "prompt" }).status).toBe("saved");
  const owner = id === session ? session : sessionDraftScopeKey(scope, workspace, id);
  useComposerStateStore.setState({ sessions: { [owner]: row } });
  return text;
}

for (const id of [session, "__new-task__"]) {
  test(`files and literal pasted text in ${id} survive reload within their verified scope only`, async () => {
    const row = draft();
    const text = save(row, id);
    const storedKey = sessionDraftScopeKey(scope, workspace, id);
    expect(await webDraftsReady()).toBe(true);
    expect(window.localStorage.length).toBe(0);
    expect(restoreWebDraft(storedKey, "changed")).toBeUndefined();
    publishVerifiedDenIdentity({ ...identity, principalId: "other" });
    expect(restoreWebDraft(storedKey, text)).toBeUndefined();
    publishVerifiedDenIdentity({ ...identity, organizationId: "another" });
    expect(restoreWebDraft(storedKey, text)).toBeUndefined();
    publishVerifiedDenIdentity(identity);
    const restored = restoreWebDraft(storedKey, text)!;
    expect(restored.draft).toBe(row.draft);
    expect(restored.attachments).toHaveLength(1);
    expect(await restored.attachments[0].file.text()).toBe("original");
    expect(restored.attachments[0].file.lastModified).toBe(1234);
    expect(resolvePastedTextPlaceholders(text, restored.pasteParts)).toContain("First line\n$& stays literal");
  });
}

test("expired files and pasted text ask for the originals without substituting another draft", async () => {
  const text = save(draft());
  expect(await webDraftsReady()).toBe(true);
  const parts = `${WEB_HANDOFF_PREFIX}parts:${key}`;
  const stored = JSON.parse(window.sessionStorage.getItem(parts)!);
  window.sessionStorage.setItem(parts, JSON.stringify({ ...stored, time: Date.now() - 3_600_001 }));
  const restored = restoreWebDraft(key, text)!;
  expect(restored.attachments).toHaveLength(0);
  expect(restored.pasteParts).toHaveLength(0);
  expect(restored.draft).toBe("Read this [Reattach notes.txt] and [Paste text again]");
  expect(window.sessionStorage.getItem(`${WEB_HANDOFF_PREFIX}files:${key}`)).toBeNull();
});

test("oversized or unreadable files block checkout; removing the file clears the block", async () => {
  const large = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "large.bin");
  const text = save(draft(large));
  expect(await webDraftsReady()).toBe(false);
  expect(restoreWebDraft(key, text)?.draft).toContain("[Reattach large.bin]");
  class Unreadable extends File {
    override async arrayBuffer(): Promise<ArrayBuffer> { throw new Error("unavailable"); }
  }
  save(draft(new Unreadable([], "missing.txt")));
  expect(await webDraftsReady()).toBe(false);
  useComposerStateStore.getState().clearSession(session);
  expect(await webDraftsReady()).toBe(true);
  expect(restoreWebDraft(key, text)).toBeUndefined();
});

test("a save finishing after the author clears a draft cannot restore its bytes", async () => {
  const read = Promise.withResolvers<ArrayBuffer>();
  class Delayed extends File {
    override arrayBuffer() { return read.promise; }
  }
  const text = save(draft(new Delayed(["old"], "notes.txt")));
  const leaving = webDraftsReady();
  useComposerStateStore.getState().clearSession(session);
  read.resolve(new Uint8Array([1, 2, 3]).buffer);
  expect(await leaving).toBe(false);
  expect(window.sessionStorage.getItem(`${WEB_HANDOFF_PREFIX}files:${key}`)).toBeNull();
  expect(restoreWebDraft(key, text)).toBeUndefined();
});

test("checkout waits for the latest text, and a temporary file read failure is retryable", async () => {
  let reads = 0;
  class Unstable extends File {
    override async arrayBuffer(): Promise<ArrayBuffer> {
      if (reads++ === 0) throw new Error("unavailable");
      return super.arrayBuffer();
    }
  }
  const text = save(draft(new Unstable(["retry"], "notes.txt")));
  expect(await webDraftsReady()).toBe(false);
  expect(await webDraftsReady()).toBe(true);
  expect(await restoreWebDraft(key, text)?.attachments[0]?.file.text()).toBe("retry");
  useComposerStateStore.getState().setDraft(session, "An edit that has not been saved");
  expect(await webDraftsReady()).toBe(false);
});

test("checkout restores evicted bytes, and waits if tab storage refuses the replacement", async () => {
  const text = save(draft());
  expect(await webDraftsReady()).toBe(true);
  const files = `${WEB_HANDOFF_PREFIX}files:${key}`;
  const storage = window.sessionStorage;
  storage.removeItem(files);
  const original = Object.getOwnPropertyDescriptor(window, "sessionStorage")!;
  try {
    Object.defineProperty(window, "sessionStorage", { configurable: true, value: {
      getItem: (name: string) => storage.getItem(name),
      removeItem: (name: string) => storage.removeItem(name),
      setItem(name: string, value: string) {
        if (name === files) throw new DOMException("Storage is full", "QuotaExceededError");
        storage.setItem(name, value);
      },
    } });
    expect(await webDraftsReady()).toBe(false);
    expect(storage.getItem(files)).toBeNull();
    expect(useComposerStateStore.getState().sessions[session]?.attachments).toHaveLength(1);
  } finally {
    Object.defineProperty(window, "sessionStorage", original);
  }
  expect(await webDraftsReady()).toBe(true);
  expect(await restoreWebDraft(key, text)?.attachments[0]?.file.text()).toBe("original");
});

test("sign-out clears cached text and pending reads, including a file that resolves after sign-out", async () => {
  const read = Promise.withResolvers<ArrayBuffer>();
  class Delayed extends File {
    override arrayBuffer() { return read.promise; }
  }
  const text = save(draft(new Delayed(["old"], "notes.txt")));
  expect(getSessionDraft(scope, workspace, session)?.text).toBe(text);
  const leaving = webDraftsReady();
  clearWebHandoffs();
  read.resolve(new Uint8Array([1, 2, 3]).buffer);
  expect(await leaving).toBe(false);
  expect(useComposerStateStore.getState().sessions[session]).toBeUndefined();
  expect(getSessionDraft(scope, workspace, session)).toBeNull();
  expect(window.sessionStorage.length).toBe(0);
});
