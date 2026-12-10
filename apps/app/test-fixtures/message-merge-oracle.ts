import assert from "node:assert/strict";
import type { UIMessage } from "ai";

import {
  mergeSnapshotAndLiveMessages,
  mergeSnapshotIntoCachedMessages,
  upsertMessageByChronology,
} from "../src/react-app/domains/session/sync/message-merge.ts";

function row(id: string, created: number | null | undefined): UIMessage {
  return { id, role: "assistant", metadata: { opencode: { created } }, parts: [] };
}

const appendLive = (snapshot: UIMessage[], live: UIMessage[]) =>
  mergeSnapshotAndLiveMessages(snapshot, live, { appendLiveOnlyMessages: true });

function assertSameRows(actual: UIMessage[], expected: UIMessage[], context: string) {
  assert.equal(actual.length, expected.length, context);
  expected.forEach((item, index) => assert.equal(actual[index], item, context));
}


const mergedMessageCache = new WeakMap<UIMessage, WeakMap<UIMessage, UIMessage>>();
const messageSignatureCache = new WeakMap<UIMessage, string>();

function messageSignature(message: UIMessage) {
  const cached = messageSignatureCache.get(message);
  if (cached) return cached;
  const signature = JSON.stringify(message);
  messageSignatureCache.set(message, signature);
  return signature;
}

function mergeMessageParts(snapshotMessage: UIMessage, cachedMessage: UIMessage) {
  const cachedTools = new Map(cachedMessage.parts.flatMap((part) =>
    part.type === "dynamic-tool" ? [[part.toolCallId, part] as const] : []));
  const snapshotToolIds = new Set(snapshotMessage.parts.flatMap((part) =>
    part.type === "dynamic-tool" ? [part.toolCallId] : []));
  const parts = snapshotMessage.parts.map((part, index) => {
    if (part.type === "dynamic-tool") {
      const cached = cachedTools.get(part.toolCallId);
      if (cached?.toolName === part.toolName
        && (cached.state === "output-available" || cached.state === "output-error")
        && (part.state === "input-streaming" || part.state === "input-available")) return cached;
      return part;
    }
    const cachedPart = cachedMessage.parts[index];
    if (!cachedPart) return part;

    if (
      (part.type === "text" || part.type === "reasoning") &&
      cachedPart.type === part.type &&
      cachedPart.text.length > part.text.length
    ) {
      return { ...part, text: cachedPart.text };
    }

    return part;
  });

  parts.push(...cachedMessage.parts.filter((part, index) => part.type === "dynamic-tool"
    ? !snapshotToolIds.has(part.toolCallId)
    : index >= snapshotMessage.parts.length));

  return parts;
}

function mergeSnapshotMessageWithCached(snapshotMessage: UIMessage, cachedMessage: UIMessage): UIMessage {
  const cachedMerges = mergedMessageCache.get(snapshotMessage);
  const cachedMerge = cachedMerges?.get(cachedMessage);
  if (cachedMerge) return cachedMerge;

  const metadata = snapshotMessage.metadata ?? cachedMessage.metadata;
  const merged: UIMessage = {
    ...snapshotMessage,
    ...(metadata === undefined ? {} : { metadata }),
    parts: mergeMessageParts(snapshotMessage, cachedMessage),
  };
  const result = messageSignature(merged) === messageSignature(cachedMessage)
    ? cachedMessage
    : merged;
  if (cachedMerges) {
    cachedMerges.set(cachedMessage, result);
  } else {
    mergedMessageCache.set(snapshotMessage, new WeakMap([[cachedMessage, result]]));
  }
  return result;
}

function legacyMessageCreated(message: UIMessage) {
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return null;

  const opencode = metadata.opencode;
  if (!opencode || typeof opencode !== "object" || !("created" in opencode)) return null;

  const created = opencode.created;
  return typeof created === "number" ? created : null;
}

