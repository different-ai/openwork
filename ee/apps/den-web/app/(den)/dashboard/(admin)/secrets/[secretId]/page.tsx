import { AdminSecretDetailScreen } from "../../../_components/secrets/screen";

export default async function OrgSecretDetailPage({
  params,
}: {
  params: Promise<{ secretId: string }>;
}) {
  const { secretId } = await params;
  return <AdminSecretDetailScreen secretId={decodeURIComponent(secretId)} />;
}
