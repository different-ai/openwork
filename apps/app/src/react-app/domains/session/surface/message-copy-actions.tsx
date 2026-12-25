/** @jsxImportSource react */
import { useCallback, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MessageAction } from "@/components/ui/message";
import type { MenuAction } from "@/components/ui/action-menu-model";
import type { PortableReplyCopyAdapter } from "@/components/chat/message-list-provider";
import { copyAssistantProseSelection } from "./assistant-prose-clipboard";
import { copyMessage, type MessageCopyRequest } from "./message-clipboard";
import { t } from "@/i18n";

export function messageCopyActions(request: MessageCopyRequest, onPortableCopy?: () => void): MenuAction[] {
  if (!request.markdown) return [];
  return [{
    type: "item",
    id: "copy",
    label: t("config.copy"),
    icon: <Copy className="size-4" />,
    onSelect: async () => {
      if (request.enabled) await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      if (await copyMessage(request) === "rich") onPortableCopy?.();
    },
  }];
}

export function MessageCopyButton({ request, onPortableCopy }: { request: MessageCopyRequest; onPortableCopy?: () => void }) {
  const [copied, setCopied] = useState(false);
  const onCopy = useCallback(async () => {
    if (!request.markdown) return;
    try {
      const format = await copyMessage(request);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      if (format === "rich") onPortableCopy?.();
    } catch {
    }
  }, [request, onPortableCopy]);
  if (!request.markdown) return null;
  return (
    <MessageAction tooltip={copied ? t("common.copied") : t("config.copy")}>
      <Button variant="ghost" size="icon" aria-label={t("common.copy_message")} onClick={() => void onCopy()}>
        {copied ? <Check /> : <Copy />}
      </Button>
    </MessageAction>
  );
}

export function createPortableReplyCopyAdapter(options: {
  enabled: boolean;
  onPortableCopy?: () => void;
}): PortableReplyCopyAdapter {
  return {
    enabled: options.enabled,
    copySelection: (event, root, grouped, proseGroups) => copyAssistantProseSelection(event, root, options.enabled, grouped, proseGroups),
    menuActions: (request) => messageCopyActions(request, options.onPortableCopy),
    renderCopyButton: (request) => <MessageCopyButton request={request} onPortableCopy={options.onPortableCopy} />,
    onPortableCopy: options.onPortableCopy,
  };
}
