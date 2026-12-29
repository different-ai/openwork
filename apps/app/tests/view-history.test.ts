import { expect, test } from "bun:test";
import { recordView, viewControls } from "../src/react-app/shell/view-history";
import { remoteSessionRouteId } from "../src/lib/remote-session-route";

const first = { key: "1", pathname: "/workspace/a/session/one" };
const second = { key: "2", pathname: "/workspace/b/session/two" };
const providers = { key: "3", pathname: "/workspace/b/settings/ai" };
const ollama = { key: "4", pathname: "/workspace/b/settings/ollama" };
const start = recordView({ visits: [], index: -1 }, first, "POP");
const chats = recordView(start, second, "PUSH");
const trail = recordView(recordView(chats, providers, "PUSH"), ollama, "PUSH");

test("remote tasks are destinations between local chats and organization settings", () => {
  const remote = { key: "remote", pathname: `/workspace/a/session/${remoteSessionRouteId("command:rsc_1")}` };
  const org = { key: "org", pathname: "/settings/organization/members" };
  const visited = recordView(recordView(start, remote, "PUSH"), org, "PUSH");
  const returned = recordView(visited, remote, "POP");
  const destinations: string[] = [];
  const arrows = viewControls(returned, delta => destinations.push(returned.visits[returned.index + delta].pathname));
  arrows.onNavigate("back");
  arrows.onNavigate("forward");
  expect(destinations).toEqual([first.pathname, org.pathname]);
});

test("web chat and task parameters identify separate views without storing other parameters", () => {
  const cloud = { key: "cloud", pathname: "/cloud-chats", search: "?chat=one&unrelated=omit" };
  const task = { ...cloud, key: "task", search: "?task=two" };
  const org = { key: "general", pathname: "/settings/organization/org-settings" };
  const history = recordView(recordView(recordView(start, cloud, "POP"), task, "PUSH"), org, "PUSH");
  const back = recordView(history, task, "POP");
  const moves: number[] = [];
  const controls = viewControls(back, delta => moves.push(delta));
  controls.onNavigate("back");
  controls.onNavigate("forward");
  expect(moves).toEqual([-1, 1]);
  expect(JSON.stringify(history)).not.toContain("omit");
});

test("chats, workspaces and settings share one reversible trail", () => {
  const moves: number[] = [];
  const go = (delta: number) => moves.push(delta);
  const returned = recordView(trail, second, "POP");
  const controls = viewControls(returned, go);
  controls.onNavigate("back");
  controls.onNavigate("forward");
  expect(moves).toEqual([-1, 1]);
  expect(returned.visits).toEqual([first, second, providers, ollama]);
  const fork = recordView(returned, { key: "5", pathname: "/activity" }, "PUSH");
  expect(viewControls(fork, go).canGoForward).toBe(false);
  expect(fork.visits.map(v => v.pathname)).toEqual([first.pathname, second.pathname, "/activity"]);
});

test("a replace keeps Forward and duplicate views take one click to leave", () => {
  const replaced = recordView(recordView(trail, providers, "POP"), { ...second, key: "5" }, "REPLACE");
  const moves: number[] = [];
  const controls = viewControls(replaced, delta => moves.push(delta));
  controls.onNavigate("back");
  controls.onNavigate("forward");
  expect(moves).toEqual([-2, 1]);
});

test("sign-in and unknown browser history cannot lead back into an earlier account", () => {
  const signedOut = recordView(trail, { key: "auth", pathname: "/signin" }, "PUSH");
  expect(recordView(signedOut, first, "PUSH").visits).toEqual([first]);
  const unknown = recordView(trail, { ...second, key: "external" }, "POP");
  expect(unknown.visits).toHaveLength(1);
});

test("an address edited in place settles on the new page instead of updating forever", () => {
  const first = recordView({ visits: [], index: -1 }, { key: "default", pathname: "/session/a" }, "POP");
  const second = recordView(first, { key: "default", pathname: "/session/b" }, "POP");
  expect(second.visits).toEqual([{ key: "default", pathname: "/session/b" }]);
  expect(recordView(second, { key: "default", pathname: "/session/b" }, "POP")).toBe(second);
});

test("organization app pages keep a Back destination and discard unrelated query values", () => {
  const chat = { key: "start", pathname: "/session" };
  const page = { key: "app", pathname: "/session", search: "?openwork-module=organization/1.0.0/demo/main/home&token=omit" };
  const visits = recordView(recordView(start, chat, "POP"), page, "PUSH");
  const changes: number[] = [];
  viewControls(visits, delta => changes.push(delta)).onNavigate("back");
  expect(changes).toEqual([-1]);
  expect(JSON.stringify(visits)).not.toContain("omit");
  expect(viewControls(recordView(visits, chat, "POP"), () => {}).canGoForward).toBe(true);
});
