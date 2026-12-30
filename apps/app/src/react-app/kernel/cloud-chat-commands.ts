export const cloudChatCommands = [
  {
    name: "init",
    description: "Set up AGENTS.md on the selected computer",
    instruction: "Guide the user through setting up AGENTS.md in the selected project. Inspect the project and any existing guidance first. Preserve existing instructions and confirm the changes with the user before writing.",
  },
  {
    name: "review",
    description: "Review changes on the selected computer",
    instruction: "Review the specified commit, branch or pull request, defaulting to uncommitted changes in the selected project. Read the diff and relevant surrounding code. Report concrete issues with file and line references. Do not change files.",
  },
] as const;
