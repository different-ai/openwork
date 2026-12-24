import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendAttributionToCloudUrl,
  linkableVisitorId,
  mergeAttribution,
  parseAttributionFromLocation,
  sanitizeAttribution,
} from "./attribution.ts";
import { parseAcquisitionFromSearch } from "../../den-web/app/(den)/_lib/acquisition.ts";

test("parseAttributionFromLocation captures UTMs, landing path, and external referrer host", () => {
  const parsed = parseAttributionFromLocation(
    "/ai-governance",
    "?utm_source=linkedin&utm_medium=paid-social&utm_campaign=alt-grok-bot&utm_content=it-controls",
    "https://www.linkedin.com/feed/update/123?secret=1",
    "openworklabs.com",
  );

  assert.deepEqual(parsed, {
    utm_source: "linkedin",
    utm_medium: "paid-social",
    utm_campaign: "alt-grok-bot",
    utm_content: "it-controls",
    initial_landing_page: "/ai-governance",
    initial_referrer_host: "www.linkedin.com",
  });
});

test("parseAttributionFromLocation drops same-site referrer hosts", () => {
  const parsed = parseAttributionFromLocation(
    "/enterprise",
    "",
    "https://openworklabs.com/ai-governance",
    "openworklabs.com",
  );

  assert.deepEqual(parsed, {
    initial_landing_page: "/enterprise",
  });
});

test("mergeAttribution preserves first touch across in-site navigation", () => {
  const first = parseAttributionFromLocation(
    "/ai-governance",
    "?utm_source=linkedin&utm_campaign=alt-grok-bot",
    "https://www.linkedin.com/",
    "openworklabs.com",
  );
  const second = parseAttributionFromLocation(
    "/enterprise",
    "",
    "https://openworklabs.com/ai-governance",
    "openworklabs.com",
  );

  assert.deepEqual(sanitizeAttribution(mergeAttribution(first, second)), {
    utm_source: "linkedin",
    utm_campaign: "alt-grok-bot",
    initial_landing_page: "/ai-governance",
    initial_referrer_host: "www.linkedin.com",
  });
});

test("appendAttributionToCloudUrl decorates app.openworklabs.com links and round-trips into den-web acquisition", () => {
  const attribution = {
    utm_source: "linkedin",
    utm_medium: "paid-social",
    utm_campaign: "alt-claude-cowork",
    initial_landing_page: "/docs/start-here/migrate-from-claude-cowork",
    initial_referrer_host: "www.linkedin.com",
  };

  const decorated = appendAttributionToCloudUrl("https://app.openworklabs.com/?mode=sign-up", attribution);
  const url = new URL(decorated);
  assert.equal(url.searchParams.get("mode"), "sign-up");
  assert.equal(url.searchParams.get("utm_source"), "linkedin");
  assert.equal(url.searchParams.get("utm_campaign"), "alt-claude-cowork");
  assert.equal(url.searchParams.get("ow_lp"), "/docs/start-here/migrate-from-claude-cowork");
  assert.equal(url.searchParams.get("ow_ref"), "www.linkedin.com");

  const acquired = parseAcquisitionFromSearch(url.search);
  assert.deepEqual(acquired, {
    utm_source: "linkedin",
    utm_medium: "paid-social",
    utm_campaign: "alt-claude-cowork",
    landing_page: "/docs/start-here/migrate-from-claude-cowork",
    landing_referrer_host: "www.linkedin.com",
  });
});

test("appendAttributionToCloudUrl leaves non-cloud URLs untouched", () => {
  const href = "https://github.com/different-ai/openwork";
  assert.equal(appendAttributionToCloudUrl(href, { utm_source: "linkedin" }), href);
});

test("appendAttributionToCloudUrl passes the website visitor id to the web app", () => {
  const visitorId = "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a";
  const decorated = appendAttributionToCloudUrl("https://app.openworklabs.com/?mode=sign-up", { utm_source: "linkedin" }, visitorId);
  const url = new URL(decorated);
  assert.equal(url.searchParams.get("ow_vid"), visitorId);
  assert.equal(url.searchParams.get("mode"), "sign-up");

  assert.deepEqual(parseAcquisitionFromSearch(url.search), {
    utm_source: "linkedin",
    landing_visitor_id: visitorId,
  });
});

test("appendAttributionToCloudUrl drops a visitor id that is not a plain id", () => {
  const href = "https://app.openworklabs.com/?mode=sign-up";
  for (const visitorId of ["short", "dana@acme.test", "has space in it", "a".repeat(65), "id/with/slashes", "", undefined, null, 12345678, {}]) {
    const url = new URL(appendAttributionToCloudUrl(href, {}, visitorId));
    assert.equal(url.searchParams.has("ow_vid"), false);
  }
});

test("appendAttributionToCloudUrl keeps a visitor id that is already on the link", () => {
  const decorated = appendAttributionToCloudUrl(
    "https://app.openworklabs.com/?ow_vid=existing-visitor-1",
    {},
    "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a",
  );
  assert.equal(new URL(decorated).searchParams.get("ow_vid"), "existing-visitor-1");
});

test("appendAttributionToCloudUrl never adds a visitor id to a non-cloud URL", () => {
  for (const href of ["https://github.com/different-ai/openwork", "https://openworklabs.com/enterprise", "https://app.openworklabs.com.evil.test/"]) {
    assert.equal(appendAttributionToCloudUrl(href, {}, "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a"), href);
  }
});

test("parseAcquisitionFromSearch drops invalid paths and hosts", () => {
  const acquired = parseAcquisitionFromSearch("?ow_lp=https://evil.test&ow_ref=not%20a%20host&utm_source=google");
  assert.deepEqual(acquired, { utm_source: "google" });
});

test("linkableVisitorId passes the id only while PostHog may store it", () => {
  const id = "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a";
  const client = (persistence, optedOut = false) => ({ config: { persistence }, get_distinct_id: () => id, has_opted_out_capturing: () => optedOut });

  assert.equal(linkableVisitorId(client("localStorage+cookie")), id);
  assert.equal(linkableVisitorId(client(undefined)), id);
  assert.equal(linkableVisitorId(client("memory")), undefined, "memory-only before consent in Europe");
  assert.equal(linkableVisitorId(client("localStorage+cookie", true)), undefined, "opted out");
  assert.equal(linkableVisitorId(undefined), undefined, "PostHog not loaded");
  assert.equal(linkableVisitorId({ config: {}, get_distinct_id: () => "dana@acme.test" }), undefined, "not a plain id");
});
