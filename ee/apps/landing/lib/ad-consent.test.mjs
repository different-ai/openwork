import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AD_CONSENT_COOKIE,
  LINKEDIN_PARTNER_ID,
  adConsentCookie,
  adConsentDecision,
  cookieNames,
  countryNeedsConsent,
  expiredCookies,
  isPosthogStorageKey,
  linkedInInsightSnippet,
  posthogPersistenceExpression,
  readAdConsentChoice,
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

test("PostHog starts storing on the device only when a saved choice says accepted", () => {
  assert.equal(persistenceFor(`${AD_CONSENT_COOKIE}=accepted`), "localStorage+cookie");
  assert.equal(persistenceFor(`ph_x=1; ${AD_CONSENT_COOKIE}=accepted; other=2`), "localStorage+cookie");
  assert.equal(persistenceFor(`${AD_CONSENT_COOKIE}=rejected`), "memory");
  assert.equal(persistenceFor(`x${AD_CONSENT_COOKIE}=accepted`), "memory");
  assert.equal(persistenceFor(`${AD_CONSENT_COOKIE}=acceptedx`), "memory");
  assert.equal(persistenceFor(""), "memory");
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
