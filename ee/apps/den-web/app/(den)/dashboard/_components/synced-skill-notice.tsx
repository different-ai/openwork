"use client";

import { ExternalLink, Lock } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import type { DenSkill } from "./skill-data";

export function SyncedSkillNotice({ source }: { source: NonNullable<DenSkill["syncedSource"]> }) {
  const { current, path } = source;
  return (
    <div data-testid="synced-skill-notice">
      <DenNotice
        tone="neutral"
        presentation="inline"
        icon={Lock}
        live={false}
        className="min-h-10 px-0! [&>svg]:self-start [&>svg]:stroke-[1.5]"
        message={current ? (
          <>Read only in OpenWork. Managed in <span className="font-medium [overflow-wrap:anywhere]">{current.repository}</span></>
        ) : (
          <>
            Read only in OpenWork. Synced from a connected repository
            {path ? <> at <code className="font-mono text-xs [overflow-wrap:anywhere]">{path}</code></> : null}
          </>
        )}
        action={current ? (
          <DenButton variant="secondary" size="sm" icon={ExternalLink} href={current.href} target="_blank" rel="noreferrer">
            {current.actionLabel}
          </DenButton>
        ) : null}
      />
    </div>
  );
}
