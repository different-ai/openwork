import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { getRedirectUrl, getRewrittenUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server.js";
import nextConfig from "../next.config.js";

const documents = [
  ["/.well-known/poppy.json", "/.well-known/poppy.json"],
  ["/.well-known/oauth-protected-resource", "/.well-known/poppy/oauth-protected-resource"],
];

const origins = [
  ["", "https://api.openworklabs.com"],
  ["https://api.example.test/", "https://api.example.test"],
];
for (const [setting, origin] of origins) {
  test(`discovery rewrites use ${origin}`, async (t) => {
    t.mock.property(process, "env", { ...process.env, DEN_API_URL: setting });
    const rewrites = await nextConfig.rewrites();
    const routes = Array.isArray(rewrites) ? rewrites : Object.values(rewrites).flat();
    const redirects = await nextConfig.redirects();
    for (const [source, apiPath] of documents) {
      const destination = `${origin}${apiPath}`;
      assert.deepEqual(routes.filter((route) => route.source === source), [{ source, destination }]);
      assert.ok(!redirects.some((route) => route.source === source), `unexpected redirect for ${source}`);
      const response = await unstable_getResponseFromNextConfig({ nextConfig, url: `https://openworklabs.com${source}` });
      assert.equal(getRedirectUrl(response), null, source);
      assert.equal(getRewrittenUrl(response), destination, source);
    }
  });
}

test("no public file shadows either discovery rewrite", () => {
  for (const [source] of documents) {
    assert.equal(existsSync(new URL(`../public${source}`, import.meta.url)), false, source);
  }
});
