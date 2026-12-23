import { parseAndValidateFlightRouterState } from "next/dist/server/app-render/parse-and-validate-flight-router-state";
import { NextResponse } from "next/server";
import type { NextRequest, ProxyConfig } from "next/server";

const POSTHOG_PROXY_PATH = "/ow";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/_next" || pathname.startsWith("/_next/")) {
    return NextResponse.next();
  }

  if (pathname === POSTHOG_PROXY_PATH || pathname.startsWith(`${POSTHOG_PROXY_PATH}/`)) {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.delete("cookie");
    requestHeaders.delete("authorization");
    requestHeaders.delete("referer");

    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const routerState = request.headers.get("next-router-state-tree");
  if (request.headers.get("rsc") === "1" && routerState !== null) {
    try {
      parseAndValidateFlightRouterState(routerState);
    } catch {
      return new NextResponse("Invalid router state", {
        status: 400,
        headers: { "Cache-Control": "no-store" }
      });
    }
  }

  return NextResponse.next();
}

export const config: ProxyConfig = {
  matcher: [
    "/ow/:path*",
    {
      source: "/((?!(?:api|_next|ow|\\.well-known)(?:/|$)|.*\\.(?:svg|png)$).*)",
      has: [{ type: "header", key: "rsc", value: "1" }]
    }
  ]
};
