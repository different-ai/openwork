import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "./proxy";

const page = "https://example.test/admin/security";
const flight = { rsc: "1", "next-router-state-tree": "not-json" };

test("match analytics and RSC page requests, not ordinary page loads, APIs or static assets", () => {
  const matches = (url: string, headers: Record<string, string>) =>
    unstable_doesMiddlewareMatch({ config, url, headers });
  assert.equal(matches(page, flight), true);
  assert.equal(matches(page, { ...flight, "next-router-state-tree": "" }), true);
  assert.equal(matches(page, {}), false);
  assert.equal(matches(page, { "next-router-state-tree": "not-json" }), false);
  assert.equal(matches("/api/browser/v1/config-objects", flight), false);
  assert.equal(matches("/_next/static/app.js", flight), false);
  assert.equal(matches("/ow/capture", {}), true);
});

test("reject malformed encoding, JSON and router trees before rendering", () => {
  for (const state of ["", "%XX", "not-json", encodeURIComponent(JSON.stringify(["", { children: 42 }]))]) {
    const response = proxy(new NextRequest(page, { headers: { rsc: "1", "next-router-state-tree": state } }));
    assert.equal(response.status, 400);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  }
});

test("pass valid navigation and prefetch state through without overriding headers", () => {
  const state = encodeURIComponent(JSON.stringify(["", { children: [["id", "café%", "d", null], {}] }]));
  const requests: HeadersInit[] = [
    { rsc: "1" },
    { rsc: "1", "next-router-state-tree": state },
    { rsc: "1", "next-router-state-tree": state, "next-router-prefetch": "1" }
  ];
  for (const headers of requests) {
    const response = proxy(new NextRequest(page, { headers }));
    assert.equal(response.headers.get("x-middleware-next"), "1");
    assert.equal(response.headers.has("x-middleware-override-headers"), false);
  }
});

test("analytics still removes private headers even when supplied with router state", () => {
  const headers = { ...flight, cookie: "a=b", authorization: "test", referer: page, accept: "application/json" };
  const response = proxy(new NextRequest("https://example.test/ow/capture", { headers }));
  assert.equal(response.headers.get("x-middleware-request-accept"), "application/json");
  for (const name of ["cookie", "authorization", "referer"]) {
    assert.equal(response.headers.has(`x-middleware-request-${name}`), false);
  }
});
