import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";

GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
after(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  GlobalRegistrator.unregister();
});

test("sign-up password rules and feedback describe the field without changing its label", async () => {
  const [{ createRoot }, { SignupPasswordField }] = await Promise.all([import("react-dom/client"), import("./auth-panel")]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Field({ feedback }: { feedback: string[] }) {
    const [password, setPassword] = useState("");
    return <SignupPasswordField password={password} onChange={setPassword} feedback={feedback} />;
  }
  function expectLabelAndDescriptions(input: HTMLInputElement, count: number) {
    assert.equal(input.getAttribute("aria-label"), null);
    assert.equal(input.getAttribute("aria-labelledby"), null);
    const labels = [...(input.labels ?? [])];
    assert.deepEqual(labels.map((label) => label.textContent?.trim()), ["Password"]);
    assert.equal(labels[0]?.htmlFor, input.id);
    const ids = input.getAttribute("aria-describedby")?.split(/\s+/) ?? [];
    assert.equal(ids.length, count);
    assert.equal(new Set(ids).size, count);
    return ids.map((id) => {
      const matches = [...container.querySelectorAll("[id]")].filter((node) => node.id === id);
      assert.equal(matches.length, 1);
      const [list] = matches;
      assert.equal(list.tagName, "UL");
      assert.equal(list.closest("label"), null);
      assert.equal(list.parentElement, input.parentElement);
      return list;
    });
  }

  try {
    await act(async () => root.render(<><Field feedback={[]} /><Field feedback={["Choose a different password."]} /></>));
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="password"]');
    assert.equal(inputs.length, 2);
    const [first, second] = inputs;
    const [rules] = expectLabelAndDescriptions(first, 1);
    const [, feedback] = expectLabelAndDescriptions(second, 2);
    assert.equal(feedback.textContent, "Choose a different password.");
    const ids = [...container.querySelectorAll("[id]")].map((node) => node.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(rules.querySelectorAll('[data-met="true"]').length, 0);

    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    assert.ok(setValue);
    await act(async () => {
      setValue.call(first, "Sample");
      first.dispatchEvent(new Event("input", { bubbles: true }));
    });
    assert.equal(rules.querySelectorAll('[data-met="true"]').length, 2);
    expectLabelAndDescriptions(first, 1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
