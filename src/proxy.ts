import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { checkApiRequest, TOKEN_COOKIE, TOKEN_ENV } from "@/lib/api-guard";

/**
 * Guard every API route: right Host, same origin and the per-launch token cookie.
 * See checkApiRequest for why each check is needed.
 */
export function proxy(request: NextRequest) {
  const rejection = checkApiRequest({
    host: request.headers.get("host"),
    origin: request.headers.get("origin"),
    token: request.cookies.get(TOKEN_COOKIE)?.value,
    expectedToken: process.env[TOKEN_ENV],
  });

  if (rejection) {
    return NextResponse.json({ error: rejection.error }, { status: rejection.status });
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/api/:path*",
};
