import { handleMaintenanceToggle } from "@/lib/maintenance"

export const dynamic = "force-dynamic"

/**
 * POST /api/maintenance/off — turn maintenance mode OFF.
 * Publicly served as POST /__maintenance/off (the middleware rewrites the alias).
 * Auth: Authorization: Bearer $MAINTENANCE_ADMIN_TOKEN.
 */
export async function POST(request: Request): Promise<Response> {
  return handleMaintenanceToggle("off", request)
}
