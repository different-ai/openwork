import type { ReactNode } from "react";
import type { ComputerRequest } from "@openwork/types/desktop-ipc";

import type { Dial, LayerRef, MemberDial, OfferScope, Outcome, Secret, TraceStep, Use } from "../model";

export type SecretUseCardProps = {
  use: Use;
  outcome: Outcome;
  computer?: string;
  onAnswer?: (answer: OfferScope | "deny") => void;
  plan?: Use[];
  notice?: { tone: "neutral" | "warning"; text: ReactNode };
  rows?: ReactNode;
  onceOnly?: { reason: string };
  ready?: boolean;
};

export type UseReceiptProps = {
  use: Use;
  state: "used" | "approved" | "blocked" | "waiting" | "declined";
  by: LayerRef;
  scope?: OfferScope;
  time?: string;
  action?: { label: string; onClick?: () => void };
};

export type WhyStackProps = {
  trace: TraceStep[];
  variant?: "popover" | "inline";
  triggerLabel?: string;
};

export type ChatFrameProps = {
  children: ReactNode;
  dock?: ReactNode;
  pills?: ReactNode;
  working?: boolean;
  height?: number;
  className?: string;
};
export type UserTurnProps = { children: ReactNode };
export type AgentTurnProps = { children: ReactNode };
export type StepProps = { icon?: "terminal" | "globe" | "key" | "file" | "dot"; label: ReactNode; meta?: ReactNode; running?: boolean };

export type ChatSecretsPillProps = {
  items: Array<{ secret: Secret; scope: OfferScope; by: LayerRef; uses: number; where: string }>;
  onStop?: (secretId: string) => void;
  handsOff?: boolean;
  onHandsOffChange?: (next: boolean) => void;
  handsOffLocked?: { by: LayerRef; reason: string };
  defaultOpen?: boolean;
};

export type SettingsFrameProps = { children: ReactNode; className?: string };
export type GroupProps = { title: string; count?: string; footnote?: ReactNode; children: ReactNode };
export type OrganizationSetProps = { children?: ReactNode };
export type AskDialProps = {
  value: MemberDial;
  onChange?: (value: MemberDial) => void;
  bound: Dial;
  boundBy?: LayerRef;
  "aria-label": string;
};

export type TodayCardProps = { request: ComputerRequest };
export type TodayRequestName = "firstRun" | "secondRun" | "thirdRun" | "requestSite" | "fillPage" | "paste" | "manyValues" | "unlock" | "seal" | "hidden" | "orgAsk";
