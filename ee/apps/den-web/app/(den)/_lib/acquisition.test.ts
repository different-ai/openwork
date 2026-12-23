import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { captureWebAcquisition, parseAcquisitionFromSearch, readWebAcquisition, sanitizeAcquisition } from "./acquisition";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const storage = new Map<string, string>();
const visitorId = "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a";

afterEach(() => {
  storage.clear();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function browser(search: string) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: new URL(`https://app.openworklabs.com/${search}`),
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
      },
    },
  });
}

test("the website visitor id on the link is read as landing_visitor_id", () => {
  assert.deepEqual(parseAcquisitionFromSearch(`?mode=sign-up&utm_source=linkedin&ow_vid=${visitorId}`), {
    utm_source: "linkedin",
    landing_visitor_id: visitorId,
  });
});

test("a visitor id that is not a plain id is dropped", () => {
  for (const value of ["short", "dana%40acme.test", "has%20space%20in%20it", "a".repeat(65), "id%2Fwith%2Fslashes", "%3Cscript%3Ealert(1)%3C%2Fscript%3E", ""]) {
    assert.deepEqual(parseAcquisitionFromSearch(`?ow_vid=${value}`), {});
  }
  for (const value of [12345678, null, undefined, {}, ["0197a3f2-6c1e"]]) {
    assert.deepEqual(sanitizeAcquisition({ landing_visitor_id: value }), {});
  }
});

test("the visitor id is kept for the browser session with the other acquisition fields", () => {
  browser(`?utm_source=linkedin&ow_lp=/enterprise&ow_vid=${visitorId}`);
  assert.deepEqual(captureWebAcquisition(), { utm_source: "linkedin", landing_page: "/enterprise", landing_visitor_id: visitorId });

  browser("?mode=sign-up");
  assert.deepEqual(captureWebAcquisition(), { utm_source: "linkedin", landing_page: "/enterprise", landing_visitor_id: visitorId });
  assert.equal(readWebAcquisition().landing_visitor_id, visitorId);
});

test("a stored visitor id is checked again when it is read back", () => {
  browser("");
  storage.set("openwork:web:acquisition", JSON.stringify({ utm_source: "linkedin", landing_visitor_id: "dana@acme.test" }));
  assert.deepEqual(readWebAcquisition(), { utm_source: "linkedin" });
});
