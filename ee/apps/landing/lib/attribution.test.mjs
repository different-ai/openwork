import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendAttributionToCloudUrl,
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

test("parseAcquisitionFromSearch drops invalid paths and hosts", () => {
  const acquired = parseAcquisitionFromSearch("?ow_lp=https://evil.test&ow_ref=not%20a%20host&utm_source=google");
  assert.deepEqual(acquired, { utm_source: "google" });
});
