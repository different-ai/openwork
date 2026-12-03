import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AD_CONSENT_COOKIE,
  LINKEDIN_PARTNER_ID,
  adConsentCookie,
  adConsentDecision,
  countryNeedsConsent,
  linkedInInsightSnippet,
  readAdConsentChoice,
} from "./ad-consent.ts";

const decide = (country, cookieHeader = "") =>
  adConsentDecision({ choice: readAdConsentChoice(cookieHeader), needsConsent: countryNeedsConsent(country) });

test("EU, EEA, UK and Swiss visitors without a choice see the banner and no tag", () => {
  for (const country of ["DE", "FR", "IE", "GR", "NO", "IS", "LI", "GB", "CH", "de"]) {
    assert.deepEqual(decide(country), { loadTag: false, showBanner: true }, country);
  }
});

test("a missing or empty country is treated as needing consent", () => {
  assert.deepEqual(decide(null), { loadTag: false, showBanner: true });
  assert.deepEqual(decide(undefined), { loadTag: false, showBanner: true });
  assert.deepEqual(decide("  "), { loadTag: false, showBanner: true });
});

test("visitors elsewhere without a choice get the tag and no banner", () => {
  for (const country of ["US", "CA", "IN", "BR", "JP", "AU"]) {
    assert.deepEqual(decide(country), { loadTag: true, showBanner: false }, country);
  }
});

test("a stored choice wins over the country", () => {
  assert.deepEqual(decide("DE", `${AD_CONSENT_COOKIE}=accepted`), { loadTag: true, showBanner: false });
  assert.deepEqual(decide("DE", `${AD_CONSENT_COOKIE}=rejected`), { loadTag: false, showBanner: false });
  assert.deepEqual(decide("US", `${AD_CONSENT_COOKIE}=rejected`), { loadTag: false, showBanner: false });
  assert.deepEqual(decide(null, `${AD_CONSENT_COOKIE}=accepted`), { loadTag: true, showBanner: false });
});

test("the stored choice is read from among other cookies and unknown values are ignored", () => {
  assert.equal(readAdConsentChoice(`ph_x=1; ${AD_CONSENT_COOKIE}=rejected; other=2`), "rejected");
  assert.equal(readAdConsentChoice(`${AD_CONSENT_COOKIE}=maybe`), null);
  assert.equal(readAdConsentChoice(`x${AD_CONSENT_COOKIE}=accepted`), null);
  assert.equal(readAdConsentChoice(""), null);
  assert.deepEqual(decide("FR", `${AD_CONSENT_COOKIE}=maybe`), { loadTag: false, showBanner: true });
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
