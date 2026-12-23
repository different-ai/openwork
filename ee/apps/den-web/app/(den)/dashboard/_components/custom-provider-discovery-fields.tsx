import {
  DEFAULT_CUSTOM_DISCOVERY_SOURCE, gatewayCustomDiscoverySourceSchema, type GatewayCustomDiscoverySource,
} from "@openwork/types/den/gateway-custom-providers";
import { DenInput } from "../../_components/ui/input";

type Props = {
  value: GatewayCustomDiscoverySource | null;
  onChange: (value: GatewayCustomDiscoverySource | null) => void;
  disabled?: boolean;
};

export function CustomProviderDiscoveryFields({ value, onChange, disabled }: Props) {
  const fields = value ?? DEFAULT_CUSTOM_DISCOVERY_SOURCE;
  const parsed = gatewayCustomDiscoverySourceSchema.safeParse(fields);
  function change(field: keyof GatewayCustomDiscoverySource, text: string) {
    const next = { ...fields, [field]: text };
    const defaults = DEFAULT_CUSTOM_DISCOVERY_SOURCE;
    onChange(next.endpoint === defaults.endpoint && next.listPath === defaults.listPath && next.idPath === defaults.idPath ? null : next);
  }
  return (
    <details className="mt-3 text-[12px] text-gray-700">
      <summary className="cursor-pointer font-medium">Model discovery settings</summary>
      <fieldset disabled={disabled} className="mt-2 grid gap-2">
        <label>Model list URL
          <DenInput value={fields.endpoint} onChange={(e) => change("endpoint", e.target.value)} placeholder="/catalog/models" autoComplete="off" data-testid="custom-discovery-url" />
        </label>
        <p>Leave blank for automatic discovery. Use a full URL or a path starting with /. A catalog on a different origin must be public.</p>
        <label>Model list field
          <DenInput value={fields.listPath} onChange={(e) => change("listPath", e.target.value)} placeholder="data" data-testid="custom-discovery-list-field" />
        </label>
        <label>Model ID field within each item
          <DenInput value={fields.idPath} onChange={(e) => change("idPath", e.target.value)} placeholder="id" data-testid="custom-discovery-id-field" />
        </label>
        <p>Use dots for nested fields, such as <code>catalog.items</code>. Use <code>$</code> for a top-level array or for items that are strings.</p>
        {!parsed.success ? <p role="alert" className="text-red-700">{parsed.error.issues[0]?.message}</p> : null}
      </fieldset>
    </details>
  );
}
