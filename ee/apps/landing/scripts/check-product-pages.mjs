#!/usr/bin/env node
// Read-only check that the product pages are first-class: reachable from
// the Products menu and each other, indexed, readable by agents, and free of
// dead links. Runs against a landing build that is already serving.
//
//   node scripts/check-product-pages.mjs --base-url http://localhost:3081
import assert from "node:assert/strict";

const index = process.argv.indexOf("--base-url");
const base = index >= 0 ? process.argv[index + 1] : undefined;
if (!base) throw new Error("Pass --base-url for the running landing build.");
const origin = new URL(base);
const canonicalOrigin = "https://openworklabs.com";

// The Products menu, in order. `faq` is false for a page with no FAQ section.
const products = [
  { path: "/connect", name: "MCP Gateway", faq: false },
  { path: "/ai-gateway", name: "AI Gateway", faq: true },
  { path: "/desktop", name: "Desktop App", faq: true },
  { path: "/workbot", name: "Workbot", faq: false },
  { path: "/cloud", name: "Cloud App", faq: true }
];

const get = (path, accept = "text/html") =>
  fetch(new URL(path, origin), { headers: { Accept: accept }, redirect: "manual", signal: AbortSignal.timeout(30_000) });

const text = (html) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<");
const hrefs = (html) => [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1].replace(/&amp;/g, "&"));

const sitemap = await (await get("/sitemap.xml")).text();
const llms = await (await get("/llms.txt")).text();
const home = await (await get("/")).text();
const hero = home.match(/<main\b[^>]*>\s*<section\b[\s\S]*?<\/section>/)?.[0];
assert.ok(hero, "Home page has a hero");
assert.match(text(hero), /Frontier Lab UX\.\s*Without the lock-in\./);
const positioning = "OpenWork is the open-source alternative to Claude Cowork and Anthropic’s wider work suite.";
assert.ok(text(hero).includes(positioning), "Hero covers both Cowork and the wider work suite");
assert.ok(llms.includes(positioning), "llms.txt matches the homepage positioning");
assert.match(hero, /<a [^>]*class="lp-btn[^"<>]*"[^>]*>Book a demo<\/a>/);
assert.ok(hrefs(hero).includes("/download"), "Desktop download stays available beside the demo");
const homeMarkdown = await (await get("/", "text/markdown")).text();
assert.match(homeMarkdown, /Frontier Lab UX\. Without the lock-in\./);
assert.ok(homeMarkdown.includes(positioning), "Homepage Markdown matches the hero");
assert.match(homeMarkdown, /Book a demo/);
assert.match(homeMarkdown, /native iPhone chat app is in development/);
assert.match(home, /Switch model providers without changing workspaces/);
assert.match(home, /Claude Tag/);
const main = home.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? "";
let last = -1;
for (const id of ["desktop-app", "ai-gateway", "mcp-gateway", "cloud-app", "comparison"]) {
  const index = main.indexOf(`id="${id}"`);
  assert.ok(index > last, `Desktop-first section order: ${id}`);
  last = index;
}
const demo = main.slice(main.indexOf('id="desktop-app"'), main.indexOf('id="ai-gateway"'));
assert.match(text(demo), /invoices\.xlsx[\s\S]*203 rows[\s\S]*Invoices by client[\s\S]*Interactive artifact/);
assert.match(main, /<details id="compare-details"/);
assert.match(main, /<details id="faq-details"/);
assert.ok(!home.includes('aria-label="OpenWork products"'), "Desktop example stands on its own");
for (const name of ["Concentrate AI", "OpenRouter", "Amazon Bedrock", "LiteLLM"]) {
  assert.ok(text(home).includes(name) && homeMarkdown.includes(name), `${name} appears in HTML and Markdown`);
}
for (const path of ["/docs/ai-gateway/provider-support", "/docs/cloud/share-with-your-team/mcp-server-compatibility", "/workbot", "/docs/workbot/my-bot"]) {
  assert.ok(hrefs(home).includes(path), `Homepage links to ${path}`);
}
assert.ok(hrefs(home).includes("/enterprise#comparison"));
assert.match(homeMarkdown, /SSO starts on Team/);
assert.match(home, /Remote sessions/);
assert.match(homeMarkdown, /Claude Tag/);
assert.match(homeMarkdown, /Remote sessions/);
assert.match(home, /Duet · select plans/);
assert.match(home, /Live artifacts: dashboards with connected data/);
assert.doesNotMatch(homeMarkdown, /Coming soon: Dispatch/);
const comparison = await (await get("/alternatives/claude-cowork", "text/markdown")).text();
assert.match(comparison, /Native phone app .*No \(planned\)/);
assert.match(comparison, /Remote sessions: .*\| Yes .*\| No .*\| Yes /);
assert.match(comparison, /Claude Tag lets Team and Enterprise/);
assert.match(comparison, /Live artifacts and connected dashboards .*Unverified .*Yes /);
assert.match(comparison, /Claude Duet is a separate app/);
const controls = await (await get("/enterprise")).text();
for (const page of [comparison, text(controls)]) {
  assert.match(page, /Add and remove members through SCIM/);
  assert.match(page, /Rolling out on Enterprise with OpenCode v2/);
  assert.match(page, /CSV or NDJSON/);
  assert.match(page, /Den, the admin console, is source-available/);
}

