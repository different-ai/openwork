import { defineCase, type CaseDef } from "../case";
import { Preview as chatFrame } from "./chat-frame";
import { Preview as chatSecretsPill } from "./chat-secrets-pill";
import { Preview as secretUseCard } from "./secret-use-card";
import { Preview as settingsKit } from "./settings-kit";
import { Preview as today } from "./today";
import { Preview as useReceipt } from "./use-receipt";
import { Preview as whyStack } from "./why-stack";

const kit = (id: string, title: string, summary: string, Component: CaseDef["Component"]) => defineCase({ id: `kit-${id}`, group: "Components", title, summary, built: true, Component });

export const KIT: CaseDef[] = [
  kit("secret-use-card", "The card", "The proposed consent card, in every state.", secretUseCard),
  kit("use-receipt", "The receipt", "One line in the transcript for a use that showed no card.", useReceipt),
  kit("why-stack", "The layer stack", "Every layer in order, and which one decided.", whyStack),
  kit("chat-secrets-pill", "The composer pill", "The secrets this chat may use, and the hands-off switch.", chatSecretsPill),
  kit("chat-frame", "The chat frame", "A chat at real size, to stage a case in.", chatFrame),
  kit("settings-kit", "Settings rows", "Settings rows, the organization lock and the member's dial.", settingsKit),
  kit("today", "Today's card", "The real card that ships today, with fixture requests.", today),
];
