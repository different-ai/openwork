import type { QueryClient } from "@tanstack/react-query";
import type { BillingInvoicesResponse } from "@openwork/types/den/billing-invoices";
import { dashboardHost } from "../../_lib/dashboard-host";

type InvoicePage = Pick<BillingInvoicesResponse, "invoices" | "nextCursor">;
type InvoiceRequest = Promise<InvoicePage | null>;
const pendingInvoices = new WeakMap<QueryClient, Map<string | null, InvoiceRequest>>();

function billingKey() {
  const host = dashboardHost();
  return host ? ["den", "organization-settings", host.scopeKey, "billing"] : null;
}

export function forgetBilling(client: QueryClient) {
  const queryKey = billingKey();
  if (queryKey) client.removeQueries({ queryKey, exact: true });
}

export function readBillingSummary<T>(
  client: QueryClient,
  reason: "mount" | "refresh",
  load: (signal?: AbortSignal) => Promise<T>,
) {
  const queryKey = billingKey();
  if (!queryKey) return load();
  if (reason === "refresh") forgetBilling(client);
  return client.fetchQuery({
    queryKey,
    queryFn: ({ signal }) => load(signal),
    retry: false,
    staleTime: 15_000,
    gcTime: 60_000,
  });
}

export function readInvoicePage(client: QueryClient, cursor: string | null, load: () => InvoiceRequest) {
  if (!dashboardHost()) return load();
  let pages = pendingInvoices.get(client);
  if (!pages) {
    pages = new Map();
    pendingInvoices.set(client, pages);
  }
  const pending = pages.get(cursor);
  if (pending) return pending;
  const request = load().finally(() => pages.delete(cursor));
  pages.set(cursor, request);
  return request;
}
