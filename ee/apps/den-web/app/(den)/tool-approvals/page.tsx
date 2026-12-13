import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid";
import type { Metadata } from "next";
import { ToolApprovalScreen } from "./tool-approval-screen";

export const metadata: Metadata = {
  title: "Review tool request",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function ToolApprovalsPage({ searchParams }: {
  searchParams: Promise<{ org?: string | string[]; id?: string | string[] }>;
}) {
  const { org, id } = await searchParams;
  const target = isDenTypeId("organization", org) && isDenTypeId("toolApproval", id)
    ? { orgId: normalizeDenTypeId("organization", org), approvalId: normalizeDenTypeId("toolApproval", id) }
    : null;
  return <ToolApprovalScreen target={target} />;
}
