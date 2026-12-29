import { describe, expect, test } from "bun:test";
import {
  checkSlashCommand, closestSlashCommand, replaceSlashCommand, filterSlashCommands, getSlashCommandQuery, parseSlashCommandInvocation, pastedSkillToken, slashTriggerAtCaret,
  type ComposerSlashCommandOption,
} from "../src/react-app/domains/session/surface/composer/slash-command";

function trigger(draft: string) {
  return slashTriggerAtCaret(draft, draft.length);
}

const slug: ComposerSlashCommandOption = { id: "slug", name: "analytics-dashboard", source: "skill" };
const title: ComposerSlashCommandOption = { id: "title", name: "Analytics Dashboard", source: "skill" };
const description: ComposerSlashCommandOption = { id: "description", name: "metrics", description: "Analytics dash", source: "skill" };
const command: ComposerSlashCommandOption = { id: "command", name: "analytics", source: "command" };

describe("composer slash suggestions", () => {
  test("finds a slash at a line or whitespace boundary and uses the caret", () => {
    expect(trigger("/")).toEqual({ query: "", offset: 0, end: 1 });
    expect(trigger("please use /analytics dash")).toEqual({ query: "analytics dash", offset: 11, end: 26 });
    expect(trigger("hello\n/analysis")).toEqual({ query: "analysis", offset: 6, end: 15 });
    expect(slashTriggerAtCaret("/analyZE this later", 6)).toEqual({ query: "analy", offset: 0, end: 8 });
    expect(trigger("/analytics\nhello")).toBeNull();
  });

  test("does not treat a path, URL or joined words as a trigger", () => {
    for (const draft of ["src/app", "https://x", "and/or", "/usr/local", "open /usr/local", "this and / or that"]) {
      expect(trigger(draft)).toBeNull();
    }
    expect(slashTriggerAtCaret("/usr/local", 3)).toBeNull();
  });

  test("matches spaced queries across title and slug, but not description", () => {
    const items = [slug, title, description];
    expect(filterSlashCommands(items, { query: "analytics dash", offset: 0 }).map((item) => item.id).sort()).toEqual(["slug", "title"]);
    expect(filterSlashCommands(items, { query: "analytics", offset: 0 })).toContain(description);
    expect(filterSlashCommands(items, { query: "analytics tomorrow", offset: 0 })).toEqual([]);
  });

  test("only offers skills away from the very start", () => {
    expect(filterSlashCommands([command, slug], { query: "analy", offset: 0 })).toContain(command);
    expect(filterSlashCommands([command, slug], { query: "analy", offset: 7 })).toEqual([slug]);
  });

  test("pasted names must identify one exact skill, with no fuzzy matches or command collisions", () => {
    const skill = {
      name: "Analytics", trigger: slug.name, path: "", origin: "openwork-connect" as const,
      connectCapabilityName: "reports:analytics",
    };
    expect(pastedSkillToken(slug.name, [slug], [])).toBe("[skill analytics-dashboard]");
    expect(pastedSkillToken("analytics", [slug], [skill])).toBeNull();
    expect(pastedSkillToken("unknown", [], [skill])).toBeNull();
    expect(pastedSkillToken(slug.name, [slug], [skill])).toBeNull();
    expect(pastedSkillToken(slug.name, [], [skill, { ...skill, connectCapabilityName: "metrics:analytics" }])).toBeNull();
    expect(pastedSkillToken(slug.name, [{ ...slug, source: "mcp" }], [skill])).toBeNull();
  });

  test("leaves legacy suggestions and command parsing unchanged", () => {
    expect(getSlashCommandQuery("/analy")).toBe("analy");
    expect(getSlashCommandQuery("/analytics dash")).toBeNull();
    expect(getSlashCommandQuery("hello /analy")).toBeNull();
    expect(parseSlashCommandInvocation("/analytics these results")).toEqual({ name: "analytics", arguments: "these results" });
    expect(parseSlashCommandInvocation("hello /analytics")).toBeNull();
  });
});

describe("sending a slash command", () => {
  const deals: ComposerSlashCommandOption = { id: "deals", name: "deals", source: "skill" };
  const review: ComposerSlashCommandOption = { id: "review", name: "review", source: "command" };
  const connected = {
    name: "Weekly report", trigger: "weekly-report", path: "", origin: "openwork-connect" as const,
    connectCapabilityName: "reports:weekly",
  };
  function sources(known: ComposerSlashCommandOption[], fresh = known, skills: (typeof connected)[] = []) {
    let refreshes = 0;
    return {
      commands: async () => known,
      refreshCommands: async () => { refreshes += 1; return fresh; },
      skills: async () => skills,
      get refreshes() { return refreshes; },
    };
  }

  test("stops a mistyped command and suggests the closest one", async () => {
    expect(await checkSlashCommand("/deal today", sources([review, deals]))).toEqual({ status: "unknown", name: "deal", suggestion: deals });
    expect(await checkSlashCommand("/zzzzqqq", sources([review, deals]))).toEqual({ status: "unknown", name: "zzzzqqq", suggestion: null });
  });

  test("lets known commands and ordinary text through without another request", async () => {
    const known = sources([review, deals]);
    for (const draft of ["/deals today", "/review", "hello /deal", "/usr/local is full"]) {
      expect(await checkSlashCommand(draft, known)).toEqual({ status: "ready" });
    }
    expect(known.refreshes).toBe(0);
  });

  test("finds a command added after the list was loaded", async () => {
    expect(await checkSlashCommand("/deals", sources([review], [review, deals]))).toEqual({ status: "ready" });
  });

  test("never blocks sending when the list is empty or cannot be read", async () => {
    expect(await checkSlashCommand("/deal", sources([]))).toEqual({ status: "ready" });
    const failing = async (): Promise<ComposerSlashCommandOption[]> => { throw new Error("offline"); };
    expect(await checkSlashCommand("/deal", { ...sources([review]), refreshCommands: failing })).toEqual({ status: "ready" });
  });

  test("uses a connected skill typed by its exact name", async () => {
    const result = await checkSlashCommand("/weekly-report for May", sources([review], [review], [connected]));
    expect(result.status).toBe("replace");
    expect(result.status === "replace" && result.draft).toMatch(/^\[connect-skill .* for May$/);
  });

  test("suggests by typo or shortened name and keeps the rest of the message", () => {
    expect(closestSlashCommand("delas", [review, deals])).toBe(deals);
    expect(closestSlashCommand("rev", [review, deals])).toBe(review);
    expect(replaceSlashCommand("/deal today", "deal", deals)).toBe("[skill deals] today");
    expect(replaceSlashCommand("/revew", "revew", review)).toBe("/review ");
  });
});
