#!/usr/bin/env node
// Drives the phone "email me the download link" flow in an already running headless Chrome,
// against a landing dev server whose DEN_API_URL points at a local development Den with DEN_DEPLOYMENT=cloud.
// node scripts/check-download-link-browser.mjs --base-url http://127.0.0.1:3077 --den http://127.0.0.1:8795 --cdp http://127.0.0.1:9377 --screenshots /absolute/output/path
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
const option = key => args[args.indexOf(key) + 1];
for (const key of ["--base-url", "--den", "--cdp", "--screenshots"]) assert.ok(args.includes(key) && option(key), `Required: ${key}`);
const base = option("--base-url");
const den = option("--den");
const output = option("--screenshots");
await mkdir(output, { recursive: true });

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CAMPAIGN = "utm_source=reddit&utm_medium=paid-social&utm_campaign=reddit-cowork-alt&utm_content=a3";

const target = await (await fetch(`${option("--cdp")}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let id = 0;
const pending = new Map();
let onLoad = () => {};
ws.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id) {
    if (message.method === "Page.loadEventFired") onLoad();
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
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function device(kind) {
  const phone = kind === "phone";
  await send("Emulation.setUserAgentOverride", { userAgent: phone ? PHONE : DESKTOP });
  await send("Emulation.setDeviceMetricsOverride", { width: phone ? 390 : 1440, height: phone ? 844 : 1000, deviceScaleFactor: 2, mobile: phone });
}
async function navigate(path) {
  const loaded = new Promise(resolve => { onLoad = resolve; });
  await send("Page.navigate", { url: `${base}${path}` });
  await loaded;
  await evaluate("document.fonts.ready.then(() => true)");
  await new Promise(resolve => setTimeout(resolve, 1200));
}
async function shot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(join(output, `${name}.png`), Buffer.from(data, "base64"));
}
async function waitFor(expression, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.fail(`Timed out waiting for ${label}`);
}
async function type(selector, text) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await send("Input.insertText", { text });
}
const text = () => evaluate("document.querySelector('main').innerText");
async function checkPhoneEntry() {
  const links = `Array.from(document.querySelectorAll('a')).filter(a => a.textContent.trim() === 'Try OpenWork free')`;
  assert.deepEqual(await evaluate(`${links}.map(a => [a.href, a.target])`), [["https://web.openworklabs.com/", ""]]);
  await evaluate(`document.querySelector('[aria-label="Open navigation menu"]').click()`);
  await waitFor(`${links}.length === 2`, "phone menu and page both offer Web");
  assert.equal(await evaluate(`${links}.every(a => a.href === "https://web.openworklabs.com/" && !a.target)`), true);
  await evaluate(`document.querySelector('[aria-label="Close navigation menu"]').click()`);
}
async function lastEmail() {
  const listed = await (await fetch(`${den}/v1/dev/emails?template=downloadLink`)).json();
  const html = await (await fetch(`${den}/v1/dev/emails/last?template=downloadLink`)).text();
  return { to: listed.emails.map(email => email.to), html: html.replaceAll("&amp;", "&") };
}

try {
  for (const domain of ["Page", "Runtime"]) await send(`${domain}.enable`);
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });

  const address = `reader+${Date.now().toString(36)}@example.test`;

  await device("phone");
  await navigate(`/alternatives/claude-cowork?${CAMPAIGN}`);
  await waitFor(`Boolean(document.querySelector('main input[type="email"]'))`, "the email field on a phone");
  assert.ok((await text()).includes("Open in browser instead"));
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "no sideways scroll on a phone");
  await shot("cowork-phone-form");

  await navigate("/pricing");
  await checkPhoneEntry();
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('main a[href*="/dashboard/billing"]'), a => a.href)`), [
    "https://app.openworklabs.com/dashboard/billing",
    "https://app.openworklabs.com/dashboard/billing?plan=enterprise",
  ]);
  await navigate("/");
  await checkPhoneEntry();
  assert.equal((await text()).includes("Open in browser instead"), false);
  await evaluate(`document.querySelector('main input[type="email"]').closest('details').querySelector('summary').click()`);
  await waitFor(`Boolean(document.querySelector('main input[type="email"]'))`, "the email field on the homepage");
  assert.equal(await evaluate(`document.querySelector('main input[type="email"]').labels.length`), 1, "the field has a label");
  await shot("home-phone-form");

  await type('main input[type="email"]', "not-an-email");
  await evaluate(`document.querySelector('main form button[type="submit"]').click()`);
  assert.equal(await evaluate(`document.querySelector('main form').checkValidity()`), false, "an invalid address is not sent");
  await evaluate(`document.querySelector('main input[type="email"]').select()`);
  await send("Input.insertText", { text: address });
  await new Promise(resolve => setTimeout(resolve, 1600));
  await evaluate(`document.querySelector('main form button[type="submit"]').click()`);
  await waitFor(`document.querySelector('main').innerText.includes("Link emailed to ${address}")`, "the sent confirmation");
  await shot("home-phone-sent");

  const delivered = await lastEmail();
  assert.equal(delivered.to[0], address);
  assert.ok(delivered.html.includes(`https://openworklabs.com/download?${CAMPAIGN}&ref=emailed-link`), "the emailed link keeps the ad's campaign");
  console.log(`PASS phone: the link was emailed to ${address} with the campaign it arrived with`);

  await device("desktop");
  await navigate("/pricing");
  assert.equal(await evaluate(`document.querySelector('main a[href*="mode=sign-up"]').href`), "https://app.openworklabs.com/?mode=sign-up");
  await navigate("/");
  assert.equal(await evaluate(`document.querySelectorAll('a[href^="https://web.openworklabs.com"]').length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll('main input[type="email"]').length`), 0, "no email field on a computer");
  await navigate("/alternatives/claude-cowork");
  assert.equal(await evaluate(`document.querySelectorAll('main input[type="email"]').length`), 0, "no email field on a computer");
  assert.ok((await text()).includes("Download OpenWork free"));
  assert.equal(await evaluate(`Boolean(document.querySelector('main header a[href="/enterprise"]'))`), true, "buyers get a way to the enterprise page");
  await shot("cowork-desktop");
  console.log("PASS computer: the download button is unchanged and the enterprise link is there");

  for (const path of ["/alternatives/claude-desktop", "/alternatives/open-source-claude"]) {
    await device("phone");
    await navigate(path);
    await waitFor(`Boolean(document.querySelector('main input[type="email"]'))`, `the email field on a phone at ${path}`);
    await device("desktop");
    await navigate(path);
    assert.equal(await evaluate(`document.querySelectorAll('main input[type="email"]').length`), 0, `no email field on a computer at ${path}`);
  }

  for (const kind of ["desktop", "phone"]) {
    await device(kind);
    await navigate("/bring-to-your-team");
    assert.equal(await evaluate('document.querySelectorAll("h1").length'), 1);
    assert.equal(await evaluate(`document.querySelectorAll('main header button').length`), 1, "one button copies the message");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `no sideways scroll on a ${kind}`);
    await shot(`bring-to-your-team-${kind}`);
    await evaluate(`document.getElementById("message").scrollIntoView()`);
    await shot(`bring-to-your-team-message-${kind}`);
  }
  console.log("PASS /bring-to-your-team on a computer and a phone");
} finally {
  await fetch(`${option("--cdp")}/json/close/${target.id}`).catch(() => {});
  ws.close();
}
