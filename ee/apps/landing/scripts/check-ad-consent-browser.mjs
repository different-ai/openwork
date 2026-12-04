#!/usr/bin/env node
// Drives the cookie consent banner, the LinkedIn Insight Tag and PostHog storage in an already running headless Chrome,
// against a landing dev server started with VERCEL_ENV=production (so PostHog loads) and a DEN_API_URL that answers
// GET /v1/features with landingAdConsent on (or off with --flag-off).
// PostHog writes to /ow are answered here and never reach PostHog; only its script and remote config are fetched.
// node scripts/check-ad-consent-browser.mjs --base-url http://127.0.0.1:3077 --cdp http://127.0.0.1:9388 --screenshots /absolute/output/path [--flag-off]
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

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
const POSTHOG_KEY = (await readFile(new URL("../lib/posthog-client.ts", import.meta.url), "utf8")).match(/POSTHOG_PROJECT_KEY = "([^"]+)"/)[1];
const POSTHOG_COOKIE = `ph_${POSTHOG_KEY}_posthog`;
const SEEDED_ID = "0199aaaa-bbbb-7ccc-8ddd-0123456789ab";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const target = await (await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let id = 0;
const pending = new Map();
let onLoad = () => {};
const requests = [];
const events = [];
let consentDelayMs = 0;

function decodeEvents(bytes) {
  let text = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes).toString() : bytes.toString();
  if (text.startsWith("data=")) text = Buffer.from(decodeURIComponent(text.slice(5)), "base64").toString();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.batch) ? parsed.batch : [parsed];
  return list
    .filter(event => event && typeof event.event === "string")
    .map(event => ({
      event: event.event,
      distinctId: event.properties?.distinct_id ?? event.distinct_id,
      processPerson: event.properties?.$process_person_profile,
    }));
}

async function handlePaused({ requestId, request }) {
  const url = new URL(request.url);
  if (url.pathname === "/api/ad-consent") {
    if (consentDelayMs) await sleep(consentDelayMs);
    await send("Fetch.continueRequest", { requestId });
    return;
  }
  if (request.method === "GET" && (url.pathname.startsWith("/ow/static/") || url.pathname.startsWith("/ow/array/"))) {
    await send("Fetch.continueRequest", { requestId });
    return;
  }
  const entries = request.postDataEntries ?? [];
  const bytes = Buffer.concat(entries.map(entry => Buffer.from(entry.bytes ?? "", "base64")));
  if (bytes.length) events.push(...decodeEvents(bytes).map(event => ({ ...event, path: url.pathname })));
  await send("Fetch.fulfillRequest", {
    requestId,
    responseCode: 200,
    responseHeaders: [{ name: "Content-Type", value: "application/json" }],
    body: Buffer.from("{}").toString("base64"),
  });
}

ws.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id) {
    if (message.method === "Page.loadEventFired") onLoad();
    if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
    if (message.method === "Fetch.requestPaused") handlePaused(message.params).catch(error => {
      if (!String(error.message).includes("Invalid InterceptionId")) throw error;
    });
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
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: "(() => { let current; Object.defineProperty(window, 'posthog', { configurable: true, get() { return current; }, set(value) { if (!window.__posthogStub && Array.isArray(value)) window.__posthogStub = value; current = value; } }); })();",
});
await send("Fetch.enable", { patterns: [{ urlPattern: `${base}/ow/*` }, { urlPattern: `${base}/api/ad-consent*` }] });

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
async function navigate(path, settleMs = 2500) {
  requests.length = 0;
  events.length = 0;
  const loaded = new Promise(resolve => { onLoad = resolve; });
  await send("Page.navigate", { url: `${base}${path}` });
  await loaded;
  await evaluate("document.fonts.ready.then(() => true)");
  await sleep(settleMs);
}
async function reset() {
  const loaded = new Promise(resolve => { onLoad = resolve; });
  await send("Page.navigate", { url: "about:blank" });
  await loaded;
  await send("Storage.clearDataForOrigin", { origin: base, storageTypes: "all" });
  await send("Network.clearBrowserCookies");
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
  await sleep(1500);
}
async function waitFor(check, label, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await sleep(250);
  }
  assert.fail(`Timed out waiting for ${label}`);
}
const banner = () => evaluate(`!!document.querySelector('section[aria-label="Cookie consent"]')`);
const tag = () => evaluate(`!!document.querySelector('script[src*="snap.licdn.com"]')`);
const footerLink = () => evaluate(`[...document.querySelectorAll("footer button")].some(e => e.textContent.trim() === "Cookie settings")`);
const cookie = () => evaluate("document.cookie");
const insightRequested = () => requests.some(url => url.includes("snap.licdn.com"));
const scrollToBottom = async () => { await evaluate("window.scrollTo(0, document.body.scrollHeight)"); await sleep(800); };
const posthogCookies = () => evaluate(`document.cookie.split(";").map(c => c.trim()).filter(c => c.startsWith("ph_") || c.startsWith("__ph"))`);
const posthogStorageKeys = () => evaluate(`[localStorage, sessionStorage].flatMap(s => Object.keys(s)).filter(k => k.startsWith("ph_") || k.startsWith("__ph") || k.includes("posthog"))`);
const cookieDistinctId = () => evaluate(`(() => { const c = document.cookie.split(";").map(c => c.trim()).find(c => /^ph_.+_posthog=/.test(c)); return c ? JSON.parse(decodeURIComponent(c.slice(c.indexOf("=") + 1))).distinct_id : null; })()`);
const posthogConfigured = () => evaluate("document.documentElement.outerHTML.includes('persistence:')");
const initPersistence = () => evaluate("window.__posthogStub?._i?.[0]?.[1]?.persistence ?? null");
const liveDistinctId = () => evaluate("window.posthog?.get_distinct_id?.() ?? null");
const regionCookieSet = async () => /(?:^|;\s*)openwork_consent_region=default(?:;|$)/.test(await cookie());
const consentRequested = () => requests.some(url => url.includes("/api/ad-consent"));
const pageviews = () => events.filter(event => event.event === "$pageview");
const waitForPageview = label => waitFor(async () => pageviews().length > 0, `${label}: pageview sent to /ow`);

