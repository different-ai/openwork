import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { z } from "zod";
import { checkoutDescription, checkoutRepository, checkoutTitle, cloudCodingChatApprovalWorld } from "../worlds/cloud-coding-chat-approval.ts";

const test = spec.world(cloudCodingChatApprovalWorld, {
  timeout: 600_000, needs: { commands: ["pnpm", "git", "npm", "curl"] },
  resources: { surfaces: ["appWeb", "web"], services: ["den", "mock"] },
});
const branch = "openwork/fix-rounding";
const deniedBranch = "openwork/declined-rounding";
const prompt = `Push to ${checkoutRepository}?`;
const approvalsPath = "/v1/cloud-coding/approvals";
const pendingPath = `${approvalsPath}?status=pending`;
const approvalList = z.object({ approvals: z.array(z.object({ branch: z.string(), headSha: z.string().nullable() })) });
const openWorkCredit = "Co-authored by OpenWork";
const openWorkTrailer = "Co-authored-by: OpenWork Contributor <openwork-contributor@users.noreply.github.com>";
const button = (label: string) => ({ role: "button", label }) as const;

test("a person asks from Web chat and opens a pull request that credits OpenWork without a separate approval", async ({ world, user, probe, step, evidence }) => {
  const chat = user.on(world.app);
  const dashboard = user.on(world.dashboard);
  await step("an ordinary app token cannot start Cloud coding", async () => {
    await chat.see("composer", { timeoutMs: 45_000 });
    const result = await world.startWithoutWorkerProof();
    expect(result).toEqual({ error: "unknown_capability", hasTask: false, hasSetup: false, before: 0, after: 0 });
    const pending = await probe.api(world.maya, pendingPath);
    expect(pending.response.status).toBe(200);
    const { approvals } = approvalList.parse(pending.body);
    expect(approvals).toHaveLength(0);
    await chat.notSee({ text: prompt });
    await chat.notSee(button("Allow once"));
    evidence.recordAssertionEvidence("The desktop-style request gets no Cloud coding task", `The same app token without a worker proof returned ${result.error}. Tasks: ${result.before} → ${result.after}. Pending approvals: ${approvals.length}. The Web chat composer showed no push panel.`, result.error === "unknown_capability" && result.after === result.before && approvals.length === 0);
  });

  const task = await step("OpenWork prepares the chat's own cloud computer", async () => {
    const started = await world.startTask();
    expect(started.status).toBe("ready");
    expect(started.hasSeparateSession).toBe(false);
    expect(started.sessionsAfter).toBe(started.sessionsBefore);
    expect(started.computersBefore).toBe(1);
    expect(started.computersAfter).toBe(1);
    await chat.notSee({ text: /occ_setup_/ });
    evidence.recordAssertionEvidence("The agent can set up the checkout without a separate session", `The signed-in Web agent received ${started.status} and the one-time setup command for ${started.workFolder}. The chat showed no setup code. Cloud computers: ${started.computersBefore} → ${started.computersAfter}; cloud sessions: ${started.sessionsBefore} → ${started.sessionsAfter}.`, !started.hasSeparateSession && started.sessionsAfter === started.sessionsBefore && started.computersAfter === started.computersBefore);
    return started;
  });

  const link = await step("the cloud computer tests the fix and opens the pull request without waiting", async () => {
    const writesBefore = world.git.writes().length;
    expect(writesBefore).toBe(0);
    expect(await world.git.readBranch(checkoutRepository, branch)).toBeNull();
    expect(world.git.pulls()).toHaveLength(0);
    const result = await task.requestPush(branch);
    expect(result.code, result.output).toBe(0);
    expect(result.output).not.toMatch(/asked .* to approve|waiting for approval/i);
    const url = /Pull request opened: (\S+)/.exec(result.output)?.[1];
    if (!url) throw new Error("The push did not return a pull request link.");
    expect(await result.folderExists()).toBe(false);
    await chat.see("composer");
    await chat.notSee(button("Allow once"));
    evidence.recordAssertionEvidence("The original push command opens the pull request", `npm test: 1 passed. The command exited ${result.code} without waiting: ${url}. GitHub writes: ${writesBefore} → ${world.git.writes().length}. The checkout was cleaned up.`, result.code === 0 && Boolean(url) && world.git.writes().length > writesBefore && !await result.folderExists());
    return url;
  });

  const publishedHead = await step("Maya has no push waiting for her decision", async () => {
    const pending = await probe.api(world.maya, pendingPath);
    expect(pending.response.status).toBe(200);
    const { approvals } = approvalList.parse(pending.body);
    expect(approvals).toHaveLength(0);
    const saved = await probe.api(world.maya, approvalsPath);
    expect(saved.response.status).toBe(200);
    expect(saved.body).toMatchObject({ approvals: [{ branch, agentId: null, status: "pushed", decidedAt: null, pullRequest: { url: link } }] });
    const headSha = approvalList.parse(saved.body).approvals.find(item => item.branch === branch)?.headSha;
    expect(headSha).toMatch(/^[a-f0-9]{40}$/);
    await chat.notSee({ text: prompt });
    await chat.notSee(button("Deny"));
    evidence.recordAssertionEvidence("No manual decision was recorded", `Den shows ${approvals.length} pending pushes. The published branch has no recorded decision, and Maya's chat offers neither Deny nor Allow once.`, approvals.length === 0 && Boolean(headSha));
    return headSha;
  });

  await step("GitHub credits OpenWork and keeps Maya as the author", async () => {
    const pushed = await world.git.readBranch(checkoutRepository, branch);
    const main = await world.git.readBranch(checkoutRepository, "main");
    const writes = world.git.writes();
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every(write => write.credential === "user" && write.login === "maya-chen")).toBe(true);
    if (!pushed) throw new Error("GitHub has no published branch.");
    expect(pushed.sha).toBe(publishedHead);
    expect(pushed.parent).toBe(world.mainSha);
    expect(pushed.author).toMatch(/^Maya Chen <101\+maya-chen@users\.noreply\.github\.com> /);
    expect(pushed.committer).toMatch(/^GitHub <noreply@github\.com> /);
    expect(pushed.signed).toBe(true);
    expect(main?.sha).toBe(world.mainSha);
    const pulls = world.git.pulls();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({ number: 1, html_url: link, title: checkoutTitle, user: { login: "maya-chen" }, head: { ref: branch, sha: pushed.sha }, base: { ref: "main" } });
    const body = pulls[0]?.body;
    expect(body).toBe(`${checkoutDescription}\n\n${openWorkCredit}`);
    const message = pushed.message;
    expect(message).toBe(`${checkoutTitle}\n\n${openWorkTrailer}`);
    await chat.see("composer");
    evidence.recordAssertionEvidence("The published pull request and signed commit both credit OpenWork", `PR #1 opened as maya-chen with footer "${body?.split("\n").at(-1)}". Commit ${pushed.sha.slice(0, 12)} is authored by Maya, signed by GitHub, and ends with "${message.split("\n").at(-1)}". All ${writes.length} writes used Maya's token; main is unchanged at ${main?.sha.slice(0, 12)}.`, pushed.signed && message.endsWith(openWorkTrailer) && body?.endsWith(openWorkCredit) === true && main?.sha === world.mainSha);
  });

  await step("after: Den lists Maya's pull request under Recent pull requests", async () => {
    await dashboard.reload();
    await dashboard.see({ role: "heading", label: "Recent pull requests" }, { timeoutMs: 45_000 });
    await dashboard.wheelAt({ x: 1000, y: 800, deltaY: 850 });
    await dashboard.see({ role: "link", label: checkoutTitle });
    await dashboard.see({ text: "acme/storefront #1 · Open" });
    const rows = (await probe.on(world.dashboard).dom("tr")).elements;
    const row = rows.find(entry => entry.text.includes(checkoutTitle));
    expect(row?.text).toContain("Maya Chen");
    expect(link).toBeDefined();
    expect(await probe.on(world.dashboard).linkTargets("a")).toContain(link);
    evidence.recordAssertionEvidence("Recent pull requests credits Maya for the checkout fix", `${checkoutTitle} · acme/storefront #1 · Open · Maya Chen`, row?.text.includes("Maya Chen") === true);
    await dashboard.screenshot();
  });
});

