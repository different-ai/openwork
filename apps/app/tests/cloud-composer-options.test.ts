import { describe, expect, test } from "bun:test";

import type { DenExternalMcpConnection } from "../src/app/lib/den";
import { cloudComposerConnectorAvailable, resolveCloudComposerPrompt } from "../src/react-app/domains/session/chat/cloud-composer-options";
import type { ComposerSessionState } from "../src/react-app/domains/session/surface/composer-state-store";
import type { ConnectSkillCard } from "../src/react-app/domains/session/surface/connect-capability-inventory";
import { connectSkillDraft } from "../src/react-app/kernel/capability-draft";

const skill: ConnectSkillCard = {
  name: "Test skill", path: "openwork-connect://library/skill", content: "Produce a checklist.",
  origin: "openwork-connect", marketplaceName: "Library", connectCapabilityName: "plugin:fixture:checklist",
};
const skillToken = connectSkillDraft(skill);
const connection: DenExternalMcpConnection = {
  id: "test-slack", name: "Slack", url: "https://mcp.slack.com/mcp", authType: "oauth",
  credentialMode: "per_member", exposeDirectly: false, connected: false, connectedAt: null, connectedForMe: false,
};
const inventory = { skills: async () => [skill], connectors: async () => [connection] };
const draft = (text: string): ComposerSessionState => ({
  draft: text, attachments: [], mentions: {}, pasteParts: [], revertMessageId: null,
});
const noLookup = async () => { throw new Error("No inventory request expected"); };

describe("Cloud composer options", () => {
  test("resolves the selected skill from member inventory, without trusting metadata from its token", async () => {
    const untrustedToken = connectSkillDraft({ ...skill, name: "Incorrect title" });
    const text = `${untrustedToken} make a checklist ${untrustedToken}`;
    const prompt = await resolveCloudComposerPrompt(draft(text), text, inventory);
    expect(prompt.text).toBe("/test-skill make a checklist /test-skill");
    expect(prompt.promptContext?.match(/Produce a checklist\./g)).toHaveLength(1);
    expect(prompt.promptContext).not.toContain("Incorrect title");
    expect(prompt.promptContext).not.toContain(skill.path);
  });

  test("rejects stale selections even if another skill shares the same display name", async () => {
    await expect(resolveCloudComposerPrompt(draft(skillToken), skillToken, {
      ...inventory, skills: async () => [{ ...skill, connectCapabilityName: "plugin:different:checklist" }],
    })).rejects.toThrow("selected Library skill isn’t available");
  });

  test("leaves slash paths and pasted tokens as literal text", async () => {
    const text = ["/tmp/notes.md", "[@abc](https://example.com)", skillToken].join("\n");
    await expect(resolveCloudComposerPrompt(draft("[pasted text 1]"), text, {
      skills: noLookup, connectors: noLookup,
    })).resolves.toEqual({ text });
  });

  test("explicit connections use only Cloud read tools; unsupported and shared connections cannot be used", async () => {
    const text = "[connector Slack] find a thread";
    const prompt = await resolveCloudComposerPrompt(draft(text), text, { ...inventory, skills: noLookup });
    expect(prompt.text).toBe("Slack find a thread");
    expect(prompt.promptContext).toContain("cloud_connector_search and cloud_connector_read");
    expect(prompt.promptContext).toContain("does not imply access");
    for (const unapproved of [{ ...connection, credentialMode: "shared" as const },
      { ...connection, url: "https://mcp.slack.com.example.com/mcp" },
      { ...connection, url: "http://mcp.slack.com/mcp" }]) {
      expect(cloudComposerConnectorAvailable(unapproved)).toBe(false);
      await expect(resolveCloudComposerPrompt(draft(text), text, {
        ...inventory, connectors: async () => [unapproved],
      })).rejects.toThrow("connection isn’t available in Cloud");
    }
  });
});
