"use client";

import { Lock } from "lucide-react";
import { DenNotice } from "../../_components/ui/notice";

export function SyncedSkillNotice({ path }: { path: string | null }) {
  return (
    <div data-testid="synced-skill-notice">
      <DenNotice
        tone="neutral"
        presentation="inline"
        icon={Lock}
        live={false}
        className="min-h-10 px-0! [&>svg]:self-start [&>svg]:stroke-[1.5]"
        message={(
          <>
            Read only in OpenWork. Synced from a connected repository
            {path ? <> at <code className="font-mono text-xs [overflow-wrap:anywhere]">{path}</code></> : null}
          </>
        )}
      />
    </div>
  );
}
