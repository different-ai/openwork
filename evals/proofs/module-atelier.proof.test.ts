import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { moduleAtelier, type InspectedNode } from "../worlds/module-source.ts";

const test = spec.world(moduleAtelier, { timeout: 240_000, resources: { surfaces: ["appWeb"], services: ["mock"] } });

function part(root: InspectedNode, id: string) {
  const nodes = [root];
  for (const node of nodes) {
    if (node.id === id) return node;
    nodes.push(...node.children);
  }
  throw new Error("Missing public UI node " + id);
}

test("Atelier can change a child or the workspace, then recover a draft from a blank layout", async ({ world, user, agent, probe, step }) => {
  const button = (label: string) => ({ role: "button" as const, label });
  const inspect = world.inspectUI;
  const draft = "Keep this private draft through every change";
  const layout = "app.layout";
  const navigation = layout + ".navigation";
  const library = "sidebar.navigation.library";
  const review = button("Review brief");
  const apply = button("Apply changes");
  const chat = () => user.see("composer", { editable: true, timeoutMs: 45_000 });
  const checkDraft = async () => {
    await chat();
    await probe.eventually(() => probe.composer(), {
      label: "the original unsent text survives the layout change", within: 10_000,
      until: state => state.draftText === draft && state.userMessageCount === 0,
    });
    expect(JSON.stringify(await inspect())).not.toContain(draft);
  };
  const edit = async (feature: string, enabled: boolean) => {
    const { revision } = await inspect();
    await agent.run("modules.ui.preview", { revision, edit: { feature, enabled } });
    await user.see(apply);
    const pending = await inspect();
    expect(pending.preview?.length).toBeGreaterThan(0);
    await user.click(apply);
    await user.notSee(apply);
    await checkDraft();
    return inspect();
  };

  await user.resizeViewport({ width: 1440, height: 960, deviceScaleFactor: 1 });
  await step("the reviewed root places the native sidebar and editor alongside a brief", async () => {
    await chat();
    await user.see(review);
    await user.see(button("References"));
    await user.type("composer", draft);
    await user.click(review);
    await user.see({ role: "heading", label: "Creative brief" });
    await checkDraft();
    const current = await inspect();
    expect(current.state.app.id).toBe("studio");
    expect(part(current.tree, layout)).toMatchObject({ owner: "atelier/desk", mounted: true, visibility: "visible", displaced: { render: "native" } });
    expect(part(current.tree, navigation)).toMatchObject({ owner: "atelier/divider", mounted: true });
    expect(part(current.tree, library).owners.label).toBe("atelier/collection");
    expect((await probe.dom("[data-atelier-divider]")).elements).toHaveLength(1);
    await world.archive("atelier-initial", current);
    await user.screenshot();
  });

  await step("restore only the navigation renderer and keep the open brief and reference label", async () => {
    const current = await edit("atelier/divider", false);
    expect(part(current.tree, navigation).owner).toBe("openwork");
    expect(part(current.tree, layout).owner).toBe("atelier/desk");
    expect((await probe.dom("[data-atelier-divider]")).elements).toHaveLength(0);
    await user.see({ role: "heading", label: "Creative brief" });
    await user.see(button("References"));
    await user.screenshot();
  });

  await step("restore the complete frame with the independent label still applied", async () => {
    const current = await edit("atelier/desk", false);
    await user.notSee(review);
    await user.see(button("References"));
    expect(part(current.tree, layout).owner).toBe("openwork");
    expect((await probe.dom("[data-atelier]")).elements).toHaveLength(0);
    await user.screenshot();
  });

  await step("a deliberately empty root falls back automatically and can be disabled", async () => {
    await edit("fault/blank", true);
    const current = await probe.eventually(inspect, {
      label: "the inspector attributes the failed layout to its owner", within: 10_000,
      until: state => part(state.tree, layout).effective === "fallback",
    });
    expect(part(current.tree, layout)).toMatchObject({ owner: "fault/blank", failures: 1, mounted: true });
    await user.see(button("References"));
    await checkDraft();
    await world.archive("atelier-fallback", current);
    await user.screenshot();
    const restored = await edit("fault/blank", false);
    expect(part(restored.tree, layout).failures).toBeUndefined();
    expect(part(restored.tree, layout).owner).toBe("openwork");
    await edit("atelier/desk", true);
    await user.see(review);
  });

  await step("the recovered workspace adapts to a phone without duplicating or submitting the draft", async () => {
    await user.resizeViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await user.click(review);
    await user.see({ role: "heading", label: "Creative brief" });
    await checkDraft();
    expect((await probe.dom("[data-atelier]")).elements).toHaveLength(1);
    await user.see({ text: "Is there a clear owner for the next step?" });
    await user.screenshot();
    await user.click(button("Close brief"));
    await checkDraft();
  });
});
