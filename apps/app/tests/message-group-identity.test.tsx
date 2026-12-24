/** @jsxImportSource react */
import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { ProgressiveMessageList } from "../src/components/chat/progressive-message-list";

const ownedDom = !GlobalRegistrator.isRegistered;
if (ownedDom) GlobalRegistrator.register();
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

test("older messages joining a reply keep it mounted, and a split reply gets its own identity", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (groups: string[][]) => act(async () => root.render(
    <ProgressiveMessageList groups={groups} getGroupKey={group => group[0]} getMessageIds={group => group}
      renderGroup={group => <video data-last={group.at(-1)} />} />,
  ));
  const reply = () => host.querySelector('[data-last="m9"]');
  await render([["m7", "m8", "m9"]]);
  const mounted = reply();
  await render([["m4", "m5", "m6", "m7", "m8", "m9"]]);
  expect(reply()).toBe(mounted);
  await render([["m1"], ["m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"]]);
  expect(reply()).toBe(mounted);
  await render([["m1"], ["m2", "m3"], ["m8", "m9"]]);
  expect(host.querySelectorAll("video")).toHaveLength(3);
  await act(async () => root.unmount());
  host.remove();
});