async function assertNothingStored(label) {
  assert.deepEqual(await posthogCookies(), [], `${label}: no PostHog cookies`);
  assert.deepEqual(await posthogStorageKeys(), [], `${label}: no PostHog storage keys`);
}

function oneVisitor(label, cookieId) {
  const ids = new Set(events.map(event => event.distinctId));
  assert.equal(ids.size, 1, `${label}: one distinct_id across events, got ${[...ids].join(", ")}`);
  if (cookieId) assert.ok(ids.has(cookieId), `${label}: cookie distinct_id matches events`);
  for (const event of pageviews()) assert.equal(event.processPerson, false, `${label}: anonymous pageview creates no person`);
  return [...ids][0];
}

if (mode === "off") {
  await device("desktop");
  await country(null);
  await reset();
  await navigate("/");
  assert.equal(await banner(), false, "flag off: no banner");
  assert.equal(await tag(), false, "flag off: no tag");
  assert.equal(insightRequested(), false, "flag off: no insight request");
  assert.equal(await footerLink(), false, "flag off: no footer link");
  assert.equal(requests.some(url => url.includes("/api/ad-consent")), false, "flag off: no consent request");
  assert.equal(await posthogConfigured(), false, "flag off: PostHog script sets no persistence");
  assert.equal(await initPersistence(), null, "flag off: PostHog init has no persistence option");
  assert.equal(await regionCookieSet(), false, "flag off: no region cookie");
  await waitForPageview("flag off");
  await waitFor(async () => (await posthogCookies()).length > 0, "flag off: PostHog cookie as today");
  oneVisitor("flag off", await cookieDistinctId());
  await scrollToBottom();
  await shot("flag-off-footer-1440");
  console.log("flag off: ok");
  process.exit(0);
}

await device("phone");
await country(null);
await reset();
await navigate("/");
assert.equal(await banner(), true, "phone, no country: banner");
assert.equal(await tag(), false, "phone, no country: no tag");
await assertNothingStored("phone, no country");
await shot("banner-390");

await device("desktop");
await country("DE");
await reset();
await navigate("/");
assert.equal(await posthogConfigured(), true, "flag on: PostHog script picks its persistence");
assert.equal(await banner(), true, "DE: banner");
assert.equal(await tag(), false, "DE: no tag before accept");
assert.equal(insightRequested(), false, "DE: no insight request before accept");
await waitForPageview("DE before a choice");
await assertNothingStored("DE before a choice");
assert.equal(await initPersistence(), "memory", "DE: PostHog starts in memory");
assert.equal(await regionCookieSet(), false, "DE: no region cookie");
const germanVisitor = oneVisitor("DE before a choice");
await shot("banner-1440");

await click("Accept");
assert.equal(await banner(), false, "after accept: banner gone");
assert.equal(await tag(), true, "after accept: tag inserted");
assert.match(await cookie(), /openwork_ad_consent=accepted/);
await waitFor(async () => (await posthogCookies()).length > 0, "after accept: PostHog cookie");
assert.equal(await cookieDistinctId(), germanVisitor, "after accept: same distinct_id as before the choice");
assert.equal(await regionCookieSet(), false, "DE after accept: no region cookie");
await shot("after-accept-1440");

