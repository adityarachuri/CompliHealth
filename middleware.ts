import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

import { handleMaintenanceRequest, toInternalMaintenancePath } from "@/lib/maintenance"

/**
 * Maintenance mode gate. When maintenance is ON, every non-exempt route gets a
 * 503 (JSON for clients that accept application/json, otherwise a self-contained
 * HTML page). Exempt: /__maintenance (rewritten to /api/maintenance), health
 * endpoints, /maintenance, and static assets. When OFF, requests pass through
 * unchanged.
 */
export async function middleware(request: NextRequest) {
  // Public admin alias: /__maintenance... -> internal /api/maintenance... routes
  // (App Router treats underscore-prefixed segments as private folders).
  const internal = toInternalMaintenancePath(request.nextUrl.pathname)
  if (internal) {
    return NextResponse.rewrite(new URL(internal + request.nextUrl.search, request.url))
  }

  const blocked = await handleMaintenanceRequest({
    pathname: request.nextUrl.pathname,
    accept: request.headers.get("accept"),
    cookie: request.headers.get("cookie"),
  })
  return blocked ?? NextResponse.next()
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
