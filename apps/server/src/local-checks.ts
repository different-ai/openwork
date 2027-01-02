const packageTask = /^(?:pnpm|npm|yarn|bun)\s+(?:(?:--filter|--dir|-C)\s+\S+\s+)*(?:(?:run|exec)\s+)?/;
const buildOrTest = /^(?:build|check|typecheck|test)(?=[:\s]|$)/;
const tools = /^(?:vitest\s+run|playwright\s+test|pytest|tsc|(?:cargo|swift|go)\s+(?:test|build|check)|bun\s+test)(?=\s|$)/;
const nodeCheck = /^node\s+(?:--test|(?:\.\/)?(?:scripts\/check|\.github\/scripts\/typecheck-shipped)\.mjs)(?=\s|$)/;
const push = /^git\s+(?:-[Cc]\s+\S+\s+)*push(?=\s|$)/;

export function localCheck(input: unknown): boolean {
  if (!input || typeof input !== "object" || !("command" in input) || typeof input.command !== "string") return false;
  if ("session" in input && input.session) return false;
  if (/\s--watch(?:[=\s]|$)/.test(input.command)) return false;
  return input.command.split(/[;&|\n]/).some(part => {
    const command = part.trim().replace(/^(?:\w+=\S+\s+)+/, "");
    const task = command.replace(packageTask, "");
    return (task !== command && buildOrTest.test(task)) || tools.test(task) || nodeCheck.test(task) || push.test(task);
  });
}
