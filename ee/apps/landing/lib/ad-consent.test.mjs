import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import {
  AD_CONSENT_COOKIE,
  CONSENT_REGION_COOKIE,
  LINKEDIN_PARTNER_ID,
  adConsentCookie,
  adConsentDecision,
  cookieNames,
  countryNeedsConsent,
  expiredCookies,
  isPosthogStorageKey,
  linkedInInsightSnippet,
  noConsentNeededCookie,
  parseStoredPosthogIdentity,
  posthogPersistenceExpression,
  posthogStartsStored,
  readAdConsentChoice,
  readNoConsentNeeded,
} from "./ad-consent.ts";
import { posthogInitScript } from "./posthog-snippet.ts";

const decide = (country, cookieHeader = "") =>
  adConsentDecision({ choice: readAdConsentChoice(cookieHeader), needsConsent: countryNeedsConsent(country) });

test("EU, EEA, UK and Swiss visitors without a choice see the banner, no tag and no analytics storage", () => {
  for (const country of ["DE", "FR", "IE", "GR", "NO", "IS", "LI", "GB", "CH", "de"]) {
    assert.deepEqual(decide(country), { loadTag: false, storeAnalytics: false, showBanner: true }, country);
  }
});

test("a missing or empty country is treated as needing consent", () => {
  assert.deepEqual(decide(null), { loadTag: false, storeAnalytics: false, showBanner: true });
  assert.deepEqual(decide(undefined), { loadTag: false, storeAnalytics: false, showBanner: true });
  assert.deepEqual(decide("  "), { loadTag: false, storeAnalytics: false, showBanner: true });
});

test("visitors elsewhere without a choice get the tag, analytics storage and no banner", () => {
  for (const country of ["US", "CA", "IN", "BR", "JP", "AU"]) {
    assert.deepEqual(decide(country), { loadTag: true, storeAnalytics: true, showBanner: false }, country);
  }
});

test("a stored choice wins over the country", () => {
  assert.deepEqual(decide("DE", `${AD_CONSENT_COOKIE}=accepted`), { loadTag: true, storeAnalytics: true, showBanner: false });
  assert.deepEqual(decide("DE", `${AD_CONSENT_COOKIE}=rejected`), { loadTag: false, storeAnalytics: false, showBanner: false });
  assert.deepEqual(decide("US", `${AD_CONSENT_COOKIE}=rejected`), { loadTag: false, storeAnalytics: false, showBanner: false });
  assert.deepEqual(decide(null, `${AD_CONSENT_COOKIE}=accepted`), { loadTag: true, storeAnalytics: true, showBanner: false });
});

test("the stored choice is read from among other cookies and unknown values are ignored", () => {
  assert.equal(readAdConsentChoice(`ph_x=1; ${AD_CONSENT_COOKIE}=rejected; other=2`), "rejected");
  assert.equal(readAdConsentChoice(`${AD_CONSENT_COOKIE}=maybe`), null);
  assert.equal(readAdConsentChoice(`x${AD_CONSENT_COOKIE}=accepted`), null);
  assert.equal(readAdConsentChoice(""), null);
  assert.deepEqual(decide("FR", `${AD_CONSENT_COOKIE}=maybe`), { loadTag: false, storeAnalytics: false, showBanner: true });
});

test("the choice cookie is first-party and kept for about six months", () => {
  const cookie = adConsentCookie("accepted", true);
  assert.match(cookie, new RegExp(`^${AD_CONSENT_COOKIE}=accepted; Path=/; `));
  const maxAge = Number(cookie.match(/Max-Age=(\d+)/)?.[1]);
  assert.ok(maxAge >= 60 * 60 * 24 * 180 && maxAge <= 60 * 60 * 24 * 184, String(maxAge));
  assert.match(cookie, /SameSite=Lax; Secure$/);
  assert.doesNotMatch(adConsentCookie("rejected", false), /Secure|Domain=/);
});

test("the Insight Tag snippet loads the LinkedIn script for the partner id", () => {
  const snippet = linkedInInsightSnippet(LINKEDIN_PARTNER_ID);
  assert.equal(LINKEDIN_PARTNER_ID, "10519420");
  assert.match(snippet, /window\._linkedin_partner_id = "10519420";/);
  assert.match(snippet, /https:\/\/snap\.licdn\.com\/li\.lms-analytics\/insight\.min\.js/);
});

const persistenceFor = cookieHeader => new Function("document", `return ${posthogPersistenceExpression()}`)({ cookie: cookieHeader });

