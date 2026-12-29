import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useEffect } from "react";

import type { AutomationRunStackProps } from "../src/react-app/design-system/automation-run-stack";

async function withStack(
  check: (view: {
    container: HTMLDivElement;
    render: (props: AutomationRunStackProps) => Promise<void>;
  }) => Promise<void>,
) {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  const { AutomationRunStack } = await import("../src/react-app/design-system/automation-run-stack");
  const previousActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = (await import("react-dom/client")).createRoot(container);

  try {
    await check({
      container,
      render: async (props) => {
        await act(async () => root.render(<AutomationRunStack {...props} />));
      },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
    if (ownsDom) await GlobalRegistrator.unregister();
  }
}

const first = { key: "morning", node: <div>Morning run</div> };
const second = { key: "midday", node: <div>Midday run</div> };
const latest = <div>Afternoon run</div>;

function disclosure(container: HTMLElement) {
  const button = container.querySelector("button");
  if (!button) throw new Error("Expected an earlier-runs button");
  return button;
}

async function pressActivationKey(button: HTMLButtonElement, key: "Enter" | " ") {
  await act(async () => {
    const options = { key, bubbles: true, cancelable: true };
    const keyDown = button.dispatchEvent(new KeyboardEvent("keydown", options));
    // Happy DOM does not synthesize the native button activation click.
    if (key === "Enter" && keyDown) button.click();
    const keyUp = button.dispatchEvent(new KeyboardEvent("keyup", options));
    if (key === " " && keyDown && keyUp) button.click();
  });
}

test("a single run has no disclosure or extra copy", async () => {
  await withStack(async ({ container, render }) => {
    await render({ latest, earlier: [] });
    expect(container.querySelector("[data-automation-run-stack]")?.textContent).toBe("Afternoon run");
    expect(container.querySelector("button")).toBeNull();
  });
});

test("the disclosure labels one earlier run", async () => {
  await withStack(async ({ container, render }) => {
    await render({ latest, earlier: [first] });
    expect(disclosure(container).textContent).toBe("1 earlier run that day");
    expect(disclosure(container).getAttribute("aria-expanded")).toBe("false");
  });
});

test("the plural disclosure lazily mounts earlier runs in the supplied order", async () => {
  await withStack(async ({ container, render }) => {
    const mounts: string[] = [];
    function EarlierRun({ label }: { label: string }) {
      useEffect(() => { mounts.push(label); }, [label]);
      return <article>{label}</article>;
    }
    await render({
      latest,
      earlier: [
        { key: second.key, node: <EarlierRun label="Midday run" /> },
        { key: first.key, node: <EarlierRun label="Morning run" /> },
      ],
    });
    const button = disclosure(container);
    expect(button.textContent).toBe("2 earlier runs that day");
    expect(mounts).toEqual([]);
    expect(container.querySelector("article")).toBeNull();

    await act(async () => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(mounts).toEqual(["Midday run", "Morning run"]);
    expect([...container.querySelectorAll("article")].map((node) => node.textContent)).toEqual([
      "Midday run", "Morning run",
    ]);
  });
});

test("a focused disclosure opens with Enter and closes with Space", async () => {
  await withStack(async ({ container, render }) => {
    await render({ latest, earlier: [first] });
    const button = disclosure(container);
    expect(button.tabIndex).toBe(0);
    button.focus();
    expect(document.activeElement).toBe(button);

    await pressActivationKey(button, "Enter");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Morning run");
    expect(document.activeElement).toBe(button);

    await pressActivationKey(button, " ");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});

test("the disclosure stays open when a newer run becomes latest", async () => {
  await withStack(async ({ container, render }) => {
    await render({ latest: second.node, earlier: [first] });
    await act(async () => disclosure(container).click());

    await render({ latest, earlier: [second, first] });
    const button = disclosure(container);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.textContent).toBe("2 earlier runs that day");
    expect(container.textContent).toBe("Afternoon run2 earlier runs that dayMidday runMorning run");
  });
});