function insertMessageByChronology(messages: UIMessage[], message: UIMessage, sourceOrder: UIMessage[]) {
  const created = legacyMessageCreated(message);
  if (created !== null) {
    const timestampIndex = messages.findIndex((existing) => {
      const existingCreated = legacyMessageCreated(existing);
      return existingCreated !== null && existingCreated > created;
    });
    if (timestampIndex !== -1) {
      messages.splice(timestampIndex, 0, message);
      return;
    }
  }

  const sourceIndex = sourceOrder.findIndex((item) => item.id === message.id);
  if (sourceIndex !== -1) {
    for (let index = sourceIndex + 1; index < sourceOrder.length; index += 1) {
      const nextIndex = messages.findIndex((item) => item.id === sourceOrder[index]?.id);
      if (nextIndex !== -1) {
        messages.splice(nextIndex, 0, message);
        return;
      }
    }

    for (let index = sourceIndex - 1; index >= 0; index -= 1) {
      const previousIndex = messages.findIndex((item) => item.id === sourceOrder[index]?.id);
      if (previousIndex !== -1) {
        messages.splice(previousIndex + 1, 0, message);
        return;
      }
    }
  }

  messages.push(message);
}

function sortFullyTimestampedMessages(messages: UIMessage[]) {
  const withCreated = messages.map((message, index) => ({ message, index, created: legacyMessageCreated(message) }));
  if (withCreated.some((item) => item.created === null)) return messages;

  return withCreated
    .sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || a.index - b.index)
    .map((item) => item.message);
}

function mergeMissingMessagesByChronology(messages: UIMessage[], missing: UIMessage[], sourceOrder: UIMessage[]) {
  if (missing.length > 0) {
    const byCreated = new Map<number, UIMessage>();
    for (const message of [...messages, ...missing]) {
      const created = legacyMessageCreated(message);
      if (created === null || !Number.isFinite(created) || byCreated.has(created)) break;
      byCreated.set(created, message);
    }
    if (byCreated.size === messages.length + missing.length) {
      return [...byCreated]
        .sort(([a], [b]) => a - b)
        .map(([, message]) => message);
    }
  }

  for (const message of missing) insertMessageByChronology(messages, message, sourceOrder);
  return sortFullyTimestampedMessages(messages);
}

function legacyUpsertMessageByChronology(messages: UIMessage[], message: UIMessage) {
  const sourceIndex = messages.findIndex((existing) => existing.id === message.id);
  const result = messages.filter((existing) => existing.id !== message.id);
  if (sourceIndex === -1) return mergeMissingMessagesByChronology(result, [message], messages);

  let insertionIndex = sourceIndex;
  const created = legacyMessageCreated(message);
  if (created !== null) {
    for (let index = 0; index < result.length; index += 1) {
      const existingCreated = legacyMessageCreated(result[index]);
      if (existingCreated === null) continue;
      if (existingCreated < created) insertionIndex = Math.max(insertionIndex, index + 1);
      if (existingCreated > created) {
        insertionIndex = Math.min(insertionIndex, index);
        break;
      }
    }
  }
  result.splice(insertionIndex, 0, message);
  return result;
}

function legacyMergeSnapshotAndLiveMessages(
  snapshotMessages: UIMessage[],
  liveMessages: UIMessage[],
  options: { appendLiveOnlyMessages?: boolean } = {},
) {
  if (snapshotMessages.length === 0) return liveMessages;
  if (liveMessages.length === 0) return snapshotMessages;

  const liveById = new Map(liveMessages.map((message) => [message.id, message]));
  const snapshotIds = new Set(snapshotMessages.map((message) => message.id));
  const merged = snapshotMessages.map((snapshotMessage) => {
    const liveMessage = liveById.get(snapshotMessage.id);
    return liveMessage ? mergeSnapshotMessageWithCached(snapshotMessage, liveMessage) : snapshotMessage;
  });

  const missing = options.appendLiveOnlyMessages
    ? liveMessages.filter((message) => !snapshotIds.has(message.id))
    : [];
  return mergeMissingMessagesByChronology(merged, missing, liveMessages);
}

