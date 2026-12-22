import assert from "node:assert/strict";
import { test } from "node:test";
import { server } from "../src/opencode-plugins/openwork-computer-use.js";
import { computerResultHints, withComputerHints } from "../src/opencode-plugins/computer-result-hints.js";

test("the real computer tools bound recovery without fighting the person's input", async () => {
  const plugin = await server();
  const description = plugin.tool.computer_open.description;
  assert.ok(!description.includes("never a reason to stop or ask them"));
  assert.ok(description.includes("at most two fresh observations"));
  assert.ok(description.includes("never replay interrupted input"));
  assert.ok(description.includes("one specific handoff"));
  assert.ok(description.includes("On a Mac, work in the background"));
  assert.ok(description.includes("only pause a step until they are idle"));
  assert.ok(plugin.tool.computer_act.description.includes("Try up to three routes only for other failures"));
  if (plugin.tool.computer_script) {
    assert.ok(plugin.tool.computer_script.description.includes("Never use System Events keystrokes to bypass"));
  }
});

for (const code of ["person_paused_step", "person_busy", "focus_lost", "outside_window", "menu_needs_focus"]) {
  test(`${code} returns bounded recovery guidance without changing the failure`, () => {
    const output = JSON.stringify({ ok: false, code });
    const hints = computerResultHints("computer_act", {}, output);
    assert.equal(hints.length, 1);
    assert.ok(hints[0].includes("at most two fresh observations"));
    assert.ok(hints[0].includes("never replay interrupted input"));
    assert.ok(hints[0].includes("one specific handoff"));
    assert.equal(JSON.parse(withComputerHints(output, hints)).code, code);
    assert.equal(JSON.parse(withComputerHints(output, hints)).ok, false);
  });
}

test("several focus failures return one recovery hint and normal input is unchanged", () => {
  const hints = computerResultHints("computer_act", {}, '{"steps":[{"path":"focus_lost"},{"path":"outside_window"}]}');
  assert.equal(hints.length, 1);
  assert.deepEqual(computerResultHints("computer_act", {}, '{"steps":[{"path":"pressed"}]}'), []);
});
