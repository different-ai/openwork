import { expect, test } from "vitest";
import { z } from "zod";
import { computerResultHints, withComputerHints } from "../src/opencode-plugins/computer-result-hints.js";
import { server } from "../src/opencode-plugins/openwork-computer-use.js";

test("the agent can discover computer tools on every desktop platform, including Linux VM clients", async () => {
  const plugin = await server();
  expect(plugin.tool.computer_discover).toBeDefined();
  expect(plugin.tool.computer_open).toBeDefined();
  expect(plugin.tool.computer_act).toBeDefined();
  expect(plugin.tool.computer_run).toBeDefined();
  expect(plugin.tool.computer_close).toBeDefined();
  expect(plugin.tool.computer_discover.description).toContain("selected computer");
});

test("app scripts are offered on this Mac and approved in OpenWork, not by an engine prompt", async () => {
  const plugin = await server();
  expect(plugin.tool.computer_script).toBeDefined();
  expect(plugin.tool.computer_script.description).toContain("unless the person's organization asks before each script");
  expect(Object.keys(plugin.tool.computer_script.args)).toEqual(["app", "code", "timeoutMs"]);
});

test("computer tool schemas stay valid after OpenCode v1 moves $defs to definitions", async () => {
  const plugin = await server();
  for (const [name, tool] of Object.entries(plugin.tool)) {
    // Mirrors OpenCode v1's plugin conversion, which renames the root `$defs` but not the `$ref`s into it.
    const { $defs, ...schema } = z.toJSONSchema(z.object(tool.args), { io: "input" });
    expect(JSON.stringify({ ...schema, definitions: $defs }), name).not.toContain('"#/$defs/');
  }
  await expect(plugin.tool.computer_run.execute({ surface: "computer", code: "return input", input: () => 1 }, { sessionID: "s" })).rejects.toThrow();
});

test("computer_open defaults to control and offers the narrower modes only when the person asks", async () => {
  const plugin = await server();
  const open = z.object(plugin.tool.computer_open.args);
  expect(open.parse({ app_id: "com.apple.TextEdit", purpose: "Write the note" }).mode).toBe("control");
  expect(open.parse({ app_id: "com.apple.TextEdit", mode: "observe", purpose: "Read the note" }).mode).toBe("observe");
  const description = plugin.tool.computer_open.description;
  expect(description).toContain("defaults to control");
  expect(description).not.toContain("prefer assist");
  expect(description).toContain("On a Mac, work in the background");
  expect(description).toContain("chat's live view");
  expect(description).toContain("never ask them to watch or step away");
  // The person answers in the chat; the turn does not end on a request to reply.
  expect(description).toContain("ask them in this chat with the question tool");
  // Brief input pauses are normal; persistent focus failures need a bounded handoff.
  expect(description).toContain("only pause a step until they are idle");
  expect(description).not.toContain("never a reason to stop or ask them");
  expect(description).toContain("at most two fresh observations");
  expect(description).toContain("one specific handoff");
});

test("a task across apps is split into app agents that pass files by path", async () => {
  const plugin = await server({ parallel: true });
  const description = plugin.tool.computer_open.description;
  expect(description).toContain("give each app to its own subagent");
  expect(description).toContain("the files it reads and writes in save_folder");
  expect(description).toContain("pass work between them as files by path");
  expect(description).toContain("check the final file yourself");
});

test("a Windows PC is not offered app scripting", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    const plugin = await server();
    expect("computer_script" in plugin.tool).toBe(false);
    expect(plugin.tool.computer_open.description).toContain("Windows PC");
  } finally { Object.defineProperty(process, "platform", platform); }
});

test("the agent opens the person's own browser as an app when they ask for it", async () => {
  const plugin = await server();
  const description = plugin.tool.computer_open.description;
  expect(description).toContain("unless the person asks for their own browser (Chrome, Safari); then open it as an app like any other");
  expect(description).toContain("Web browser apps and remote computers take no password or code");
});

test("app-specific computer guidance arrives in the results that need it, not in every request", async () => {
  const plugin = await server();
  const act = plugin.tool.computer_act.description;
  for (const moved of ["Blender", "Canvas text", "clipboard", "design, photo, video and music apps"]) expect(act).not.toContain(moved);
  expect(computerResultHints("computer_act", {}, '{"steps":[{"path":"value_not_applied"}]}')).toEqual([expect.stringContaining("use enter_value on the same ref")]);
  expect(computerResultHints("computer_act", {}, '{"ok":false,"code":"text_edit_not_active"}')).toEqual([expect.stringContaining("Canvas text: select the Type tool")]);
  expect(computerResultHints("computer_act", {}, '{"steps":[{"path":"pressed"}]}')).toEqual([]);
  const blender = computerResultHints("computer_open", { app_id: "org.blenderfoundation.blender" }, '{"ok":true}');
  expect(blender).toEqual([expect.stringContaining("never replay interrupted input"), expect.stringContaining("Blender ignores other input")]);
  expect(blender.join(" ")).not.toContain("follows the person's attention");
  expect(computerResultHints("computer_open", { app_id: "com.apple.TextEdit" }, '{"ok":true}')).toHaveLength(1);
});

test("a refused step with a hint is still read as refused, and a multi-line result keeps its lines", () => {
  const refused = withComputerHints('{"ok":false,"code":"text_edit_not_active"}', ["Select the Type tool."]);
  expect(JSON.parse(refused)).toEqual({ ok: false, code: "text_edit_not_active", hints: ["Select the Type tool."] });
  expect(withComputerHints('{"ok":true}', [])).toBe('{"ok":true}');
  expect(withComputerHints('{"a":1}\n{"b":2}', ["Check the result."])).toBe('{"a":1}\n{"b":2}\nHint: Check the result.');
});

test("scroll direction, copying between apps and own-interface apps are still explained", async () => {
  const plugin = await server();
  const act = JSON.stringify(z.toJSONSchema(z.object(plugin.tool.computer_act.args)));
  expect(act).toContain("Positive scrolls up.");
  expect(act).toContain("Positive scrolls left.");
  expect(plugin.tool.computer_act.description).toContain("command+c or command+x in one app and command+v in the other");
  if (process.platform !== "win32") expect(plugin.tool.computer_script?.description).toContain("work in the interface with computer_open unless the person asks for a script");
});
