import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { identifyPosthogUser, LINKED_LANDING_VISITOR_STORAGE_KEY, trackPosthogEvent, type AuthUser } from "./den-flow";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const storage = new Map<string, string>();
const visitorId = "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a";
const user: AuthUser = { id: "user_dana_1", email: "dana@acme.test", name: "Dana", authProviders: ["credential"] };

type Call = { method: string; args: unknown[] };

afterEach(() => {
  storage.clear();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function browser(search: string, options: { optedOut?: boolean; aliasThrows?: boolean; withoutAlias?: boolean; storageBlocked?: boolean } = {}) {
  const calls: Call[] = [];
  const posthog = {
    capture: (...args: unknown[]) => { calls.push({ method: "capture", args }); },
    identify: (...args: unknown[]) => { calls.push({ method: "identify", args }); },
    has_opted_out_capturing: () => options.optedOut === true,
    ...(options.withoutAlias ? {} : {
      alias: (...args: unknown[]) => {
        calls.push({ method: "alias", args });
        if (options.aliasThrows) throw new Error("PostHog failed");
      },
    }),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: new URL(`https://app.openworklabs.com/${search}`),
      sessionStorage: {
        getItem(key: string) {
          if (options.storageBlocked) throw new Error("Storage blocked");
          return storage.get(key) ?? null;
        },
        setItem(key: string, value: string) {
          if (options.storageBlocked) throw new Error("Storage blocked");
          storage.set(key, value);
        },
      },
      posthog,
    },
  });
  return calls;
}

function remember(acquisition: Record<string, unknown>) {
  storage.set("openwork:web:acquisition", JSON.stringify(acquisition));
}

test("signing in merges the website visitor into the account, after identify", () => {
  remember({ utm_source: "linkedin", landing_visitor_id: visitorId });
  const calls = browser("");
  identifyPosthogUser(user);
  assert.deepEqual(calls.map((call) => call.method), ["identify", "alias"]);
  assert.equal(calls[0].args[0], user.id);
  assert.deepEqual(calls[1].args, [visitorId, user.id]);
  assert.equal(storage.get(LINKED_LANDING_VISITOR_STORAGE_KEY), visitorId);
});

test("a website visitor is merged at most once in a browser session", () => {
  remember({ landing_visitor_id: visitorId });
  const calls = browser("");
  identifyPosthogUser(user);
  identifyPosthogUser(user);
  identifyPosthogUser({ ...user, id: "user_sam_2", email: "sam@acme.test" });
  assert.equal(calls.filter((call) => call.method === "alias").length, 1);
  assert.equal(calls.filter((call) => call.method === "identify").length, 3);
});

test("nothing is merged without a website visitor id, or when it is the account id", () => {
  remember({ utm_source: "linkedin" });
  const calls = browser("");
  identifyPosthogUser(user);
  remember({ landing_visitor_id: user.id });
  identifyPosthogUser(user);
  assert.deepEqual(calls.map((call) => call.method), ["identify", "identify"]);
  assert.equal(storage.has(LINKED_LANDING_VISITOR_STORAGE_KEY), false);
});

test("nothing is merged or marked when analytics is off for this person", () => {
  remember({ landing_visitor_id: visitorId });
  const optedOut = browser("", { optedOut: true });
  identifyPosthogUser(user);
  assert.equal(optedOut.some((call) => call.method === "alias"), false);
  const withoutAlias = browser("", { withoutAlias: true });
  identifyPosthogUser(user);
  assert.deepEqual(withoutAlias.map((call) => call.method), ["identify"]);
  assert.equal(storage.has(LINKED_LANDING_VISITOR_STORAGE_KEY), false);
});

test("a failing merge or blocked storage never breaks sign-in", () => {
  remember({ landing_visitor_id: visitorId });
  browser("", { aliasThrows: true });
  assert.doesNotThrow(() => identifyPosthogUser(user));
  const blocked = browser("", { storageBlocked: true });
  assert.doesNotThrow(() => identifyPosthogUser(user));
  assert.deepEqual(blocked.map((call) => call.method), ["identify"]);
  Reflect.deleteProperty(globalThis, "window");
  assert.doesNotThrow(() => identifyPosthogUser(user));
});

test("the four sign-up events carry the website visitor id and other events do not", () => {
  const calls = browser(`?mode=sign-up&utm_source=linkedin&ow_vid=${visitorId}`);
  for (const event of ["den_auth_submitted", "den_signup_completed", "den_signup_verification_sent", "den_email_verified"]) {
    trackPosthogEvent(event, { method: "email" });
  }
  trackPosthogEvent("den_dashboard_viewed", { method: "email" });
  assert.equal(calls.length, 5);
  for (const call of calls.slice(0, 4)) {
    assert.deepEqual(call.args[1], { utm_source: "linkedin", landing_visitor_id: visitorId, method: "email" });
  }
  assert.deepEqual(calls[4].args[1], { method: "email" });
});
