import assert from "node:assert/strict";
import { test } from "node:test";
import { ViewerRefusals, ViewerTickets } from "./viewer-tickets.mjs";

const ORIGIN = "https://app.example.test";

function tickets() {
  let now = 1_000;
  const issued = new ViewerTickets(() => now);
  return { issued, later: ms => { now += ms; } };
}

test("a ticket streams once, from the origin it was issued for", () => {
  const { issued } = tickets();
  const token = issued.issue({ view: "browser", control: false, origin: ORIGIN }, issued.generation);
  assert.equal(issued.admit(token, ORIGIN).ticket?.view, "browser");
  assert.deepEqual(issued.admit(token, ORIGIN), { refused: "no_ticket" });
});

test("each refusal names its reason", () => {
  const { issued, later } = tickets();
  const issue = () => issued.issue({ view: "browser", control: false, origin: ORIGIN }, issued.generation);
  assert.deepEqual(issued.admit(issue(), "file://"), { refused: "origin" });
  assert.deepEqual(issued.admit(undefined, ORIGIN), { refused: "no_ticket" });
  const stale = issue();
  later(15_000);
  assert.deepEqual(issued.admit(stale, ORIGIN), { refused: "expired" });
  const revoked = issue();
  issued.revoke();
  assert.deepEqual(issued.admit(revoked, ORIGIN), { refused: "no_ticket" });
});

test("refusals are counted by reason and handed over once", () => {
  const refusals = new ViewerRefusals();
  refusals.add("origin");
  refusals.add("origin");
  refusals.add("expired");
  assert.deepEqual(refusals.take(), { origin: 2, expired: 1 });
  assert.deepEqual(refusals.take(), {});
});
