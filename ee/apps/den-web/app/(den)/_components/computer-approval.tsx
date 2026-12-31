"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { requestJson } from "../_lib/den-flow";
import { useDenFlow } from "../_providers/den-flow-provider";
import { AuthPanel } from "./auth-panel";
import { SetupFrame } from "./setup-frame";
import { SetupCode, SetupErrorLine, SetupFacts, SetupLine, SetupPanelBody, SetupQuietButton, SetupSkeletonRows, SetupStatus } from "./setup-frame-parts";
import { DenCheckbox } from "./ui/checkbox";

const choicesSchema = z.object({
  organizationId: z.string(), enabled: z.boolean(), cloud: z.boolean(),
  devices: z.array(z.object({ id: z.string(), label: z.string() })),
});
type Choices = z.infer<typeof choicesSchema>;
type Request = {
  challenge: string; label: string; platform: string; temporary: boolean; sandbox: boolean; from: string[];
};

export function ComputerApproval({ request }: { request: Request }) {
  const { sessionHydrated, user } = useDenFlow();
  const [choices, setChoices] = useState<Choices>();
  const [selection, setSelection] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<"approved" | "cancelled">();
  const { from, ...details } = request;
  useEffect(() => {
    if (!user) return;
    let current = true;
    void requestJson("/v1/computer-terminals/registrations").then(({ payload }) => {
      if (!current) return;
      const data = choicesSchema.parse(payload);
      const selected = from.flatMap(name => {
        if (name === "all" || name === "cloud") return [name];
        const matches = data.devices.filter(d => d.id === name || d.label.toLowerCase() === name.toLowerCase());
        if (matches.length !== 1 || !matches[0]) throw new Error("Choose a unique computer.");
        return [matches[0].id];
      });
      setChoices(data);
      setSelection(selected);
    }).catch(() => {
      if (current) setError("Check the organization and computer names. For duplicate names, use the computer ID.");
    });
    return () => { current = false; };
  }, [user, from]);

  async function approve() {
    if (!choices || busy) return;
    setBusy(true);
    try {
      const { response } = await requestJson("/v1/computer-terminals/approve", {
        method: "POST", headers: { "Content-Type": "application/json", "x-openwork-org-id": choices.organizationId },
        body: JSON.stringify({ ...details, sources: selection }),
      });
      if (response.ok) setDone("approved");
      else setError("Approval failed. Check your computer permissions or start enrollment again.");
    } catch { setError("Couldn’t confirm approval. Check the terminal before trying again."); }
    finally { setBusy(false); }
  }

  const all = selection.includes("all");
  const options = [
    { id: "all", label: "All my current and future computers, including Cloud chats" },
    { id: "cloud", label: "Cloud chats" },
    ...(choices?.devices ?? []),
  ];
  return (
    <SetupFrame title={user && !done ? `Enroll ${request.label}?` : "Enroll a computer"} description="" compactHeader single>
      {done ? <SetupStatus title={done === "approved" ? "Enrollment approved" : "Enrollment cancelled"}
        line={done === "approved" ? "Return to the terminal to finish connecting." : "You can close this tab."} />
        : !sessionHydrated ? <SetupSkeletonRows />
        : !user ? <AuthPanel bare emailFirstFlow socialFirst socialProviders={["google"]} emailStepContent={{ title: "Sign in to OpenWork" }} />
        : <SetupPanelBody gap="md">
          <SetupFacts rows={[
            { label: "Account", value: user.email },
            { label: "Code", value: <SetupCode code={request.challenge.slice(0, 8).toUpperCase()} /> },
            { label: "Duration", value: request.temporary ? "Until the command stops" : "Until you unenroll" },
          ]} />
          <SetupLine>Only approve if the code matches your terminal.</SetupLine>
          {choices && !choices.enabled ? <SetupLine>Your administrator needs to enable computer terminals.</SetupLine>
            : choices ? <fieldset className="flex flex-col gap-3">
              <legend className="den-label mb-2">Who can use this computer?</legend>
              <div className="max-h-56 overflow-y-auto">
                {options.map(({ id, label }) => <label key={id} className="flex items-center gap-3 py-2 text-sm">
                  <DenCheckbox checked={all || selection.includes(id)}
                    disabled={busy || (id !== "all" && all) || ((id === "cloud" || id === "all") && !choices.cloud)}
                    onCheckedChange={checked => setSelection(previous => checked
                      ? id === "all" ? ["all"] : [...previous, id] : previous.filter(item => item !== id))} />
                  <span>{label}{options.filter(option => option.label === label).length > 1 ? ` · ${id.slice(-4)}` : ""}</span>
                </label>)}
              </div>
              {!choices.cloud && <SetupLine>Your administrator needs to enable Cloud chats.</SetupLine>}
            </fieldset> : !error && <SetupSkeletonRows />}
          {selection.length > 0 && <SetupLine>{request.sandbox || !selection.some(id => id !== "cloud")
            ? "Chats run in an isolated sandbox."
            : "Desktop chats can run commands as your local user, including reading and changing files. Cloud chats run in a sandbox."}</SetupLine>}
          {error && <SetupErrorLine>{error}</SetupErrorLine>}
          <button type="button" className="den-button-primary w-full" onClick={approve}
            disabled={busy || !choices?.enabled || !selection.length || (!choices.cloud && (all || selection.includes("cloud")))}>Approve enrollment</button>
          <SetupQuietButton disabled={busy} onClick={() => setDone("cancelled")}>Cancel</SetupQuietButton>
        </SetupPanelBody>}
    </SetupFrame>
  );
}
