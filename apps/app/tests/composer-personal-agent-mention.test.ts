import { describe, expect, test } from "bun:test";
import {
  encodePersonalAgentToken,
  parsePersonalAgentToken,
  personalAgentMentionPrompt,
  personalAgentMentionText,
} from "../src/react-app/domains/session/surface/composer/personal-agent-token";
import {
  composerPillPromptParts,
  parseComposerPillToken,
  readComposerPill,
  splitComposerPillText,
} from "../src/react-app/domains/session/surface/composer/composer-pills";
import { decodeSentWords } from "../src/react-app/domains/session/surface/composer/sent-message-tokens";
import { pendingDraftTextParts } from "../src/react-app/domains/session/surface/use-displayed-messages";

describe("personal agent composer tokens", () => {
  test("encodes, parses, builds prompt parts, pending parts, and decodes sent words", () => {
    const token = encodePersonalAgentToken({ agentId: "pga_01testagent", name: "Sales Coach" });
    expect(token).toBe("[personal-agent pga_01testagent Sales Coach]");
    expect(parsePersonalAgentToken(token!)).toEqual({ agentId: "pga_01testagent", name: "Sales Coach" });
    expect(encodePersonalAgentToken({ agentId: "bad id", name: "Sales Coach" })).toBeNull();
    expect(encodePersonalAgentToken({ agentId: "pga_01testagent", name: "   " })).toBeNull();

    expect(parseComposerPillToken(token!)).toEqual({ kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" });
    expect(readComposerPill({ kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" })).toEqual({
      kind: "personal-agent",
      agentId: "pga_01testagent",
      name: "Sales Coach",
    });

    const [visible, synthetic] = composerPillPromptParts({ kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" });
    expect(visible.text).toBe(personalAgentMentionText({ name: "Sales Coach" }));
    expect(visible.metadata).toMatchObject({
      openworkComposerPill: { kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" },
      openworkComposerToken: token,
    });
    expect(synthetic.synthetic).toBe(true);
    expect(synthetic.text).toContain("pga_01testagent");
    expect(synthetic.text).toContain("getPersonalAgentMemory");
    expect(synthetic.text).toContain("sendPersonalAgentStandingChatMessage");
    expect(synthetic.text).toContain("getPersonalAgentStandingChat");

    expect(splitComposerPillText(`check ${token} status`)).toEqual([
      "check ",
      { kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" },
      " status",
    ]);

    expect(decodeSentWords("check @Sales Coach status", personalAgentMentionPrompt({ agentId: "pga_01testagent", name: "Sales Coach" }))).toEqual([
      "check ",
      { kind: "pill", pill: { kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" } },
      " status",
    ]);

    const pending = pendingDraftTextParts([
      { type: "text", text: "check " },
      { type: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" },
      { type: "text", text: " now" },
    ]);
    expect(pending).toEqual([
      { type: "text", text: "check ", state: "done" },
      {
        type: "text",
        text: "@Sales Coach",
        state: "done",
        providerMetadata: { opencode: { composerPill: { kind: "personal-agent", agentId: "pga_01testagent", name: "Sales Coach" } } },
      },
      { type: "text", text: " now", state: "done" },
    ]);
  });
});
