import { expect, test } from "bun:test";
import { recordView, viewControls } from "../src/react-app/shell/view-history";

const first = { key: "1", pathname: "/workspace/a/session/one" };
const second = { key: "2", pathname: "/workspace/b/session/two" };
const providers = { key: "3", pathname: "/workspace/b/settings/ai" };
const ollama = { key: "4", pathname: "/workspace/b/settings/ollama" };
const start = recordView({ visits: [], index: -1 }, first, "POP");
const chats = recordView(start, second, "PUSH");
const trail = recordView(recordView(chats, providers, "PUSH"), ollama, "PUSH");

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
