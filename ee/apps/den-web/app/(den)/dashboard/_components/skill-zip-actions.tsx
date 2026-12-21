"use client";

import { Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { isAppDashboard } from "../../_lib/dashboard-host";
import { getRequestError, requestJson, requestResponse } from "../../_lib/den-flow";
import { getPluginRoute } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";

const SKILL_ZIP_TIMEOUT_MS = 120_000;
const SKILL_ZIP_TOO_LARGE_MESSAGE = "That archive is too large. A skill archive can be at most 40 MB, with up to 30 MB of supporting files.";

export function skillZipTicketFrom(payload: unknown, urlField: "uploadUrl" | "downloadUrl"): { ticket: string; url: string } | null {
  if (typeof payload !== "object" || payload === null || !("ticket" in payload)) return null;
  const { ticket } = payload;
  const url: unknown = Reflect.get(payload, urlField);
  if (typeof ticket !== "string" || !ticket || typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  return { ticket, url };
}

export async function sendSkillZip(form: FormData) {
  const viaSession = () => requestJson("/v1/plugins/skill-zip", { method: "POST", body: form }, SKILL_ZIP_TIMEOUT_MS);
  if (isAppDashboard()) return viaSession();
  const issued = await requestJson("/v1/plugins/skill-zip/upload-ticket", { method: "POST" });
  if (!issued.response.ok && issued.response.status !== 404) return issued;
  const direct = issued.response.ok ? skillZipTicketFrom(issued.payload, "uploadUrl") : null;
  if (!direct) return viaSession();
  try {
    return await requestJson(direct.url, {
      method: "POST",
      body: form,
      credentials: "omit",
      headers: { Authorization: `Bearer ${direct.ticket}` },
    }, SKILL_ZIP_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof TypeError) return viaSession();
    throw error;
  }
}

export function SkillZipUploadButton() {
  const router = useRouter();
  const { orgSlug, runReauthableAction } = useOrgDashboard();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const created: { pluginId: string | null } = { pluginId: null };
      await runReauthableAction("import-skill-zip", async () => {
        const result = await sendSkillZip(form);
        if (result.response.status === 413) throw new Error(SKILL_ZIP_TOO_LARGE_MESSAGE);
        if (!result.response.ok) throw getRequestError(result.payload, result.response, "That archive could not be imported.");
        const item = (result.payload as { item?: { id?: unknown } } | null)?.item;
        created.pluginId = typeof item?.id === "string" ? item.id : null;
      });
      if (created.pluginId) router.push(getPluginRoute(orgSlug, created.pluginId));
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "That archive could not be imported.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
        className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-200 bg-white px-3 text-[13px] font-medium text-gray-700 transition hover:bg-gray-50 disabled:opacity-60"
      >
        <Upload size={14} />
        {busy ? "Uploading..." : "Upload skill .zip"}
      </button>
      {error ? <p role="alert" className="max-w-[320px] text-right text-[12px] text-red-700">{error}</p> : null}
    </div>
  );
}

export async function fetchSkillZip(configObjectId: string): Promise<Response> {
  const path = `/v1/config-objects/${encodeURIComponent(configObjectId)}/skill-zip`;
  const viaSession = () => requestResponse(path, { headers: { Accept: "application/zip" } }, SKILL_ZIP_TIMEOUT_MS);
  if (isAppDashboard()) return viaSession();
  const issued = await requestJson(`${path}/download-ticket`, { method: "POST" });
  if (!issued.response.ok && issued.response.status !== 404) return issued.response;
  const direct = issued.response.ok ? skillZipTicketFrom(issued.payload, "downloadUrl") : null;
  if (!direct) return viaSession();
  try {
    return await requestResponse(direct.url, {
      credentials: "omit",
      headers: { Accept: "application/zip", Authorization: `Bearer ${direct.ticket}` },
    }, SKILL_ZIP_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof TypeError) return viaSession();
    throw error;
  }
}

export async function downloadSkillZip(configObjectId: string): Promise<void> {
  const response = await fetchSkillZip(configObjectId);
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw getRequestError(payload, response, "The skill could not be downloaded.");
  }
  const fileName = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "skill.zip";
  const url = URL.createObjectURL(await response.blob());
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}
