import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { computerTerminalsWorld, terminalTarget } from "../worlds/computer-terminals.ts";

const test = spec.world(computerTerminalsWorld, {
  timeout: 300_000,
  needs: { placement: "local" },
  resources: { surfaces: [], services: ["den"] },
});

type World = Awaited<ReturnType<typeof computerTerminalsWorld>>;
const within = 10_000;
const refused = (result: Awaited<ReturnType<World["tryAttach"]>>) =>
  [403, 410].includes(result.status) && result.safeError;
const firstLine = /^proof-before:([1-9]\d*):retained$/m;
const returnLine = /^proof-after:([1-9]\d*):retained$/m;

// Run on the working tree with `pnpm evals:e2e computer-terminals --local`.
test("a computer owner shares and reopens the same terminal on self-hosted OpenWork", async ({ world, probe, step, evidence }) => {
  let host: ReturnType<World["share"]>;
  let viewer: ReturnType<World["viewer"]>;
  let computerId: string;
  let shellPid: string;

  const openViewer = async () => {
    const terminal = world.viewer(computerId);
    await probe.eventually(() => terminal.match(/access code/i) !== undefined, {
      within, label: "the CLI asks for the private access code",
    });
    world.enterCode(terminal, host);
    return terminal;
  };
  const cliExit = (terminal: ReturnType<World["viewer"]>, label: string) =>
    probe.eventually(terminal.exitCode, { within, label, until: status => status !== undefined });

  await step("before: Computers works while terminal sharing is off by default", async () => {
    const [computers, terminals] = await Promise.all([world.computersStatus(), world.terminalList()]);
    const ok = computers === 200 && terminals.status === 404 && terminals.error === "feature_disabled";
    evidence.recordAssertionEvidence("The default leaves native terminals unavailable",
      `Computers: HTTP ${computers}; terminal list: HTTP ${terminals.status} ${terminals.error ?? ""}.`, ok);
    expect(ok).toBe(true);
  });

  await step("the owner enables terminal sharing for the organization", async () => {
    const rollout = await world.enableFeature();
    const blocked = await world.terminalList();
    const policy = await world.enablePolicy();
    const available = await world.terminalList();
    const ok = rollout === 200 && blocked.status === 403 && blocked.error === "forbidden" && policy.status === 200 &&
      policy.rules?.nativeTerminals === true && policy.rules.runCode === true && policy.rules.requireSandboxOnPersonal === true &&
      available.status === 200 && available.computers.length === 0;
    evidence.recordAssertionEvidence("Turning on the feature still requires the organization's opt-in",
      `Terminal list HTTP ${blocked.status} before and ${available.status} after the policy change; agent sandbox still required: ${policy.rules?.requireSandboxOnPersonal}.`, ok);
    expect(ok).toBe(true);
  });

  await step("the owner confirms sharing in the computer's terminal", async () => {
    host = world.share();
    await probe.eventually(() => host.match(/\[y\/N\]/i) !== undefined, { within, label: "the CLI asks the owner to confirm sharing" });
    const [before, registeredBefore] = await Promise.all([world.terminalList(), world.registeredDevices()]);
    const confirmedNative = host.match(/outside the sandbox/i) !== undefined;
    const codeBeforeConsent = world.codeShown(host);
    host.type("y\r");
    const issued = await probe.eventually(() => world.codeShown(host), { within, label: "the host shows its access code" });
    const sharing = await world.terminalList();
    const [target] = sharing.computers;
    const printedId = host.match(/^Computer ID: ([a-z0-9_-]+)$/mi);
    const enrolled = (await world.registeredDevices()).some(device =>
      device.id === target?.id && device.id === printedId && device.label === terminalTarget);
    const ok = before.status === 200 && before.computers.length === 0 &&
      !registeredBefore.some(device => device.label === terminalTarget) && confirmedNative && !codeBeforeConsent && issued &&
      sharing.status === 200 && sharing.computers.length === 1 && target?.label === terminalTarget && target.platform === world.platform && enrolled;
    evidence.recordAssertionEvidence("A foreground confirmation makes the computer available to its owner",
      `The CLI warned about native access: ${confirmedNative}. Sharing computers: ${before.computers.length} → ${sharing.computers.length}. ${terminalTarget} registered: ${enrolled}; private code shown after consent: ${issued && !codeBeforeConsent}.`, ok);
    expect(ok).toBe(true);
    computerId = target!.id;
  });

  await step("the owner opens a shell and sets a value in memory", async () => {
    viewer = await openViewer();
    await probe.eventually(() => viewer.match(/[$#] $/m) !== undefined, {
      within, label: "the remote shell prompt appears in the CLI",
    });
    viewer.type(`openwork_proof=retained; printf '\\nproof-%s:%s:%s\\n' before "$$" "$openwork_proof"\r`);
    shellPid = await probe.eventually(() => viewer.match(firstLine), { within, label: "the remote shell prints its process and value" }) ?? "";
    const privateEntry = !world.codeEchoed(viewer, host);
    evidence.recordAssertionEvidence("The CLI carries typed input to a live shell",
      `Shell process ${shellPid} printed the value “retained”; access code stayed hidden: ${privateEntry}.`, shellPid !== "" && privateEntry);
    expect(shellPid).toMatch(/^[1-9]\d*$/);
    expect(privateEntry).toBe(true);
  });

  await step("the owner detaches with Ctrl+] and leaves sharing on", async () => {
    viewer.type("\u001d");
    const exit = await cliExit(viewer, "the first terminal viewer exits");
    const active = await world.terminalList();
    const ok = exit === 0 && active.status === 200 && active.computers.some(device => device.id === computerId);
    evidence.recordAssertionEvidence("Detaching closes the viewer and leaves the computer available",
      `Viewer exit ${exit}; ${terminalTarget} is still listed: ${active.computers.some(device => device.id === computerId)}.`, ok);
    expect(ok).toBe(true);
  });

  await step("a teammate with the current code cannot open the owner's terminal", async () => {
    const list = await world.terminalList("teammate");
    const teammate = await world.tryAttach(host, computerId, "teammate");
    const wrongCode = await world.tryAttach(host, computerId, "owner", true);
    const ok = list.status === 200 && list.computers.length === 0 && refused(teammate) && refused(wrongCode);
    evidence.recordAssertionEvidence("Den requires both the owning account and the current code",
      `Teammate's list: ${list.computers.length} computers; teammate with current code: HTTP ${teammate.status}; owner with wrong code: HTTP ${wrongCode.status}. Both refusals contain only an error and message.`, ok);
    expect(ok).toBe(true);
  });

  await step("after: a new viewer restores the previous output and the same running shell", async () => {
    viewer = await openViewer();
    const scrollback = await probe.eventually(() => viewer.match(firstLine), {
      within, label: "the new viewer receives the first shell's output before any new typing",
    });
    viewer.type(`printf '\\nproof-%s:%s:%s\\n' after "$$" "$openwork_proof"\r`);
    const fresh = await probe.eventually(() => viewer.match(returnLine), { within, label: "the shell still holds the value after reattaching" });
    const ok = scrollback === shellPid && fresh === shellPid;
    evidence.recordAssertionEvidence("Reattaching returns to the same process with its scrollback and memory intact",
      `Original shell: ${shellPid}; replayed output: ${scrollback}; new output: ${fresh} with value “retained”.`, ok);
    expect(ok).toBe(true);
  });

  await step("the owner stops sharing from the host terminal", async () => {
    host.type("\u0003");
    const exit = await cliExit(host, "the foreground sharing command exits");
    const list = await world.terminalList();
    const staleCode = await world.tryAttach(host, computerId, "owner");
    const ok = exit === 0 && list.status === 200 && list.computers.length === 0 && refused(staleCode);
    evidence.recordAssertionEvidence("Stopping removes the live share and revokes its code",
      `Host exit ${exit}; owner's list: ${list.computers.length} sharing computers; previous code: HTTP ${staleCode.status}.`, ok);
    expect(ok).toBe(true);
  });
});
