#!/usr/bin/env node
// Drives the cookie consent banner and the LinkedIn Insight Tag in an already running headless Chrome,
// against a landing dev server whose DEN_API_URL answers GET /v1/features with landingAdConsent on (or off with --flag-off).
// node scripts/check-ad-consent-browser.mjs --base-url http://127.0.0.1:3077 --cdp http://127.0.0.1:9388 --screenshots /absolute/output/path [--flag-off]
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
const option = key => args[args.indexOf(key) + 1];
for (const key of ["--base-url", "--cdp", "--screenshots"]) assert.ok(args.includes(key) && option(key), `Required: ${key}`);
const base = option("--base-url");
const cdp = option("--cdp");
const output = option("--screenshots");
const mode = args.includes("--flag-off") ? "off" : "on";
await mkdir(output, { recursive: true });

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const target = await (await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let id = 0;
const pending = new Map();
let onLoad = () => {};
const requests = [];
ws.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id) {
    if (message.method === "Page.loadEventFired") onLoad();
    if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
    return;
  }
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) request.reject(new Error(JSON.stringify(message.error))); else request.resolve(message.result);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const requestId = ++id;
  pending.set(requestId, { resolve, reject });
  ws.send(JSON.stringify({ id: requestId, method, params }));
});
await send("Page.enable");
await send("Network.enable");
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function device(kind) {
  const phone = kind === "phone";
  await send("Emulation.setUserAgentOverride", { userAgent: phone ? PHONE : DESKTOP });
  await send("Emulation.setDeviceMetricsOverride", { width: phone ? 390 : 1440, height: phone ? 844 : 1000, deviceScaleFactor: 2, mobile: phone });
  await send("Emulation.setTouchEmulationEnabled", { enabled: phone });
}
async function country(code) {
  await send("Network.setExtraHTTPHeaders", { headers: code ? { "x-vercel-ip-country": code } : {} });
}
async function navigate(path) {
  requests.length = 0;
  const loaded = new Promise(resolve => { onLoad = resolve; });
  await send("Page.navigate", { url: `${base}${path}` });
  await loaded;
  await evaluate("document.fonts.ready.then(() => true)");
  await new Promise(resolve => setTimeout(resolve, 2500));
}
async function shot(name) {
  await evaluate("document.querySelectorAll('nextjs-portal').forEach(e => e.remove()) || true");
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(join(output, `${name}.png`), Buffer.from(data, "base64"));
  console.log("shot", name);
}
async function click(text) {
  const clicked = await evaluate(`(() => { const b = [...document.querySelectorAll("button")].find(e => e.textContent.trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true; })()`);
  assert.ok(clicked, `button ${text}`);
  await new Promise(resolve => setTimeout(resolve, 1500));
}
const banner = () => evaluate(`!!document.querySelector('section[aria-label="Cookie consent"]')`);
const tag = () => evaluate(`!!document.querySelector('script[src*="snap.licdn.com"]')`);
const footerLink = () => evaluate(`[...document.querySelectorAll("footer button")].some(e => e.textContent.trim() === "Cookie settings")`);
const cookie = () => evaluate("document.cookie");
const insightRequested = () => requests.some(url => url.includes("snap.licdn.com"));
const scrollToBottom = async () => { await evaluate("window.scrollTo(0, document.body.scrollHeight)"); await new Promise(r => setTimeout(r, 800)); };

if (mode === "off") {
  await device("desktop");
  await country(null);
  await send("Network.clearBrowserCookies");
  await navigate("/");
  assert.equal(await banner(), false, "flag off: no banner");
  assert.equal(await tag(), false, "flag off: no tag");
  assert.equal(insightRequested(), false, "flag off: no insight request");
  assert.equal(await footerLink(), false, "flag off: no footer link");
  assert.equal(requests.some(url => url.includes("/api/ad-consent")), false, "flag off: no consent request");
  await scrollToBottom();
  await shot("flag-off-footer-1440");
  console.log("flag off: ok");
  process.exit(0);
}

await send("Network.clearBrowserCookies");
await device("phone");
await country(null);
await navigate("/");
assert.equal(await banner(), true, "phone, no country: banner");
assert.equal(await tag(), false, "phone, no country: no tag");
await shot("banner-390");

await send("Network.clearBrowserCookies");
await device("desktop");
await country("DE");
await navigate("/");
assert.equal(await banner(), true, "DE: banner");
assert.equal(await tag(), false, "DE: no tag before accept");
assert.equal(insightRequested(), false, "DE: no insight request before accept");
await shot("banner-1440");

await click("Accept");
assert.equal(await banner(), false, "after accept: banner gone");
assert.equal(await tag(), true, "after accept: tag inserted");
assert.match(await cookie(), /openwork_ad_consent=accepted/);
await shot("after-accept-1440");

await navigate("/");
assert.equal(await banner(), false, "accepted reload: no banner");
assert.equal(await tag(), true, "accepted reload: tag");
assert.equal(insightRequested(), true, "accepted reload: insight requested");

await scrollToBottom();
assert.equal(await footerLink(), true, "footer link");
await shot("footer-cookie-settings-1440");
await click("Cookie settings");
assert.equal(await banner(), true, "reopened banner");
await shot("footer-reopened-1440");
await click("Reject");
assert.match(await cookie(), /openwork_ad_consent=rejected/);
await navigate("/");
assert.equal(await banner(), false, "rejected reload: no banner");
assert.equal(await tag(), false, "rejected reload: no tag");
assert.equal(insightRequested(), false, "rejected reload: no insight request");

await send("Network.clearBrowserCookies");
await country("US");
await navigate("/pricing");
assert.equal(await banner(), false, "US: no banner");
assert.equal(await tag(), true, "US: tag by default");
await shot("us-default-1440");

await device("phone");
await country("GB");
await send("Network.clearBrowserCookies");
await navigate("/pricing");
assert.equal(await banner(), true, "GB phone: banner");
await scrollToBottom();
await shot("footer-390");
console.log("flag on: ok");
process.exit(0);
