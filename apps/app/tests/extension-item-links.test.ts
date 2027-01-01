import { expect, test } from "bun:test";
import { itemLinks, itemTarget, itemVisit } from "../src/react-app/shell/extension-item-links";
import { organizationModuleRoute } from "../src/react-app/shell/workspace-routes";

const organizationId = "org_01j00000000000000000000000";
const page = "organization/1.0.0/approvals/main/requests";
const local = "/workspace/other-computer/modules/" + page;
const member = "/session?openwork-module=" + page;
const id = crypto.randomUUID();
const record = crypto.randomUUID();
const target = { workspaceId: id, recordId: record };
const key = organizationId + "/" + id + "/" + record;

test("a member link opens the installed page on a different computer without copying local state", async () => {
  let active = true;
  const destinations: string[] = [];
  const links = itemLinks(local, organizationId, null, () => active, path => destinations.push(path), async () => "https://web.example.test");
  const url = new URL(await links.url({ ...target, ...{ data: "private", token: "omit" } }));
  expect(url.href).toBe("https://web.example.test" + member + "&openwork-item=" + key);
  expect(organizationModuleRoute(url)).toBe(member);
  expect(organizationModuleRoute(url, "receiver")).toBe("/workspace/receiver/modules/" + page);
  expect(itemTarget(url.search, organizationId)).toEqual(target);
  expect(itemTarget(url.search, "org_01j00000000000000000000001")).toBe(false);
  links.open({ workspaceId: id });
  links.open(target);
  links.open(null);
  expect(destinations).toEqual([local + "?openwork-item=" + organizationId + "/" + id, local + "?openwork-item=" + key, local]);
  active = false;
  await expect(links.url(target)).rejects.toThrow();
  expect(() => links.open(target)).toThrow();
  expect(destinations).toHaveLength(3);
});

test("malformed and repeated references fail closed and history keeps only a validated key", async () => {
  const url = new URL(member + "&openwork-item=" + key + "&token=omit", "https://web.example.test");
  expect(itemVisit(url)).toBe(member + "&openwork-item=" + key);
  expect(itemVisit({ pathname: local, search: url.search })).toBe(local + "?openwork-item=" + key);
  expect(itemTarget("", organizationId)).toBeNull();
  for (const value of ["", "wrong", key + "/extra", key + "&openwork-item=" + key, organizationId + "/" + id + "/bad", key + "%00"]) {
    expect(itemTarget("?openwork-item=" + value, organizationId)).toBe(false);
  }
  const links = itemLinks(member, organizationId, target, () => true, () => {}, async () => "https://web.example.test");
  expect(links.target).toEqual(target);
  await expect(links.url({ workspaceId: "invalid" })).rejects.toThrow();
  await expect(links.url({ workspaceId: id, recordId: record + "/extra" })).rejects.toThrow();
  expect(await links.url({ workspaceId: id })).toBe("https://web.example.test" + member + "&openwork-item=" + organizationId + "/" + id);
});