const menu = home.match(/<ul class="lp-products-menu[\s\S]*?<\/ul>/)?.[0];
assert.ok(menu, "Home page has the Products menu");
const guide = "/alternatives/claude-cowork#workflows";
assert.deepEqual(hrefs(menu), ["/desktop", "/workbot", "/connect", "/ai-gateway", "/cloud", guide]);
const guideHtml = await (await get("/alternatives/claude-cowork")).text();
const workflows = guideHtml.match(/<section id="workflows"[\s\S]*?<\/section>/)?.[0] ?? "";
for (const term of ["Claude Cowork", "Claude Artifacts", "Claude Duet", "Claude Tag", "Claude Mobile", "Claude Enterprise"]) {
  assert.ok(workflows.includes(term) && comparison.includes(term), `Workflow mapping for ${term}`);
}

const localLinks = new Map();

for (const product of products) {
  const { path } = product;
  const response = await get(path);
  assert.equal(response.status, 200, path);
  const html = await response.text();

  assert.equal((html.match(/<h1\b/g) ?? []).length, 1, `${path}: exactly one h1`);
  const canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/)?.[1];
  assert.equal(canonical, `${canonicalOrigin}${path}`, `${path}: canonical`);
  assert.ok(html.match(/<meta\b[^>]*name="description"[^>]*content="[^"]{50,}"/), `${path}: meta description`);
  assert.ok(sitemap.includes(`<loc>${canonicalOrigin}${path}</loc>`), `${path}: in the sitemap`);
  assert.ok(llms.includes(`${canonicalOrigin}${path}`), `${path}: linked from llms.txt`);

  const ownMenu = html.match(/<ul class="lp-products-menu[\s\S]*?<\/ul>/)?.[0] ?? "";
  const current = ownMenu.match(/<a\b[^>]*aria-current="page"[^>]*>/)?.[0] ?? "";
  assert.ok(current.includes(`href="${path}"`), `${path}: marked as the current product in the menu`);

  assert.ok(hrefs(html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? "").includes(guide), `${path}: workflow guide in page body`);
  if (path !== "/workbot") {
    assert.ok(html.includes("Reset demo") && html.includes("Try it · Sample data"), `${path}: labeled interactive preview with reset`);
  }
  const primary = {
    "/desktop": "/download",
    "/connect": "#setup",
    "/cloud": "https://app.openworklabs.com/dashboard/members",
    "/ai-gateway": "https://app.openworklabs.com/dashboard/ai-gateway/providers/new",
    "/workbot": "https://chat.openworklabs.com/"
  }[path];
  const heroAction = html.match(/<main\b[\s\S]*?<a\b[^>]*class="lp-pill-primary[^>]*>/)?.[0].split("<a ").pop();
  assert.ok(heroAction?.includes(`href="${primary}"`), `${path}: primary link goes to ${primary}`);
  for (const link of hrefs(html).filter((href) => href.startsWith("#") && href.length > 1)) {
    assert.ok(html.includes(`id="${link.slice(1)}"`), `${path}: ${link} has a target`);
  }
  if (path === "/connect") {
    const body = text(html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? "");
    assert.match(body, /Share Google Drive[\s\S]*Who can use it[\s\S]*Optional MCP setup[\s\S]*MCP URL/);
    assert.ok(hrefs(html).includes("#sharing"));
    assert.match(html, /https:\/\/api\.openworklabs\.com\/mcp\/agent/);
  }
  if (path === "/cloud") assert.ok(html.includes('id="workbot"') && html.includes('id="web"'));
  if (path === "/workbot") {
    assert.match(text(ownMenu), /WorkbotPersonal and proactive agents/);
    assert.match(text(html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? ""), /WorkbotPersonal and proactive agents/);
    for (const href of ["#setup", "/docs/workbot/overview", "/docs/workbot/my-bot", "/docs/slack/overview", "/cloud#web"]) {
      assert.ok(hrefs(html).includes(href), `Workbot links to ${href}`);
    }
  }
  const others = html.match(/<nav\b[^>]*aria-label="Other OpenWork products"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(others, `${path}: links to the other products`);
  assert.deepEqual(
    hrefs(others).sort(),
    products.filter((other) => other.path !== path).map((other) => other.path).sort(),
    `${path}: the other products, and not itself`
  );

  if (product.faq) {
    const schemas = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((match) => JSON.parse(match[1]));
    const faq = schemas.find((schema) => schema["@type"] === "FAQPage");
    assert.ok(faq?.mainEntity.length, `${path}: FAQ schema`);
    const visible = text(html);
    for (const question of faq.mainEntity) {
      assert.ok(visible.includes(question.name), `${path}: FAQ question is visible: ${question.name}`);
      assert.ok(visible.includes(question.acceptedAnswer.text), `${path}: FAQ answer is visible: ${question.name}`);
    }
  }

  const markdownResponse = await get(path, "text/markdown");
  assert.equal(markdownResponse.status, 200, `${path}: Markdown for agents`);
  assert.match(markdownResponse.headers.get("content-type"), /^text\/markdown/);
  assert.match(markdownResponse.headers.get("vary"), /Accept/i);
  assert.ok((await markdownResponse.text()).startsWith("# "), `${path}: Markdown starts with a heading`);

  for (const href of hrefs(html)) {
    // Docs are proxied to Mintlify and checked by check-agent-links.mjs.
    if (!href.startsWith("/") || href.startsWith("/docs")) continue;
    const target = href.split("#")[0];
    if (!localLinks.has(target)) localLinks.set(target, path);
  }
}

for (const [target, from] of localLinks) {
  const response = await get(target);
  assert.ok(response.status >= 200 && response.status < 400, `${from}: link to ${target} answers ${response.status}`);
}

console.log(`ok ${products.length} product pages, ${localLinks.size} local links`);
