import assert from "node:assert/strict";
import test from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";

test("the Workbot scope picker and workspace exits protect the same unsaved team name", async () => {
  GlobalRegistrator.register();
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const { createRoot } = await import("react-dom/client");
  const { WorkbotDraftGuard, useWorkbotDraft } = await import("./workbot-draft-guard");
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const actions: string[] = [];
  function Editor() {
    const [name, setName] = useState("");
    useWorkbotDraft(Boolean(name), async () => {
      actions.push("save " + name);
      setName("");
      return true;
    }, () => {
      actions.push("discard");
      setName("");
    });
    return <input value={name} onInput={event => setName(event.currentTarget.value)} />;
  }
  async function edit(name: string) {
    const field = document.querySelector("input");
    assert.ok(field);
    await act(async () => {
      field.value = name;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function click(label: string) {
    const button = Array.from(document.querySelectorAll("button")).find(node => node.textContent === label);
    assert.ok(button, label);
    await act(async () => button.click());
  }
  try {
    await act(async () => root.render(
      <WorkbotDraftGuard>{leave => <>
        <button onClick={() => leave(() => actions.push("close"))}>Close</button>
        <button onClick={() => leave(() => actions.push("members"))}>Members</button>
        <WorkbotDraftGuard>{switchTeam => <>
          <button onClick={() => switchTeam(() => actions.push("team"))}>Team</button>
          <Editor />
        </>}</WorkbotDraftGuard>
      </>}</WorkbotDraftGuard>,
    ));
    await edit("First");
    await click("Team");
    await click("Stay");
    assert.equal(document.querySelector("input")?.value, "First");
    await click("Members");
    assert.deepEqual(actions, []);
    await click("Discard");
    assert.deepEqual(actions, ["discard", "members"]);
    await edit("Second");
    await click("Close");
    await click("Save");
    assert.deepEqual(actions, ["discard", "members", "save Second", "close"]);
    await click("Team");
    assert.deepEqual(actions, ["discard", "members", "save Second", "close", "team"]);
  } finally {
    await act(async () => root.unmount());
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    await GlobalRegistrator.unregister();
  }
});
