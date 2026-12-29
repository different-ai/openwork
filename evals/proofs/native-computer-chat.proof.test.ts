import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { laptop, nativeComputerChat } from "../worlds/native-computer-chat.ts";

const test = spec.world(nativeComputerChat, {
  timeout: 600_000,
  needs: { placement: "local", platform: "darwin" },
  resources: { surfaces: ["desktop"], services: ["den", "mock"],
    nativeReason: "A signed-in Electron runner must send the existing chat's shell action to a separately registered native CLI." },
});

test("a laptop owner runs a native build check on another computer from an existing chat", async ({ world, user, probe, step, evidence }) => {
  const person = user.on(world.app), screen = probe.on(world.app);
  const picker = { testId: "composer-computer-picker" };
  const options = '[data-testid="composer-computer-option"]';
  const visible = async (selector: string) => (await screen.dom(selector)).elements.filter(row => row.rect.width && row.rect.height);
  const waitForOption = (id: string) => probe.eventually(async () => (await visible(`${options}[data-computer-id="${id}"]`)).length === 1,
    { within: 20_000, label: `the picker offers ${id}` });
  const openPicker = async () => {
    await probe.eventually(async () => {
      if ((await visible("[data-composer-computer-menu]")).length) return true;
      await person.click(picker);
      return false;
    }, { within: 10_000, intervalMs: 800, label: "the computer menu stays open" });
  };
  const choose = async (id: string) => {
    await waitForOption(id);
    const [row] = await visible(`${options}[data-computer-id="${id}"]`);
    const nth = (await visible(options)).findIndex(entry => row && entry.rect.top === row.rect.top && entry.rect.left === row.rect.left);
    expect(nth).toBeGreaterThanOrEqual(0);
    await person.click({ testId: "composer-computer-option", nth });
    if (id.startsWith("native:")) {
      await person.see({ role: "button", label: "Use native shell" });
      await person.click({ role: "button", label: "Use native shell" });
    }
    await probe.eventually(async () => (await visible(`[data-testid="${picker.testId}"][data-computer-selected="${id}"]`)).length === 1,
      { within: 20_000, label: "the same chat shows the selected computer" });
  };
  const send = async (prompt: string, command: string) => {
    await world.script(prompt, command);
    await person.type("composer", prompt);
    await person.click("Run task");
  };
  const settle = (command: string) => probe.eventually(() => world.result(command), {
    within: 45_000, label: "the original conversation receives its shell result",
  });
  let host: ReturnType<typeof world.share>;
  let target = "";
  await step("the existing chat starts without access to the build computer", async () => {
    await person.resizeViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    await person.click({ testId: `sidebar-session-${world.sessionId}` });
    await person.see("composer");
    await person.see({ ...picker, role: "button", label: /Where this chat runs: Travel MacBook/ });
    if (await screen.has("Keep it off")) await person.click({ role: "button", label: "Keep it off" });
    await openPicker();
    await waitForOption("this-computer");
    const rows = await visible(`${options}[data-computer-id^="native:"]`);
    evidence.recordAssertionEvidence("Native access is off", `${rows.length} native targets before the host grants access.`, rows.length === 0);
    expect(rows).toHaveLength(0);
    await person.screenshot();
    await person.press("Escape");
  });
  await step("the owner grants only Travel MacBook access on the build computer", async () => {
    host = world.share();
    await probe.eventually(() => host.match(/\[y\/N\]/i), { within: 15_000, label: "the host asks for consent" });
    host.type("y\r");
    await probe.eventually(() => host.match(/Also allow chats on .*native shell commands here\?.*\[y\/N\]/i), {
      within: 15_000, label: "host requests separate consent for chat commands",
    });
    const named = host.includes(laptop) && !world.shared(host);
    host.type("y\r");
    await probe.eventually(() => world.shared(host), { within: 15_000, label: "the host starts sharing with the named laptop" });
    const id = host.match(/^Computer ID: ([a-z0-9_-]+)$/mi);
    target = `native:${id}`;
    await openPicker();
    await waitForOption(`native:${id}`);
    const rows = await visible(`${options}[data-computer-id="native:${id}"]`);
    evidence.recordAssertionEvidence("The owner chose a specific source on the host", `Named laptop before consent: ${named}; matching native choices: ${rows.length}.`, named && rows.length === 1);
    expect(named && rows.length === 1).toBe(true);
    await person.screenshot();
    await choose(target);
  });
  const command = "uname -s && cat build.txt | tee receipt.txt";
  await step("the laptop asks for this command even though local shells are already allowed", async () => {
    await send("Check the build on the selected computer and save its receipt.", command);
    await person.see("Allow once", { timeoutMs: 45_000 });
    const card = (await visible("[data-permission-approval]")).map(item => item.text).join(" ");
    const files = await world.files();
    const ok = card.includes("Build box") && card.includes("Native shell") && card.includes(command) && files.every(file => file === null);
    evidence.recordAssertionEvidence("No early write on either machine", `Approval names the computer, native access and exact pipeline: ${ok}. Receipts: ${files.filter(Boolean).length}.`, ok);
    expect(ok).toBe(true);
    await person.screenshot();
  });
  await step("the approved command returns macOS and writes the build computer's own receipt", async () => {
    await person.click("Allow once");
    const call = await settle(command);
    const [there, here] = await world.files();
    const ok = call?.status === "completed" && !!call.output?.includes("Darwin") && call.output.includes(world.nonce) && there === world.nonce && here === null;
    evidence.recordAssertionEvidence("The host read its own build file", `Darwin returned: ${call?.output?.includes("Darwin")}; host receipt matches: ${there === world.nonce}; laptop receipt absent: ${here === null}.`, ok);
    expect(ok).toBe(true);
    await probe.eventually(async () => (await visible("body")).some(row => row.text.includes("Darwin")),
      { within: 20_000, label: "the conversation displays the host OS" });
    await person.screenshot();
  });
  await step("the owner switches the same conversation back to the laptop", async () => {
    await person.see("Run task", { timeoutMs: 30_000 });
    await openPicker();
    await choose("this-computer");
    const local = "printf 'laptop-only' > receipt.txt";
    await send("Save a local receipt on this laptop.", local);
    const call = await settle(local);
    const [there, here] = await world.files();
    const ok = call?.status === "completed" && there === world.nonce && here === "laptop-only";
    evidence.recordAssertionEvidence("One thread, two different files", `Local receipt: ${here}; original host receipt intact: ${there === world.nonce}.`, ok);
    expect(ok).toBe(true);
    await person.screenshot();
  });
  await step("the owner allows basic checks on the build computer while keeping the laptop selected", async () => {
    await person.see("Run task", { timeoutMs: 30_000 });
    await openPicker();
    await person.click({ testId: "native-command-approvals" });
    await person.click({ role: "radio", label: /^Allow basic checks/ });
    await person.see({ role: "radio", label: "15 minutes" });
    await person.screenshot();
    await person.click("Save approvals");
    await person.see({ text: "Custom approvals" });
    const prompt = "Check the working directory on the build computer just this once.";
    await world.script(prompt, "pwd", target);
    await person.type("composer", prompt);
    await person.click("Run task");
    const result = await probe.eventually(() => world.result("pwd", target), {
      within: 45_000, label: "the approved check finishes on the build computer without another prompt",
    });
    const local = (await visible('[data-testid="composer-computer-picker"][data-computer-selected="this-computer"]')).length;
    const ok = result?.status === "completed" && !!result.output?.includes("Build box") && result.output.includes(target)
      && result.output.includes(world.hostDirectory) && local === 1;
    expect(ok).toBe(true);
    evidence.recordAssertionEvidence("One-off command", `Build box returned its own directory (${world.hostDirectory}). Selected computer: ${laptop} → ${laptop}.`, ok);
    await person.see("Run task", { timeoutMs: 30_000 });
    await person.screenshot();
  });
  await step("revoking the exception restores approval on the build computer", async () => {
    await openPicker();
    await person.click({ testId: "native-command-approvals" });
    await person.click("Revoke access");
    await probe.eventually(async () => !(await visible('[data-testid="composer-computer-picker"]')).some(row => row.text.includes("Custom approvals")),
      { within: 10_000, label: "the approval exception ends" });
    const prompt = "Check the build computer's directory again after revocation.";
    await world.script(prompt, "pwd -P", target, "/bin/pwd");
    await person.type("composer", prompt);
    await person.click("Run task");
    await person.see("Allow once", { timeoutMs: 45_000 });
    const promptText = (await visible("[data-permission-approval]")).map(item => item.text).join(" ");
    const restored = promptText.includes("Build box") && promptText.includes("pwd -P")
      && promptText.includes("This chat stays on its current computer.");
    expect(restored).toBe(true);
    evidence.recordAssertionEvidence("Approval restored", "Before revocation: pwd completed on Build box. After: pwd -P paused on Build box with Allow once and the chat stays on its current computer.", restored);
    await person.screenshot();
  });
  await step("the owner chooses Auto for this task directly on the command", async () => {
    await person.click({ role: "combobox", label: "Command approvals in this chat" });
    await person.click({ role: "option", label: "Auto" });
    const card = (await visible("[data-permission-approval]")).map(item => item.text).join(" ");
    const ready = card.includes("This task") && card.includes("Build box") && card.includes("pwd -P") && !await world.result("pwd -P", target);
    expect(ready).toBe(true);
    evidence.recordAssertionEvidence("No early run", "Build box: pwd -P is still waiting with Auto and This task selected.", ready);
    await person.screenshot();
  });
  await step("one approval runs both checks and leaves Travel MacBook selected", async () => {
    await person.click({ role: "button", label: "Allow and continue" });
    const second = await probe.eventually(() => world.result("/bin/pwd", target), {
      within: 45_000, label: "the next check on the same computer completes without another click",
    });
    const first = await world.result("pwd -P", target);
    const receipts = [first, second].filter(item => item?.status === "completed" && item.output?.includes(world.hostDirectory));
    const local = await visible('[data-testid="composer-computer-picker"][data-computer-selected="this-computer"]');
    const ok = receipts.length === 2 && local.length === 1;
    evidence.recordAssertionEvidence("Two host results, one decision", `${receipts.length} checks returned ${world.hostDirectory}. Laptop selected: ${local.length === 1}.`, ok);
    expect(ok).toBe(true);
    await person.see("Run task", { timeoutMs: 30_000 });
    await person.screenshot();
  });
  await step("the next task asks again for the same computer", async () => {
    const prompt = "Check the logical directory on the build computer in a new task.";
    await world.script(prompt, "pwd -L", target);
    await person.type("composer", prompt);
    await person.click("Run task");
    await person.see("Allow once", { timeoutMs: 45_000 });
    const card = (await visible("[data-permission-approval]")).map(item => item.text).join(" ");
    const header = (await visible('[data-testid="composer-computer-picker"]')).map(row => row.text).join(" ");
    const paused = card.includes("Build box") && card.includes("pwd -L") && !header.includes("Custom approvals")
      && !await world.result("pwd -L", target);
    evidence.recordAssertionEvidence("The task grant ended", `pwd -L paused before execution on Build box: ${paused}.`, paused);
    expect(paused).toBe(true);
    await person.screenshot();
    await person.click("Allow once");
    await person.see("Run task", { timeoutMs: 30_000 });
  });
  await step("denying Full access leaves both receipts intact and no lasting grant", async () => {
    const prompt = "Replace the build computer's receipt with a test value.";
    const command = "printf 'replacement' > receipt.txt";
    await world.script(prompt, command, target);
    await person.type("composer", prompt);
    await person.click("Run task");
    await person.see("Allow once", { timeoutMs: 45_000 });
    await person.click({ role: "combobox", label: "Command approvals in this chat" });
    await person.click({ role: "option", label: "Full access" });
    await person.click({ role: "combobox", label: "Duration" });
    await person.click({ role: "option", label: "Until revoked (survives restart)" });
    await person.see({ role: "button", label: "Allow full access" });
    const card = (await visible("[data-permission-approval]")).map(row => row.text).join(" ");
    expect(card).toContain("Until revoked");
    expect(card).toContain("delete files");
    expect(card).toContain(command);
    await person.screenshot();
    await person.click({ role: "button", label: "Deny" });
    await person.see("Run task", { timeoutMs: 30_000 });
    await openPicker();
    const [there, here] = await world.files();
    const ask = (await visible('[data-testid="native-command-approvals"]')).some(row => row.text.includes("Ask every time"));
    const denied = there === world.nonce && here === "laptop-only" && ask;
    evidence.recordAssertionEvidence("No permission saved on denial", `Build and laptop receipts intact: ${denied}. Ask every time: ${ask}.`, denied);
    expect(denied).toBe(true);
    await person.screenshot();
    await person.press("Escape");
    host.type("\u0003");
    await probe.eventually(() => host.exitCode() === 0, { within: 10_000, label: "the host ends the grant" });
  });
});
