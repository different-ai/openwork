import { queryDenDatabase, type Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { isRecord } from "./library.ts";

export const FAILED_TOOL = "Search messages (Gmail)";
export const COMPLETED_TOOL = "List channels (Slack)";
export const PEER_TOOL = "Peer only (Fixture)";

export async function toolActivityHistoryWorld(seed: Seed) {
  const den = await seed.den({
    env: {
      DEN_DEPLOYMENT: "cloud",
      GATEWAY_ENABLED: "true",
      GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:1",
      GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    },
    org: { name: "Tool activity workspace", members: { member: { name: "Activity Member" }, peer: { name: "Activity Peer" } } },
  });
  const organizationId = await enableOrganizationCapabilities(seed, den.admin, { toolActivityHistory: true });
  const database = den.database?.url;
  if (!database || !new URL(database).pathname.startsWith("/openwork_eval_")) throw new Error("Tool activity fixtures require an isolated testkit database.");

  async function membership(email: string) {
    const [row] = await queryDenDatabase(database!, "SELECT id FROM member WHERE organization_id = ? AND user_id = (SELECT id FROM user WHERE email = ?)", [organizationId, email]);
    if (!isRecord(row) || typeof row.id !== "string") throw new Error("Expected seeded member");
    return row.id;
  }
  const memberId = await membership(den.members.member.email);
  const peerId = await membership(den.members.peer.email);
  async function receipt(index: number, owner: string, tool: string, status: "succeeded" | "failed") {
    const id = `wfr_${String(index).padStart(26, "0")}`;
    await queryDenDatabase(database!, `INSERT INTO workflow_run (id, organization_id, org_membership_id, source, code_digest, status, tool_calls, tool_call_count, duration_ms, started_at, finished_at, created_at, error_message)
      VALUES (?, ?, ?, 'adhoc', 'fixture', ?, ?, 1, 250, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'Private error fixture')`,
    [id, organizationId, owner, status, JSON.stringify([{ name: tool }])]);
    return id;
  }
  await receipt(1, memberId, "slack.list_channels", "succeeded");
  const failedReference = await receipt(2, memberId, "gmail.searchMessages", "failed");
  await receipt(3, peerId, "fixture.peer_only", "succeeded");

  const web = await seed.web({ den, signedInAs: den.members.member, startPath: "/dashboard", headless: true, viewport: { width: 1280, height: 920 } });
  return { den, web, failedReference };
}
