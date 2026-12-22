import { handleMaintenanceToggle } from "@/lib/maintenance"

export const dynamic = "force-dynamic"

/**
 * POST /api/maintenance/on — turn maintenance mode ON.
 * Publicly served as POST /__maintenance/on (the middleware rewrites the alias).
 * Auth: Authorization: Bearer $MAINTENANCE_ADMIN_TOKEN.
 * Optional JSON body: { "message": "..." }.
 */
export async function POST(request: Request): Promise<Response> {
  return handleMaintenanceToggle("on", request)
}