await navigate("/");
assert.equal(await banner(), false, "accepted reload: no banner");
assert.equal(await tag(), true, "accepted reload: tag");
assert.equal(insightRequested(), true, "accepted reload: insight requested");
await waitForPageview("accepted reload");
assert.equal(oneVisitor("accepted reload", await cookieDistinctId()), germanVisitor, "accepted reload: same visitor");

await scrollToBottom();
assert.equal(await footerLink(), true, "footer link");
await shot("footer-cookie-settings-1440");
await click("Cookie settings");
assert.equal(await banner(), true, "reopened banner");
await shot("footer-reopened-1440");
await click("Reject");
assert.match(await cookie(), /openwork_ad_consent=rejected/);
await assertNothingStored("after reject");
await navigate("/");
assert.equal(await banner(), false, "rejected reload: no banner");
assert.equal(await tag(), false, "rejected reload: no tag");
assert.equal(insightRequested(), false, "rejected reload: no insight request");
await waitForPageview("rejected reload");
await assertNothingStored("rejected reload");
assert.equal(await regionCookieSet(), false, "DE after reject: no region cookie");

await reset();
await country("US");
consentDelayMs = 3000;
await navigate("/pricing", 1000);
assert.equal(await initPersistence(), "memory", "US first visit: PostHog starts in memory");
await assertNothingStored("US before the country is known");
await waitFor(async () => (await posthogCookies()).length > 0, "US: PostHog cookie after the country is known");
consentDelayMs = 0;
await waitForPageview("US first visit");
assert.equal(await banner(), false, "US: no banner");
assert.equal(await tag(), true, "US: tag by default");
assert.equal(await regionCookieSet(), true, "US first visit: region cookie set");
const americanVisitor = oneVisitor("US first visit", await cookieDistinctId());

await navigate("/pricing");
assert.equal(consentRequested(), false, "US second load: no /api/ad-consent request");
assert.equal(await initPersistence(), "localStorage+cookie", "US second load: PostHog starts stored");
await waitForPageview("US second load");
assert.equal(oneVisitor("US second load", await cookieDistinctId()), americanVisitor, "US second load: same distinct_id as the first visit");
assert.equal(await banner(), false, "US second load: no banner");
assert.equal(await tag(), true, "US second load: tag");
await shot("us-default-1440");

await reset();
await send("Network.setCookie", {
  name: POSTHOG_COOKIE,
  value: encodeURIComponent(JSON.stringify({ distinct_id: SEEDED_ID, $device_id: SEEDED_ID })),
  url: base,
  path: "/",
});
consentDelayMs = 3000;
await navigate("/pricing", 1000);
assert.equal(await initPersistence(), "memory", "US with an older PostHog cookie: starts in memory");
await waitFor(regionCookieSet, "US with an older PostHog cookie: region cookie");
consentDelayMs = 0;
await sleep(1500);
assert.equal(await cookieDistinctId(), SEEDED_ID, "US with an older PostHog cookie: stored distinct_id kept");
assert.equal(await liveDistinctId(), SEEDED_ID, "US with an older PostHog cookie: PostHog uses the stored distinct_id");
const seededCookie = await evaluate(`JSON.parse(decodeURIComponent(document.cookie.split(";").map(c => c.trim()).find(c => c.startsWith(${JSON.stringify(POSTHOG_COOKIE)} + "=")).split("=").slice(1).join("=")))`);
assert.equal(seededCookie.$device_id, SEEDED_ID, "US with an older PostHog cookie: stored device id kept");
const seededLocal = await evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(POSTHOG_COOKIE)}) ?? "{}")`);
assert.equal(seededLocal.distinct_id, SEEDED_ID, "US with an older PostHog cookie: local storage has the stored distinct_id");
for (const stored of [seededCookie, seededLocal]) assert.equal("$last_posthog_reset" in stored, false, "US with an older PostHog cookie: no reset marker left on events");
await navigate("/pricing");
await waitForPageview("US with an older PostHog cookie, next load");
assert.equal(oneVisitor("US with an older PostHog cookie, next load", await cookieDistinctId()), SEEDED_ID, "next load: still the stored distinct_id");

await device("phone");
await country("GB");
await reset();
await navigate("/pricing");
assert.equal(await banner(), true, "GB phone: banner");
await assertNothingStored("GB phone");
await scrollToBottom();
await shot("footer-390");
console.log("flag on: ok");
process.exit(0);
