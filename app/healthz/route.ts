import { handleHealth } from "@/lib/maintenance"

export const dynamic = "force-dynamic"

/**
 * GET /healthz — health endpoint. Always reachable (exempt from maintenance
 * mode) and reports the current maintenance state in its payload.
 */
export async function GET(request: Request): Promise<Response> {
  return handleHealth(request)
}
