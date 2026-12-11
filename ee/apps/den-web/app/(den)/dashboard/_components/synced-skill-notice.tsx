"use client";

import { ExternalLink, Lock } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";

function githubRepositoryUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "github.com" && url.pathname.split("/").filter(Boolean).length === 2 ? url.toString() : null;
  } catch {
    return null;
  }
}

export function SyncedSkillNotice({ path, repositoryUrl }: { path: string | null; repositoryUrl?: string | null }) {
  const repository = githubRepositoryUrl(repositoryUrl);
  const repositoryName = repository ? new URL(repository).pathname.slice(1) : null;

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
            Read only in OpenWork. Synced from <span className="break-words font-medium">{repositoryName ?? "a connected repository"}</span>
            {path ? <> at <code className="font-mono text-xs [overflow-wrap:anywhere]">{path}</code></> : null}
          </>
        )}
        action={repository ? (
          <DenButton variant="secondary" size="sm" icon={ExternalLink} href={repository} target="_blank" rel="noreferrer">
            Open repository
          </DenButton>
        ) : null}
      />
    </div>
  );
}
