import type { SessionLinkKind } from "@openwork/types/session-link";

import { t } from "../../../../i18n";
import { isSessionArchived, type SessionListItem } from "./utils";

export const SESSION_TREE_MAX_INDENT = 6;

export type SessionTreeGuide = { ancestorLinesContinue: readonly boolean[]; lastSibling: boolean; childrenFollow: boolean };

export type SessionTreeChild = {
  session: SessionListItem;
  kind: SessionLinkKind;
  depth: number;
  indent: number;
  guide: SessionTreeGuide;
};

export type SessionTreeRow = Omit<SessionTreeChild, "session">;

export type SessionTreeParent = { sessionId: string; kind: SessionLinkKind };

export type SessionTree = {
  nestedIds: ReadonlySet<string>;
  descendantsOf: (sessionId: string) => readonly SessionTreeChild[];
  parentOf: (sessionId: string) => SessionTreeParent | undefined;
  depthOf: (sessionId: string) => number;
};

const NO_CHILDREN: readonly SessionTreeChild[] = [];

export const EMPTY_SESSION_TREE: SessionTree = {
  nestedIds: new Set(),
  descendantsOf: () => NO_CHILDREN,
  parentOf: () => undefined,
  depthOf: () => 0,
};

const createdAt = (session: SessionListItem) => {
  const value = session.time?.created;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

export function sessionTreeGuides(indents: readonly number[]): SessionTreeGuide[] {
  return indents.map((indent, index) => {
    const continues = (level: number) => {
      for (let next = index + 1; next < indents.length; next += 1) {
        const other = indents[next] ?? 0;
        if (other < level) return false;
        if (other === level) return true;
      }
      return false;
    };
    return {
      ancestorLinesContinue: Array.from({ length: Math.max(0, indent - 1) }, (_, level) => continues(level + 1)),
      lastSibling: !continues(indent),
      childrenFollow: (indents[index + 1] ?? 0) > indent,
    };
  });
}

export function buildSessionTree(
  sessions: readonly SessionListItem[],
  options: { standaloneIds?: ReadonlySet<string> } = {},
): SessionTree {
  const listed = new Map<string, SessionListItem>();
  for (const session of sessions) {
    if (session.parentID?.trim() || isSessionArchived(session)) continue;
    if (!listed.has(session.id)) listed.set(session.id, session);
  }

  const parents = new Map<string, SessionTreeParent>();
  for (const session of listed.values()) {
    const link = session.openworkSessionLink;
    if (!link || link.parentID === session.id || options.standaloneIds?.has(session.id)) continue;
    if (listed.has(link.parentID)) parents.set(session.id, { sessionId: link.parentID, kind: link.kind });
  }

  for (const start of [...parents.keys()]) {
    const seen = new Set([start]);
    let cursor = parents.get(start)?.sessionId;
    while (cursor !== undefined && parents.has(cursor)) {
      if (seen.has(cursor)) {
        for (const id of seen) parents.delete(id);
        break;
      }
      seen.add(cursor);
      cursor = parents.get(cursor)?.sessionId;
    }
  }
  if (parents.size === 0) return EMPTY_SESSION_TREE;

  const childrenByParent = new Map<string, SessionListItem[]>();
  for (const [id, parent] of parents) {
    const session = listed.get(id);
    if (!session) continue;
    const siblings = childrenByParent.get(parent.sessionId) ?? [];
    siblings.push(session);
    childrenByParent.set(parent.sessionId, siblings);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((left, right) => createdAt(left) - createdAt(right) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  }

  const depthOf = (sessionId: string) => {
    let depth = 0;
    for (let cursor = parents.get(sessionId)?.sessionId; cursor !== undefined; cursor = parents.get(cursor)?.sessionId) depth += 1;
    return depth;
  };

  const descendants = new Map<string, readonly SessionTreeChild[]>();
  const collect = (parentId: string, depth: number, into: Omit<SessionTreeChild, "guide">[]) => {
    for (const session of childrenByParent.get(parentId) ?? []) {
      const kind = parents.get(session.id)?.kind;
      if (!kind) continue;
      into.push({ session, kind, depth, indent: Math.min(depth, SESSION_TREE_MAX_INDENT) });
      collect(session.id, depth + 1, into);
    }
  };

  return {
    nestedIds: new Set(parents.keys()),
    descendantsOf: (sessionId) => {
      if (!childrenByParent.has(sessionId)) return NO_CHILDREN;
      const known = descendants.get(sessionId);
      if (known) return known;
      const rows: Omit<SessionTreeChild, "guide">[] = [];
      collect(sessionId, depthOf(sessionId) + 1, rows);
      const guides = sessionTreeGuides(rows.map((row) => row.indent));
      const withGuides = rows.map((row, index) => ({ ...row, guide: guides[index] ?? { ancestorLinesContinue: [], lastSibling: true, childrenFollow: false } }));
      descendants.set(sessionId, withGuides);
      return withGuides;
    },
    parentOf: (sessionId) => parents.get(sessionId),
    depthOf,
  };
}

export function canLinkSessionTo(sessions: readonly SessionListItem[], parentId: string): boolean {
  const parent = sessions.find((session) => session.id === parentId);
  return Boolean(parent && !parent.parentID?.trim() && !isSessionArchived(parent));
}

export function sessionTreeKindLabel(kind: SessionLinkKind): string {
  return kind === "side" ? t("session_tree.side_chat") : t("session_tree.started_by_agent");
}
