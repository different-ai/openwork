import { randomBytes } from "node:crypto";

// Continue revokes both issued tickets and viewer requests still awaiting I/O.
// Serialize takeover/resume so a delayed takeover cannot undo Continue.
export class ViewerTickets {
  #tickets = new Map();
  #generation = 0;
  #pending = Promise.resolve();
  constructor(clock = Date.now) { this.clock = clock; }
  get generation() { return this.#generation; }
  assertCurrent(generation) {
    if (generation !== this.#generation) throw Object.assign(new Error("Viewer access changed. Refresh the computer view."), { code: "viewer_revoked" });
  }
  revoke() { this.#generation++; this.#tickets.clear(); return this.#generation; }
  run(generation, action) {
    const result = this.#pending.then(async () => {
      this.assertCurrent(generation);
      const value = await action();
      this.assertCurrent(generation);
      return value;
    });
    this.#pending = result.catch(() => {});
    return result;
  }
  issue(value, generation) {
    this.assertCurrent(generation);
    const now = this.clock();
    for (const [key, ticket] of this.#tickets) if (ticket.expiresAt <= now) this.#tickets.delete(key);
    if (this.#tickets.size >= 16) throw Object.assign(new Error("Close an existing viewer before opening another."), { code: "too_many_viewers" });
    const token = randomBytes(32).toString("base64url");
    this.#tickets.set(token, { ...value, generation, expiresAt: now + 15_000 });
    return token;
  }
  /** Uses up a token: `{ ticket }` when this connection may stream, otherwise `{ refused }` with the reason. */
  admit(token, origin) {
    const ticket = this.#tickets.get(token);
    this.#tickets.delete(token);
    if (!ticket || ticket.generation !== this.#generation) return { refused: "no_ticket" };
    if (ticket.expiresAt <= this.clock()) return { refused: "expired" };
    if (ticket.origin !== origin) return { refused: "origin" };
    return { ticket };
  }
}

/**
 * Counts of refused stream connections by reason, handed to the runner with the next viewer request so its log shows
 * why a viewer could not connect. Only reason codes: never a token or an address.
 */
export class ViewerRefusals {
  #counts = {};
  add(reason) { this.#counts[reason] = (this.#counts[reason] ?? 0) + 1; }
  take() { const counts = this.#counts; this.#counts = {}; return counts; }
}