test("PostHog starts storing on the device after a saved accept, or when the visitor was found not to need asking", () => {
  const region = `${CONSENT_REGION_COOKIE}=default`;
  const cases = [
    ["", "memory"],
    [`${AD_CONSENT_COOKIE}=accepted`, "localStorage+cookie"],
    [`${AD_CONSENT_COOKIE}=rejected`, "memory"],
    [region, "localStorage+cookie"],
    [`ph_x=1; ${region}; other=2`, "localStorage+cookie"],
    [`${region}; ${AD_CONSENT_COOKIE}=rejected`, "memory"],
    [`${AD_CONSENT_COOKIE}=rejected; ${region}`, "memory"],
    [`${region}; ${AD_CONSENT_COOKIE}=accepted`, "localStorage+cookie"],
    [`${CONSENT_REGION_COOKIE}=consent`, "memory"],
    [`x${CONSENT_REGION_COOKIE}=default`, "memory"],
    [`${CONSENT_REGION_COOKIE}=defaultx`, "memory"],
  ];
  for (const [cookieHeader, expected] of cases) {
    assert.equal(persistenceFor(cookieHeader), expected, cookieHeader);
    assert.equal(posthogStartsStored(cookieHeader), expected === "localStorage+cookie", `posthogStartsStored(${cookieHeader})`);
  }
});

test("the region cookie is separate from the choice and kept as long", () => {
  assert.equal(readNoConsentNeeded(`${CONSENT_REGION_COOKIE}=default`), true);
  assert.equal(readNoConsentNeeded(`${AD_CONSENT_COOKIE}=accepted`), false);
  assert.equal(readAdConsentChoice(`${CONSENT_REGION_COOKIE}=default`), null);
  assert.equal(noConsentNeededCookie(true), adConsentCookie("accepted", true).replace(`${AD_CONSENT_COOKIE}=accepted`, `${CONSENT_REGION_COOKIE}=default`));
  assert.doesNotMatch(noConsentNeededCookie(false), /Secure|Domain=/);
  assert.deepEqual(decide("US", `${CONSENT_REGION_COOKIE}=default`), { loadTag: true, storeAnalytics: true, showBanner: false });
});

test("an existing PostHog identity is read from its cookie or local storage value", () => {
  const stored = { distinct_id: "0199-a", $device_id: "0199-d", $user_state: "anonymous", $sesid: [1, "s", 2] };
  assert.deepEqual(parseStoredPosthogIdentity(encodeURIComponent(JSON.stringify(stored))), { distinctId: "0199-a", deviceId: "0199-d", identified: false });
  assert.deepEqual(parseStoredPosthogIdentity(JSON.stringify({ ...stored, $user_state: "identified" })), { distinctId: "0199-a", deviceId: "0199-d", identified: true });
  assert.deepEqual(parseStoredPosthogIdentity(JSON.stringify({ distinct_id: "0199-a" })), { distinctId: "0199-a", deviceId: null, identified: false });
  for (const raw of [null, "", "not json", "%7Bbroken", "[]", JSON.stringify({ distinct_id: "" }), JSON.stringify({ $device_id: "x" })]) {
    assert.equal(parseStoredPosthogIdentity(raw), null, String(raw));
  }
});

test("with the feature off the PostHog script sets no persistence, and on it only adds that one line", () => {
  const off = posthogInitScript("phc_test");
  const on = posthogInitScript("phc_test", posthogPersistenceExpression());
  assert.doesNotMatch(off, /persistence/);
  assert.match(off, /posthog\.init\('phc_test', \{/);
  assert.equal(on.replace(`\n        persistence: ${posthogPersistenceExpression()},`, ""), off);
});

test("a refusal removes PostHog cookies and storage keys, including on the parent domain", () => {
  const names = cookieNames(`ph_phc_test_posthog=%7B%7D; ${AD_CONSENT_COOKIE}=rejected; __ph_opt_in_out_phc_test=0; other=1`);
  assert.deepEqual(names.filter(isPosthogStorageKey), ["ph_phc_test_posthog", "__ph_opt_in_out_phc_test"]);
  assert.equal(isPosthogStorageKey(AD_CONSENT_COOKIE), false);
  assert.deepEqual(expiredCookies("ph_x", "www.openworklabs.com"), [
    "ph_x=; Path=/; Max-Age=0",
    "ph_x=; Path=/; Domain=.www.openworklabs.com; Max-Age=0",
    "ph_x=; Path=/; Domain=.openworklabs.com; Max-Age=0",
  ]);
  assert.deepEqual(expiredCookies("ph_x", "127.0.0.1"), ["ph_x=; Path=/; Max-Age=0"]);
  assert.deepEqual(expiredCookies("ph_x", "localhost"), ["ph_x=; Path=/; Max-Age=0"]);
});

test("posthogInitScript replaces a non-stub global like a DOM script element so set_config queues without throwing", () => {
  const scriptEl = { tagName: "SCRIPT", id: "posthog" };
  const fakeDoc = {
    cookie: "",
    createElement: () => ({}),
    getElementsByTagName: () => [{ parentNode: { insertBefore: () => {} } }],
  };
  const sandbox = { posthog: scriptEl, document: fakeDoc };
  sandbox.window = sandbox;
  const snippet = posthogInitScript("phc_test", posthogPersistenceExpression());
  vm.runInNewContext(snippet, sandbox);
  assert.equal(typeof sandbox.posthog.push, "function");
  assert.doesNotThrow(() => {
    sandbox.posthog.set_config({ persistence: "localStorage+cookie" });
  });
  assert.equal(sandbox.posthog[0][0], "set_config");
  assert.equal(sandbox.posthog[0][1].persistence, "localStorage+cookie");
});
