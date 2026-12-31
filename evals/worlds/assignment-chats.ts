import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { Seed } from "@openwork/env";
import { startChatHost } from "../../ee/apps/headless-runner/cloud-chats/host.mjs";
import { startTestModel } from "../../ee/apps/headless-runner/cloud-chats/test-model.mjs";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

export async function assignmentChats(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL) throw new Error("This proof needs an isolated Den.");
  const stack = new AsyncDisposableStack();
  try {
    const root = await mkdtemp(join(tmpdir(), "assignment-chats-"));
    stack.defer(() => rm(root, { recursive: true, force: true }));
    const out = join(root, "office.json");
    const { stdout } = await promisify(execFile)(process.execPath, ["packages/cli/bin/openwork.mjs", "extensions", "build",
      "examples/modules/swarm-office", "--out", out, "--json"], { cwd: resolve(import.meta.dirname, "../..") });
    const approvedDigest = z.object({ digest: z.string() }).parse(JSON.parse(stdout)).digest;
    const release = JSON.parse(await readFile(out, "utf8"));
    const token = crypto.randomUUID();
    const model = await startTestModel();
    stack.defer(() => model.close());
    const host = await startChatHost({ root, env: {
      OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MODEL_URL: model.url,
      OPENWORK_CHAT_MODEL_ID: "local-test", OPENWORK_CHAT_MODEL_KEY: "local-no-key",
    } });
    stack.defer(() => host.close());
    const den = await seed.den({ web: true, org: { name: "Creative team" }, env: {
      DEN_DEPLOYMENT: "cloud", DEN_OPENWORK_WEB_ENABLED: "true", OPENWORK_CHAT_CELL_URL: host.url,
      OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MODEL_ID: "local-test",
    } });
    const organizationId = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true, cloudChats: true });
    const { currentMember: { id } } = z.object({ currentMember: z.object({ id: z.string() }) }).parse((await seed.api(den.admin, "/v1/org")).body);
    async function write(url: string, method: string, data: object) {
      const result = await seed.api(den.admin, url, { method, body: JSON.stringify(data) });
      if (!result.response.ok) throw new Error(`${url} returned ${result.response.status}`);
    }
    await write(`/v1/admin/organizations/${organizationId}/openwork-web-access`, "PUT", { enabled: true, reason: "Test private chats locally" });
    const seat = (enabled: boolean) => write(`/v1/members/${id}/openwork-web`, "POST", { enabled });
    await seat(true);
    await write("/v1/org/extensions", "PUT", { organizationId, id: release.id, release, approvedDigest,
      expectedRevision: 0, audience: { mode: "members", members: [id] } });
    const app = await seed.desktop({ den, as: "admin", workspace: false });
    return {
      app, seat,
      async count() {
        const result = await seed.api(den.admin, "/v1/cloud/chats");
        return z.object({ chats: z.array(z.unknown()) }).parse(result.body).chats.length;
      },
      [Symbol.asyncDispose]: () => stack.disposeAsync(),
    };
  } catch (error) { await stack.disposeAsync(); throw error; }
}
