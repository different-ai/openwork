import type { ComposerSessionState } from "../composer-state-store";

export type WithdrawnFollowUp = { id: string; text: string };

export function composerWithWithdrawnFollowUps(
  current: ComposerSessionState,
  withdrawn: readonly WithdrawnFollowUp[],
  sent: ReadonlyMap<string, ComposerSessionState>,
): ComposerSessionState {
  const restored = withdrawn.map((item) => sent.get(item.id) ?? null);
  return {
    ...current,
    draft: [current.draft, ...withdrawn.map((item, index) => restored[index]?.draft ?? item.text)]
      .filter((text) => text.trim().length > 0).join("\n\n"),
    attachments: [...current.attachments, ...restored.flatMap((composer) => composer?.attachments ?? [])],
    mentions: Object.assign({}, current.mentions, ...restored.map((composer) => composer?.mentions ?? {})),
    pasteParts: [...current.pasteParts, ...restored.flatMap((composer) => composer?.pasteParts ?? [])],
  };
}
