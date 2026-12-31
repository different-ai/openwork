import { DeviceApprovalScreen } from "../_components/device-approval-screen";
import { ComputerApproval } from "../_components/computer-approval";

function firstParamValue(value: string | string[] | undefined): string {
  return typeof value === "string"
    ? value.trim()
    : Array.isArray(value)
      ? (value[0]?.trim() ?? "")
      : "";
}

export default async function DevicePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const challenge = firstParamValue(params.enroll);
  if (/^[0-9a-f]{64}$/.test(challenge)) {
    const from = params.allow;
    return <ComputerApproval request={{
      challenge, label: firstParamValue(params.name), platform: firstParamValue(params.platform),
      sandbox: params.sandbox === "1", temporary: params.temporary === "1",
      from: Array.isArray(from) ? from : from ? [from] : [],
    }} />;
  }
  return (
    <DeviceApprovalScreen
      initialUserCode={firstParamValue(params.user_code)}
      returnTo={firstParamValue(params.return_to)}
    />
  );
}
