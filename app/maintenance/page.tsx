import { headers } from "next/headers"

import { DEFAULT_MAINTENANCE_MESSAGE, resolveMaintenanceState } from "@/lib/maintenance"

export const dynamic = "force-dynamic"

export const metadata = {
  title: "Under maintenance",
  robots: { index: false, follow: false },
}

/**
 * Standalone maintenance page (directly reachable at /maintenance even while
 * maintenance mode is ON). Styling is inline so the page is self-contained.
 */
export default async function MaintenancePage() {
  const headerList = await headers()
  const state = await resolveMaintenanceState(headerList.get("cookie"))
  const message = state.message ?? DEFAULT_MAINTENANCE_MESSAGE

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1.5rem",
        background: "#0b1020",
        color: "#e5e7eb",
        fontFamily:
          'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "34rem",
          padding: "2.5rem",
          textAlign: "center",
          background: "#111831",
          border: "1px solid #243056",
          borderRadius: "1rem",
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.45)",
        }}
      >
        <span
          style={{
            display: "inline-block",
            padding: "0.25rem 0.75rem",
            borderRadius: "999px",
            background: "rgba(251, 191, 36, 0.15)",
            color: "#fbbf24",
            fontSize: "0.75rem",
            fontWeight: 600,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
          }}
        >
          Maintenance
        </span>
        <h1 style={{ margin: "1rem 0 0.5rem", fontSize: "1.75rem", lineHeight: 1.2 }}>
          We&rsquo;ll be right back
        </h1>
        <p style={{ margin: "0.25rem 0", color: "#9ca3af", lineHeight: 1.6 }}>{message}</p>
        <p style={{ margin: "0.25rem 0", color: "#9ca3af", lineHeight: 1.6 }}>
          This site is currently undergoing scheduled maintenance. Please check back soon.
        </p>
      </div>
    </main>
  )
}
