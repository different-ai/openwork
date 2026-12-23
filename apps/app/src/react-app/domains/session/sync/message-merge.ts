import type { UIMessage } from "ai";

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

export function messageCreated(message: UIMessage) {
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return null;

  const opencode = metadata.opencode;
  if (!opencode || typeof opencode !== "object" || !("created" in opencode)) return null;

  const created = opencode.created;
  return typeof created === "number" ? created : null;
}

const NO_COMPARABLE_CREATED = -Infinity;

class MessageNode {
  readonly message: UIMessage;
  readonly created: number | null;
  parent: MessageNode | null = null;
  left: MessageNode | null = null;
  right: MessageNode | null = null;
  height = 1;
  size = 1;
  maxCreated: number;

  constructor(message: UIMessage) {
    this.message = message;
    const created = messageCreated(message);
    this.created = Number.isNaN(created) ? null : created;
    this.maxCreated = this.created ?? NO_COMPARABLE_CREATED;
  }
}

function size(node: MessageNode | null) {
  return node?.size ?? 0;
}

function height(node: MessageNode | null) {
  return node?.height ?? 0;
}

function refresh(node: MessageNode) {
  node.size = 1 + size(node.left) + size(node.right);
  node.height = 1 + Math.max(height(node.left), height(node.right));
  node.maxCreated = Math.max(
    node.created ?? NO_COMPARABLE_CREATED,
    node.left?.maxCreated ?? NO_COMPARABLE_CREATED,
    node.right?.maxCreated ?? NO_COMPARABLE_CREATED,
  );
}

function rotate(root: MessageNode, toward: "left" | "right", pivot: MessageNode) {
  const away = toward === "left" ? "right" : "left";
  root[away] = pivot[toward];
  if (root[away]) root[away].parent = root;
  pivot[toward] = root;
  pivot.parent = root.parent;
  root.parent = pivot;
  refresh(root);
  refresh(pivot);
  return pivot;
}

function balance(root: MessageNode) {
  refresh(root);
  const { left, right } = root;
  if (left && left.height > height(right) + 1) {
    const pivot = left.right && left.right.height > height(left.left) ? rotate(left, "left", left.right) : left;
    root.left = pivot;
    return rotate(root, "right", pivot);
  }
  if (right && right.height > height(left) + 1) {
    const pivot = right.left && right.left.height > height(right.right) ? rotate(right, "right", right.left) : right;
    root.right = pivot;
    return rotate(root, "left", pivot);
  }
  return root;
}

class MessageSequence {
  private root: MessageNode | null;

  constructor(nodes: MessageNode[]) {
    function build(start: number, end: number, parent: MessageNode | null): MessageNode | null {
      if (start >= end) return null;
      const middle = Math.floor((start + end) / 2);
      const node = nodes[middle];
      node.parent = parent;
      node.left = build(start, middle, node);
      node.right = build(middle + 1, end, node);
      refresh(node);
      return node;
    }
    this.root = build(0, nodes.length, null);
  }

  get length() {
    return size(this.root);
  }

  findFirstGreater(created: number) {
    let node = this.root;
    while (node && node.maxCreated > created) {
      if (node.left && node.left.maxCreated > created) {
        node = node.left;
      } else if (node.created !== null && node.created > created) {
        return node;
      } else {
        node = node.right;
      }
    }
    return null;
  }

  rankOf(node: MessageNode) {
    let rank = size(node.left);
    while (node.parent) {
      const parent = node.parent;
      if (parent.right === node) rank += 1 + size(parent.left);
      node = parent;
    }
    return rank;
  }

  insertAt(rank: number, node: MessageNode) {
    function insert(root: MessageNode | null, parent: MessageNode | null, index: number): MessageNode {
      if (!root) {
        node.parent = parent;
        return node;
      }
      const leftSize = size(root.left);
      if (index <= leftSize) root.left = insert(root.left, root, index);
      else root.right = insert(root.right, root, index - leftSize - 1);
      return balance(root);
    }
    this.root = insert(this.root, null, rank);
  }

  toArray() {
    const messages: UIMessage[] = [];
    function visit(node: MessageNode | null) {
      if (!node) return;
      visit(node.left);
      messages.push(node.message);
      visit(node.right);
    }
    visit(this.root);
    return messages;
  }
}

class ActiveSourcePositions {
  private readonly leafOffset: number;
  private readonly active: Uint8Array;

  constructor(length: number) {
    this.leafOffset = 2 ** Math.ceil(Math.log2(Math.max(1, length)));
    this.active = new Uint8Array(2 * this.leafOffset);
  }

  activate(index: number) {
    for (let node = this.leafOffset + index; node > 0 && !this.active[node]; node = Math.floor(node / 2)) {
      this.active[node] = 1;
    }
  }

  findFirstActiveAfter(index: number) {
    return this.findNeighbor(index, 1);
  }

  findLastActiveBefore(index: number) {
    return this.findNeighbor(index, -1);
  }

  private findNeighbor(index: number, direction: 1 | -1) {
    const nearChild = direction === 1 ? 0 : 1;
    for (let node = this.leafOffset + index; node > 1; node = Math.floor(node / 2)) {
      if (node % 2 !== nearChild || !this.active[node + direction]) continue;
      node += direction;
      while (node < this.leafOffset) {
        const near = node * 2 + nearChild;
        node = this.active[near] ? near : near + direction;
      }
      return node - this.leafOffset;
    }
    return -1;
  }
}

