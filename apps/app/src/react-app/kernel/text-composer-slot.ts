import type { QuestionInfo } from "@opencode-ai/sdk/v2/client";
import type { ConversationReference } from "@openwork/types/conversation-references";
import type { MemberSession, MemberSessionListResponse } from "@openwork/types/den/remote-sessions";
import { createContext, type ComponentType, type ReactNode } from "react";

export type ComposerQuestion = {
  questions: QuestionInfo[];
  busy: boolean;
  requestId: string;
  onReply: (answers: string[][]) => unknown;
  onDismiss?: () => void;
  collapsible?: boolean;
  shortcutActive?: boolean;
};

export type TextComposerConversationMentions = {
  enabled: boolean;
  sessions: readonly MemberSession[];
  data: MemberSessionListResponse | undefined;
  loading: boolean;
  error: boolean;
  onOpenChange?: (open: boolean) => void;
  onRetry: () => void;
  references: readonly ConversationReference[];
  onAddReference: (reference: ConversationReference) => void;
  onRemoveReference: (key: string) => void;
};

export type TextComposerProps = {
  images?: {
    items: readonly { id: string; name: string; url: string }[];
    busy: boolean;
    error?: string;
    onAdd: (files: File[]) => void;
    onRemove: (id: string) => void;
  };
  scope?: string;
  tools?: {
    loading: boolean;
    skills: readonly { title: string; description: string; granted: boolean }[];
    connections: readonly { name: string; blocked: boolean; lockedByOrganization: boolean }[];
    onManage: (section: "skills" | "connectors") => void;
  };
  label: string;
  draft: string;
  focusRequest?: number;
  onDraftChange: (draft: string) => void;
  onSend: () => void | Promise<void>;
  disabled: boolean;
  sending: boolean;
  question?: ComposerQuestion;
  topAccessory?: ReactNode;
  status?: string;
  sendLabel: string;
  onStop?: () => void | Promise<void>;
  conversationMentions?: TextComposerConversationMentions;
};

export const TextComposerSlot = createContext<ComponentType<TextComposerProps> | null>(null);
