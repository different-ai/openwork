import { z } from "zod";
import { DashboardQueryClientProvider } from "../dashboard/_providers/query-client-provider";
import { GuestApp } from "./guest-app";

export const metadata = { title: "App invitation", referrer: "no-referrer", robots: { index: false, follow: false } };

export default async function SharedAppPage({ searchParams }: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const id = z.uuidv4().safeParse((await searchParams).id);
  return <DashboardQueryClientProvider>
    <GuestApp id={id.success ? id.data : null} />
  </DashboardQueryClientProvider>;
}