function legacyMergeSnapshotIntoCachedMessages(snapshotMessages: UIMessage[], cachedMessages: UIMessage[]) {
  if (snapshotMessages.length === 0) return cachedMessages;
  if (cachedMessages.length === 0) return snapshotMessages;

  const snapshotById = new Map(snapshotMessages.map((message) => [message.id, message]));
  const cachedById = new Map(cachedMessages.map((message) => [message.id, message]));
  const seen = new Set<string>();
  const merged = snapshotMessages.map((message) => {
    seen.add(message.id);
    const snapshotMessage = snapshotById.get(message.id);
    const cachedMessage = cachedById.get(message.id);
    return snapshotMessage && cachedMessage
      ? mergeSnapshotMessageWithCached(snapshotMessage, cachedMessage)
      : message;
  });

  const missing: UIMessage[] = [];
  for (const message of cachedMessages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    missing.push(message);
  }

  return mergeMissingMessagesByChronology(merged, missing, cachedMessages);
}

const mergeVariants = [
  { actual: mergeSnapshotIntoCachedMessages, legacy: legacyMergeSnapshotIntoCachedMessages },
  {
    actual: (a: UIMessage[], b: UIMessage[]) => mergeSnapshotAndLiveMessages(a, b, { appendLiveOnlyMessages: false }),
    legacy: (a: UIMessage[], b: UIMessage[]) => legacyMergeSnapshotAndLiveMessages(a, b, { appendLiveOnlyMessages: false }),
  },
  { actual: appendLive, legacy: (a: UIMessage[], b: UIMessage[]) => legacyMergeSnapshotAndLiveMessages(a, b, { appendLiveOnlyMessages: true }) },
];

let seed = 0x6b2d71e3;
const random = (max: number) => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) % max;
};
const oddTimes = [null, undefined, NaN, Infinity, -Infinity, +0, -0, 1, 1, 2, 3];
for (let trial = 0; trial < 10_300; trial += 1) {
  const deep = trial >= 10_000;
  const mode = random(4);
  const idCount = deep ? 200 + random(401) : 1 + random(20);
  const makeRow = (id: string) => {
    const created = mode === 0 ? random(10_000) : mode === 1 ? random(4) : mode === 2
      ? oddTimes[random(oddTimes.length)] : oddTimes[2 + random(oddTimes.length - 2)];
    const item = row(id, created);
    if (mode === 2 && random(3) === 0) delete item.metadata;
    const part = { type: random(4) === 0 ? "reasoning" : "text", text: "x".repeat(random(5)), state: "done" } as const;
    if (random(3) !== 0) item.parts.push(Object.freeze(part));
    Object.freeze(item.parts);
    return Object.freeze(item);
  };
  const makeRows = () => Array.from({ length: deep ? 100 + random(201) : random(23) }, () => makeRow(`id-${random(idCount)}`));
  const snapshot = makeRows();
  const source = makeRows();
  if (snapshot.length > 0 && source.length > 0 && random(2) === 0) source[random(source.length)] = snapshot[random(snapshot.length)];
  Object.freeze(snapshot);
  Object.freeze(source);
  const upsert = makeRow(random(2) === 0 ? "new-id" : source[random(source.length || 1)]?.id ?? "new-id");
  assertSameRows(upsertMessageByChronology(source, upsert), legacyUpsertMessageByChronology(source, upsert), `trial ${trial}, upsert`);
  const inputs = new Set([...snapshot, ...source]);

  const expectedToActual = new Map<UIMessage, UIMessage>();
  const actualToExpected = new Map<UIMessage, UIMessage>();
  for (const [variantIndex, { actual, legacy }] of mergeVariants.entries()) {
    const context = `trial ${trial}, mode ${variantIndex}`;
    const expected = legacy(snapshot, source);
    const result = actual(snapshot, source);
    assert.deepEqual(result, expected, context);
    if (expected === snapshot || expected === source) assert.equal(result, expected, context);
    assertSameRows(actual(snapshot, source), result, context);
    for (const [index, item] of expected.entries()) {
      const current = result[index];
      if (inputs.has(item)) {
        assert.equal(current, item, context);
      } else {
        assert.equal(inputs.has(current), false, context);
        assert.equal(current, expectedToActual.get(item) ?? current, context);
        assert.equal(item, actualToExpected.get(current) ?? item, context);
        expectedToActual.set(item, current);
        actualToExpected.set(current, item);
      }
    }
  }
}
