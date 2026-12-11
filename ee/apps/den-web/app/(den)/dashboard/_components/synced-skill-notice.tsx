"use client";

import { ExternalLink, Lock } from "lucide-react";
import { DenButton } from "../../_components/ui/button";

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
    <section
      data-testid="synced-skill-notice"
      className="flex flex-col gap-3 rounded-2xl border border-gray-200 bg-gray-50 px-5 py-4 md:flex-row md:items-start md:justify-between"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-gray-500 ring-1 ring-gray-200">
          <Lock className="size-4" strokeWidth={1.8} />
        </span>
        <div className="min-w-0 text-[13px] leading-5 text-gray-600">
          <p className="font-semibold text-gray-950">Synced from GitHub, read-only</p>
          <p className="mt-0.5">
            This skill comes from {repositoryName ? <span className="font-medium text-gray-900">{repositoryName}</span> : "a connected repository"}
            {path ? <> at <span className="break-all font-mono text-[12px] text-gray-800">{path}</span></> : null}.
            {" "}To change it, edit it in the repository. The next sync brings the change to everyone who uses this plugin.
          </p>
          <p className="mt-2 text-[12px] text-gray-500">
            Need a version of your own? Download the .zip and upload it as a new skill. That copy stops getting updates from the repository, so changing the repository is the better path.
          </p>
        </div>
      </div>
      {repository ? (
        <DenButton icon={ExternalLink} href={repository} target="_blank" rel="noreferrer" className="shrink-0">
          Open repository
        </DenButton>
      ) : null}
    </section>
  );
}
