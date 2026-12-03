import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PosthogPersonLink } from "./posthog-person-link";

const original = { key: process.env.NEXT_PUBLIC_POSTHOG_KEY, host: process.env.NEXT_PUBLIC_POSTHOG_HOST };

function configure(key: string | undefined, host: string | undefined) {
  if (key === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_KEY; else process.env.NEXT_PUBLIC_POSTHOG_KEY = key;
  if (host === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_HOST; else process.env.NEXT_PUBLIC_POSTHOG_HOST = host;
}

afterEach(() => configure(original.key, original.host));

test("a user row links to that person's activity in PostHog in a new tab", () => {
  configure("phc_test", "https://us.i.posthog.com");
  const html = renderToStaticMarkup(<PosthogPersonLink userId="user_dana_1" />);
  assert.ok(html.includes('href="https://us.posthog.com/project/phc_test/person/user_dana_1"'));
  assert.ok(html.includes('target="_blank"'));
  assert.ok(html.includes('rel="noreferrer"'));
  assert.ok(html.includes(">View activity in PostHog<"));
});

test("the link follows the EU region", () => {
  configure("phc_test", "https://eu.i.posthog.com");
  assert.ok(renderToStaticMarkup(<PosthogPersonLink userId="user_dana_1" />).includes('href="https://eu.posthog.com/project/phc_test/person/user_dana_1"'));
});

test("nothing is shown when PostHog is not set up", () => {
  configure("", "https://us.i.posthog.com");
  assert.equal(renderToStaticMarkup(<PosthogPersonLink userId="user_dana_1" />), "");
  configure(undefined, undefined);
  assert.equal(renderToStaticMarkup(<PosthogPersonLink userId="user_dana_1" />), "");
});
