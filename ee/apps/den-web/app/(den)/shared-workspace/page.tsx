import { z } from "zod";
import { DashboardQueryClientProvider } from "../dashboard/_providers/query-client-provider";
import { GuestWorkspace } from "./guest-workspace";

export const metadata = { title: "Shared with you", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function SharedWorkspacePage({ searchParams }: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const id = z.uuidv4().safeParse((await searchParams).id);
  return <DashboardQueryClientProvider>
    <GuestWorkspace id={id.success ? id.data : null} />
  </DashboardQueryClientProvider>;
}
