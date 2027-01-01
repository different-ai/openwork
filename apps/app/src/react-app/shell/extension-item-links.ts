import type { PageProps, WorkspaceItem } from "@openwork/ui/modules";
import { z } from "zod";
import { organizationModuleRoute } from "./workspace-routes";

const field = "openwork-item";
const organization = z.string().regex(/^org_[0-7][0-9a-hjkmnp-tv-z]{25}$/);
const id = z.uuidv4();
const reference = z.union([z.tuple([organization, id]), z.tuple([organization, id, id])]);

function key(owner: string, target: WorkspaceItem) {
  const parts = [owner, target.workspaceId];
  if (target.recordId !== undefined) parts.push(target.recordId);
  const parsed = reference.safeParse(parts);
  if (!parsed.success) throw new Error("Check the workspace and record before sharing.");
  return parsed.data.join("/");
}

function read(search: string) {
  const values = new URLSearchParams(search).getAll(field);
  if (!values.length) return null;
  const parsed = reference.safeParse(values.length === 1 && values[0].split("/"));
  return parsed.success ? parsed.data : false;
}

export function itemTarget(search: string, organizationId?: string): WorkspaceItem | null | false {
  const parts = read(search);
  if (!parts) return parts;
  const [owner, workspaceId, recordId] = parts;
  if (owner !== organizationId) return false;
  return { workspaceId, ...(recordId && { recordId }) };
}

function route(page: string, value: string) {
  return page + (page.includes("?") ? "&" : "?") + field + "=" + value;
}

export function itemVisit(location: { pathname: string; search?: string }) {
  const page = organizationModuleRoute(location) ?? location.pathname;
  if (page === location.pathname && !/^\/workspace\/[^/]+\/modules\//.test(page)) return page;
  const parts = read(location.search ?? "");
  return parts ? route(page, parts.join("/")) : page;
}

export function itemLinks(page: string, owner: string, target: WorkspaceItem | null, current: () => boolean,
  navigate: (path: string) => void, origin: () => Promise<string>): NonNullable<PageProps["items"]> {
  function check() {
    if (!current()) throw new Error("Open this extension again before using a link.");
  }
  return {
    target,
    open(next) {
      check();
      navigate(next ? route(page, key(owner, next)) : page);
    },
    async url(next) {
      check();
      const portable = page.replace(/^\/workspace\/[^/]+\/modules\//, "/session?openwork-module=");
      const address = new URL(portable, await origin());
      check();
      if (organizationModuleRoute(address) !== portable) throw new Error("Open an installed extension page first.");
      return route(address.href, key(owner, next));
    },
  };
}