function indexSourcePositions(sourceOrder: UIMessage[]) {
  const firstSourceIndexById = new Map<string, number>();
  const sourcePositionsById = new Map<string, number[]>();
  sourceOrder.forEach(({ id }, index) => {
    const positions = sourcePositionsById.get(id);
    if (positions) positions.push(index);
    else {
      firstSourceIndexById.set(id, index);
      sourcePositionsById.set(id, [index]);
    }
  });

  return { firstSourceIndexById, sourcePositionsById, activePositions: new ActiveSourcePositions(sourceOrder.length) };
}

function insertMissingMessages(messages: UIMessage[], missing: UIMessage[], sourceOrder: UIMessage[] | null) {
  const source = sourceOrder ? indexSourcePositions(sourceOrder) : null;
  const firstResultNodeById = new Map<string, MessageNode>();
  function recordFirstResultAndActivateSourcePositions(node: MessageNode) {
    const id = node.message.id;
    firstResultNodeById.set(id, node);
    if (source) {
      for (const position of source.sourcePositionsById.get(id) ?? []) source.activePositions.activate(position);
    }
  }
  const sequence = new MessageSequence(messages.map((message) => {
    const node = new MessageNode(message);
    if (source && !firstResultNodeById.has(message.id)) recordFirstResultAndActivateSourcePositions(node);
    return node;
  }));

  function firstResultNodeForActivePosition(position: number) {
    const sourceMessage = sourceOrder?.[position];
    return sourceMessage ? firstResultNodeById.get(sourceMessage.id) : undefined;
  }

  function rankFor(node: MessageNode) {
    const later = node.created === null ? null : sequence.findFirstGreater(node.created);
    if (later) return sequence.rankOf(later);

    const sourceIndex = source?.firstSourceIndexById.get(node.message.id);
    if (source && sourceIndex !== undefined) {
      const successor = firstResultNodeForActivePosition(source.activePositions.findFirstActiveAfter(sourceIndex));
      if (successor) return sequence.rankOf(successor);
      const predecessor = firstResultNodeForActivePosition(source.activePositions.findLastActiveBefore(sourceIndex));
      if (predecessor) return sequence.rankOf(predecessor) + 1;
    }
    return sequence.length;
  }

  for (const message of missing) {
    const node = new MessageNode(message);
    const rank = rankFor(node);
    if (source) {
      const first = firstResultNodeById.get(message.id);
      if (!first) recordFirstResultAndActivateSourcePositions(node);
      else if (rank <= sequence.rankOf(first)) firstResultNodeById.set(message.id, node);
    }
    sequence.insertAt(rank, node);
  }
  return sequence.toArray();
}

function sortFullyTimestampedMessages(messages: UIMessage[]) {
  const withCreated = messages.map((message, index) => ({ message, index, created: messageCreated(message) }));
  if (withCreated.some((item) => item.created === null)) return messages;

  return withCreated
    .sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || a.index - b.index)
    .map((item) => item.message);
}

function mergeMissingMessagesByChronology(messages: UIMessage[], missing: UIMessage[], sourceOrder: UIMessage[]) {
  if (missing.length > 0) {
    const byCreated = new Map<number, UIMessage>();
    for (const message of [...messages, ...missing]) {
      const created = messageCreated(message);
      if (created === null || !Number.isFinite(created) || byCreated.has(created)) break;
      byCreated.set(created, message);
    }
    if (byCreated.size === messages.length + missing.length) {
      return [...byCreated]
        .sort(([a], [b]) => a - b)
        .map(([, message]) => message);
    }
  }

  if (missing.length === 0) return sortFullyTimestampedMessages(messages);

  const missingIds = missing.length === 1 ? null : new Set(missing.map(({ id }) => id));
  const hasSourcePosition = sourceOrder.some(({ id }) => missingIds ? missingIds.has(id) : id === missing[0].id);
  if (missing.length === 1 && !hasSourcePosition) {
    const message = missing[0];
    const created = messageCreated(message);
    const index = created === null || Number.isNaN(created) ? -1 : messages.findIndex((existing) => {
      const existingCreated = messageCreated(existing);
      return existingCreated !== null && existingCreated > created;
    });
    messages.splice(index === -1 ? messages.length : index, 0, message);
    return sortFullyTimestampedMessages(messages);
  }

  return sortFullyTimestampedMessages(insertMissingMessages(messages, missing, hasSourcePosition ? sourceOrder : null));
}

export function upsertMessageByChronology(messages: UIMessage[], message: UIMessage) {
  const sourceIndex = messages.findIndex((existing) => existing.id === message.id);
  const result = messages.filter((existing) => existing.id !== message.id);
  if (sourceIndex === -1) return mergeMissingMessagesByChronology(result, [message], []);

  let insertionIndex = sourceIndex;
  const created = messageCreated(message);
  if (created !== null) {
    for (let index = 0; index < result.length; index += 1) {
      const existingCreated = messageCreated(result[index]);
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

export function mergeSnapshotAndLiveMessages(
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

export function mergeSnapshotIntoCachedMessages(snapshotMessages: UIMessage[], cachedMessages: UIMessage[]) {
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
