import { handleMaintenanceStatus } from "@/lib/maintenance"

export const dynamic = "force-dynamic"

/**
 * GET /api/maintenance — current maintenance status: { enabled, since, message }.
 * Publicly served as GET /__maintenance (the middleware rewrites the alias).
 */
export async function GET(request: Request): Promise<Response> {
  return handleMaintenanceStatus(request)
}
