import { connect, debuggerUrlFor, targetById, type Surface } from "@openwork/cdp";
import { z } from "zod";

// The new target shares the signed-in profile. No copied credentials or new
// account. Use the Chromium lifecycle to suspend just the page under test.
export async function workspaceWindow(original: Surface) {
  const { cdpUrl } = original.handle;
  const { targetId } = z.object({ targetId: z.string() }).parse(
    await original.client.send("Target.createTarget", { url: "about:blank" }));
  if (targetId === original.client.targetId) throw new Error("Expected a second page.");
  const close = () => original.client.send("Target.closeTarget", { targetId }).catch(() => undefined);
  try {
    const target = await targetById(cdpUrl, targetId);
    const client = await connect(debuggerUrlFor(cdpUrl, target));
    const surface: Surface = { handle: { ...original.handle, name: "meeting-tab" }, client };
    await client.send("Page.enable");
    await client.send("Page.bringToFront");
    return {
      surface,
      async freezeOriginal() {
        await original.client.send("Page.setWebLifecycleState", { state: "frozen" });
      },
      async resumeOriginal() {
        await original.client.send("Page.setWebLifecycleState", { state: "active" });
        await original.client.send("Page.bringToFront");
      },
      async [Symbol.asyncDispose]() {
        client.close();
        await close();
        await original.client.send("Page.setWebLifecycleState", { state: "active" }).catch(() => undefined);
        await original.client.send("Page.bringToFront").catch(() => undefined);
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
