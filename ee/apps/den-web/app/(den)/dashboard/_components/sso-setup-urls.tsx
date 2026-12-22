import { Copy } from "lucide-react";
import { DenButton } from "../../_components/ui/button";
import type { DenOrgSsoConnection } from "../../_lib/den-org";

type SetupConnection = Pick<DenOrgSsoConnection, "kind" | "signInUrl" | "redirectUrl" | "acsUrl" | "metadataUrl">;

export function SsoSetupUrls({ connection, copiedKey, onCopy }: {
  connection: SetupConnection;
  copiedKey: string | null;
  onCopy: (value: string, key: string) => void;
}) {
  const rows = [
    { key: "signin", label: "Sign-in URL", value: connection.signInUrl },
    ...(connection.kind === "saml" ? [
      { key: "acs", label: "ACS URL", value: connection.acsUrl },
      { key: "metadata", label: "Metadata URL", value: connection.metadataUrl },
    ] : [{ key: "redirect", label: "Redirect URL", value: connection.redirectUrl }]),
  ];
  return (
    <div data-testid="sso-provider-setup" className="space-y-4">
      {rows.map(({ key, label, value }) => (
        <div key={key} className="rounded-[20px] border border-gray-200 bg-gray-50 p-4">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-[13px] font-semibold uppercase tracking-[0.12em] text-gray-500">{label}</p>
            <DenButton variant="secondary" icon={Copy} onClick={() => value && onCopy(value, key)} disabled={!value}>{copiedKey === key ? "Copied" : "Copy"}</DenButton>
          </div>
          <code className="block break-all text-[13px] leading-6 text-gray-700">{value ?? "Not applicable"}</code>
        </div>
      ))}
    </div>
  );
}