test("Maya can review and deny a push that is not tied to a verified chat", async ({ world, user, probe, step, evidence }) => {
  const chat = user.on(world.app);
  const request = await step("a checkout change without a chat origin waits for Maya's decision", async () => {
    const task = await world.startTask({ conversation: false });
    const requested = await task.requestPush(deniedBranch);
    expect(requested.code, requested.output).toBe(3);
    expect(requested.output).toMatch(/Asked Maya Chen to approve/);
    expect(await requested.folderExists()).toBe(true);
    await chat.see({ text: prompt }, { timeoutMs: 45_000 });
    await chat.see({ text: deniedBranch });
    const pending = await probe.api(world.maya, pendingPath);
    expect(pending.response.status).toBe(200);
    expect(pending.body).toMatchObject({ approvals: [{ branch: deniedBranch, status: "pending", headSha: null }] });
    expect(world.git.writes()).toHaveLength(0);
    evidence.recordAssertionEvidence("An unbound push still needs approval", `${deniedBranch} is pending, the helper exited ${requested.code} (waiting), and GitHub has ${world.git.writes().length} writes.`, requested.code === 3 && world.git.writes().length === 0);
    return requested;
  });
  await step("Maya reviews the changed file and the test result", async () => {
    await chat.see({ text: /1 file changed/ });
    await chat.see({ text: "Tests passed" });
    await chat.see(button("Deny"));
    await chat.see(button("Allow once"));
    await chat.notSee(button("Always"));
    await chat.click({ text: /^Files changed$/ });
    await chat.see({ text: "src/total.js" });
    await chat.click({ text: /^Test result$/ });
    await chat.see({ text: "1 passed" });
    expect(await world.git.readBranch(checkoutRepository, deniedBranch)).toBeNull();
    evidence.recordAssertionEvidence("Maya can inspect the change before it goes to GitHub", `${deniedBranch} · 1 file changed (src/total.js) · 1 test passed · Deny / Allow once. No new branch on GitHub.`, await probe.on(world.app).has("src/total.js") && await probe.on(world.app).has("1 passed") && world.git.writes().length === 0);
    await chat.screenshot();
  });
  await step("after: Maya denies, and nothing is pushed", async () => {
    await chat.click(button("Deny"));
    const denied = "Denied. Nothing was pushed.";
    await chat.see({ text: denied });
    const done = await request.wait();
    const writes = world.git.writes();
    expect(done.code, done.output).toBe(4);
    expect(done.output).toMatch(/denied/i);
    expect(writes).toHaveLength(0);
    expect(await world.git.readBranch(checkoutRepository, deniedBranch)).toBeNull();
    expect(world.git.pulls()).toHaveLength(0);
    const folderAfter = await request.folderExists();
    expect(folderAfter).toBe(false);
    evidence.recordAssertionEvidence("Deny leaves GitHub untouched", `${denied} The helper exited ${done.code} (denied). GitHub writes: 0 → ${writes.length}; no new branch or pull request. Task folder: present while waiting → removed.`, !folderAfter && done.code === 4 && writes.length === 0);
    await chat.screenshot();
  });
});
