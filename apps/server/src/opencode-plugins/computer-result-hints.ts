export const COMPUTER_FOCUS_RECOVERY = "The person's own clicks and typing only pause a step until they are idle. After person_paused_step, person_busy, focus_lost, outside_window or menu_needs_focus, inspect the current state; never replay interrupted input. Limit recovery to at most two fresh observations and a safe background route. If still blocked, stop foreground attempts, explain what completed and what remains, and ask through the question tool for one specific handoff, such as a single click, before continuing. Never use System Events keystrokes to bypass a focus failure.";

const FOCUS_FAILURES = ["person_paused_step", "person_busy", "focus_lost", "outside_window", "menu_needs_focus"];

const OUTPUT_HINTS: ReadonlyArray<readonly [string, string]> = [
  ["value_not_applied", "A set_value step left the control unchanged: use enter_value on the same ref instead."],
  ["raw_input_unverified", "Input went to whatever had the keyboard and did not read back: check the result with computer_zoom on that area."],
  ["text_edit_not_active", "Canvas text: select the Type tool, double_click the text, key command+a, type, then commit with the app's commit control or command+enter."],
  ["focus_required", "When the observation lists nothing that has the keyboard, add target focused to type, key or enter_value to send to whatever has it."],
  ["copy_unconfirmed", "Nothing was selected to copy: select the content in the source app first."],
  ["\"pasted\"", "A paste uses only what you copied in this chat, never the person's clipboard, and you never see its contents: check the result in the observation. To carry on with a file saved in another app, open it with computer_open and file instead."],
];

const OPENED_HINT = "Arrange windows side by side only for a two-app task or when the person asks. Take over and Stop interrupt input: observe again after Continue and never replay interrupted input.";

const APP_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/blender/i, "Blender ignores other input: use input real, move the pointer over the viewport or panel before its own shortcuts (shift+a, g, r, s, tab, control or option chords), double_click a number field to type into it, and drag to orbit or move."],
];

function appId(args: unknown): string {
  return typeof args === "object" && args !== null && "app_id" in args && typeof args.app_id === "string" ? args.app_id : "";
}

export function computerResultHints(name: string, args: unknown, output: string): string[] {
  const hints = OUTPUT_HINTS.flatMap(([code, hint]) => output.includes(code) ? [hint] : []);
  if (FOCUS_FAILURES.some(code => output.includes(code))) hints.push(COMPUTER_FOCUS_RECOVERY);
  if (name === "computer_open") {
    hints.push(OPENED_HINT);
    const app = appId(args);
    for (const [pattern, hint] of APP_HINTS) if (pattern.test(app)) hints.push(hint);
  }
  return hints;
}

export function withComputerHints(output: string, hints: readonly string[]): string {
  if (hints.length === 0) return output;
  const parsed = parseObject(output);
  return parsed ? JSON.stringify({ ...parsed, hints }) : `${output}\n${hints.map(hint => `Hint: ${hint}`).join("\n")}`;
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : null;
  } catch {
    return null;
  }
}
