/**
 * Maintenance mode — core logic.
 *
 * Runtime-agnostic module (Web Crypto + standard web APIs only) so it works in
 * the Next.js middleware/proxy (edge or Node runtime), in route handlers, and
 * in unit tests.
 *
 * State model:
 * - Boot override: `MAINTENANCE_MODE=true` forces maintenance ON at process start.
 * - Runtime toggle: `POST /__maintenance/on` sets a signed, httpOnly
 *   `maintenance_admin` cookie; the middleware/proxy verifies its signature, so
 *   the one-step toggle needs no external store. `POST /__maintenance/off`
 *   clears the cookie.
 * - `MAINTENANCE_MESSAGE` sets the default displayed message.
 *
 * `MAINTENANCE_ADMIN_TOKEN` guards the admin endpoints. It is never logged and
 * the bearer comparison is constant-time (SHA-256 of both sides, then a
 * timing-safe byte comparison).
 */

export const MAINTENANCE_COOKIE = "maintenance_admin"

export const DEFAULT_MAINTENANCE_MESSAGE =
  "We are performing scheduled maintenance and will be back shortly."

/** Captured at module load; used as `since` for the env boot override. */
export const BOOT_TIME = new Date().toISOString()

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30 // 30 days
const RETRY_AFTER_SECONDS = "300"

export interface MaintenanceState {
  enabled: boolean
  since: string | null
  message: string | null
}

interface MaintenanceCookiePayload {
  v: number
  on: boolean
  since: string
  message: string | null
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

/* ------------------------------------------------------------------ */
/* Encoding helpers                                                    */
/* ------------------------------------------------------------------ */

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function base64UrlDecode(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/* ------------------------------------------------------------------ */
/* Constant-time comparison                                            */
/* ------------------------------------------------------------------ */

/** Constant-time equality for byte arrays (length check first; digests are fixed-length). */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

async function sha256(data: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(data)))
}

async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(data)))
}

/* ------------------------------------------------------------------ */
/* Environment                                                         */
/* ------------------------------------------------------------------ */

/** Admin bearer token; undefined when not configured (admin endpoints disabled). */
export function getAdminToken(): string | undefined {
  const token = process.env.MAINTENANCE_ADMIN_TOKEN
  return token && token.length > 0 ? token : undefined
}

/** Boot override: MAINTENANCE_MODE=true forces maintenance ON. */
export function isEnvForced(): boolean {
  return process.env.MAINTENANCE_MODE === "true"
}

/** Default message from MAINTENANCE_MESSAGE, if set and non-empty. */
export function getEnvMessage(): string | null {
  const message = process.env.MAINTENANCE_MESSAGE
  return message && message.length > 0 ? message : null
}

/* ------------------------------------------------------------------ */
/* Admin authorization                                                 */
/* ------------------------------------------------------------------ */

function parseBearerToken(authorization: string | null): string | null {
  if (!authorization) return null
  const match = /^Bearer[ \t]+(.+)$/i.exec(authorization.trim())
  return match ? match[1].trim() : null
}

/** Constant-time bearer check; both sides are hashed before comparing. */
export async function bearerTokenMatches(authorization: string | null, token: string): Promise<boolean> {
  const provided = parseBearerToken(authorization)
  if (!provided) return false
  const [expectedHash, providedHash] = await Promise.all([sha256(token), sha256(provided)])
  return timingSafeEqualBytes(expectedHash, providedHash)
}

/** True when the request carries the correct MAINTENANCE_ADMIN_TOKEN bearer. */
export async function isAuthorized(authorization: string | null): Promise<boolean> {
  const token = getAdminToken()
  if (!token) return false
  return bearerTokenMatches(authorization, token)
}

/* ------------------------------------------------------------------ */
/* Signed maintenance cookie                                           */
/* ------------------------------------------------------------------ */

export async function signMaintenanceCookie(
  payload: MaintenanceCookiePayload,
  secret: string,
): Promise<string> {
  const body = base64UrlEncode(textEncoder.encode(JSON.stringify(payload)))
  const signature = base64UrlEncode(await hmacSha256(secret, body))
  return `${body}.${signature}`
}

function isMaintenanceCookiePayload(payload: unknown): payload is MaintenanceCookiePayload {
  if (typeof payload !== "object" || payload === null) return false
  const p = payload as Record<string, unknown>
  return (
    p.v === 1 &&
    typeof p.on === "boolean" &&
    typeof p.since === "string" &&
    (p.message === null || typeof p.message === "string")
  )
}

export async function verifyMaintenanceCookie(
  value: string | null | undefined,
  secret: string | undefined,
): Promise<MaintenanceCookiePayload | null> {
  if (!value || !secret) return null
  const firstDot = value.indexOf(".")
  if (firstDot <= 0 || firstDot !== value.lastIndexOf(".")) return null
  const body = value.slice(0, firstDot)
  const signature = value.slice(firstDot + 1)
  if (!body || !signature) return null
  let payload: unknown
  let providedSignature: Uint8Array
  try {
    payload = JSON.parse(textDecoder.decode(base64UrlDecode(body)))
    providedSignature = base64UrlDecode(signature)
  } catch {
    return null
  }
  const expectedSignature = await hmacSha256(secret, body)
  if (!timingSafeEqualBytes(providedSignature, expectedSignature)) return null
  if (!isMaintenanceCookiePayload(payload)) return null
  return payload
}

/* ------------------------------------------------------------------ */
/* State resolution                                                    */
/* ------------------------------------------------------------------ */

/** Reads a single cookie value from a Cookie header. */
export function getCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return null
}

/**
 * Resolves the current maintenance state. ON when MAINTENANCE_MODE=true (boot
 * override) or a valid signed `maintenance_admin` cookie says so; else OFF.
 */
export async function resolveMaintenanceState(cookieHeader: string | null): Promise<MaintenanceState> {
  const envMessage = getEnvMessage()
  if (isEnvForced()) {
    return { enabled: true, since: BOOT_TIME, message: envMessage ?? DEFAULT_MAINTENANCE_MESSAGE }
  }
  const payload = await verifyMaintenanceCookie(
    getCookieValue(cookieHeader, MAINTENANCE_COOKIE),
    getAdminToken(),
  )
  if (payload && payload.on) {
    return {
      enabled: true,
      since: payload.since,
      message: payload.message ?? envMessage ?? DEFAULT_MAINTENANCE_MESSAGE,
    }
  }
  return { enabled: false, since: null, message: null }
}

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

const EXEMPT_PATHS = [
  "/__maintenance",
  "/api/maintenance",
  "/healthz",
  "/health",
  "/api/health",
  "/maintenance",
]
const EXEMPT_PREFIXES = ["/_next/"]
const STATIC_FILE_EXTENSION = /\.(avif|css|gif|ico|jpeg|jpg|js|mjs|map|mp3|mp4|png|svg|txt|webm|webp|woff2?)$/i

/**
 * Public admin alias: `/__maintenance...`. The App Router cannot route
 * underscore-prefixed segments directly (they are private folders), so the
 * middleware rewrites this public prefix to the internal `/api/maintenance...`
 * routes.
 */
export const PUBLIC_MAINTENANCE_PREFIX = "/__maintenance"
export const INTERNAL_MAINTENANCE_PREFIX = "/api/maintenance"

/** Maps a public /__maintenance... path to its internal /api/maintenance... path, or null. */
export function toInternalMaintenancePath(pathname: string): string | null {
  if (pathname === PUBLIC_MAINTENANCE_PREFIX) return INTERNAL_MAINTENANCE_PREFIX
  if (pathname.startsWith(`${PUBLIC_MAINTENANCE_PREFIX}/`)) {
    return INTERNAL_MAINTENANCE_PREFIX + pathname.slice(PUBLIC_MAINTENANCE_PREFIX.length)
  }
  return null
}

/** Paths that stay reachable while maintenance mode is ON. */
export function isExemptPath(pathname: string): boolean {
  if (EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true
  if (STATIC_FILE_EXTENSION.test(pathname)) return true
  return EXEMPT_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

/** Content negotiation: JSON when the client accepts application/json. */
export function wantsJson(accept: string | null): boolean {
  return accept !== null && accept.includes("application/json")
}

/* ------------------------------------------------------------------ */
/* Responses                                                           */
/* ------------------------------------------------------------------ */

const NO_STORE_HEADERS = { "cache-control": "no-store" }

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** Self-contained maintenance page (inline CSS, no external assets). */
export function maintenanceHtml(message: string): string {
  const safeMessage = escapeHtml(message)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Under maintenance</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 1.5rem; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #0b1020; color: #e5e7eb; }
.card { width: 100%; max-width: 34rem; padding: 2.5rem; text-align: center; background: #111831; border: 1px solid #243056; border-radius: 1rem; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.45); }
.badge { display: inline-block; padding: 0.25rem 0.75rem; border-radius: 999px; background: rgba(251, 191, 36, 0.15); color: #fbbf24; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
h1 { margin: 1rem 0 0.5rem; font-size: 1.75rem; line-height: 1.2; }
p { margin: 0.25rem 0; color: #9ca3af; line-height: 1.6; }
</style>
</head>
<body>
<main class="card">
<span class="badge">Maintenance</span>
<h1>We&rsquo;ll be right back</h1>
<p>${safeMessage}</p>
<p>This site is currently undergoing scheduled maintenance. Please check back soon.</p>
</main>
</body>
</html>
`
}

/** 503 response for blocked requests: JSON when accepted, otherwise the HTML page. */
export function maintenanceResponse(state: MaintenanceState, accept: string | null): Response {
  if (wantsJson(accept)) {
    return Response.json(
      { error: "maintenance", enabled: true, since: state.since, message: state.message },
      { status: 503, headers: NO_STORE_HEADERS },
    )
  }
  return new Response(maintenanceHtml(state.message ?? DEFAULT_MAINTENANCE_MESSAGE), {
    status: 503,
    headers: {
      ...NO_STORE_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "retry-after": RETRY_AFTER_SECONDS,
    },
  })
}

/**
 * Middleware/proxy entry point: returns a 503 Response when the request is
 * blocked by maintenance mode, or null to let it pass through untouched.
 */
export async function handleMaintenanceRequest(input: {
  pathname: string
  accept: string | null
  cookie: string | null
}): Promise<Response | null> {
  if (isExemptPath(input.pathname)) return null
  const state = await resolveMaintenanceState(input.cookie)
  if (!state.enabled) return null
  return maintenanceResponse(state, input.accept)
}

/* ------------------------------------------------------------------ */
/* Route handlers                                                      */
/* ------------------------------------------------------------------ */

/** GET /__maintenance — current status: { enabled, since, message }. */
export async function handleMaintenanceStatus(request: Request): Promise<Response> {
  const state = await resolveMaintenanceState(request.headers.get("cookie"))
  return Response.json(state, { status: 200, headers: NO_STORE_HEADERS })
}

function setCookieHeader(name: string, value: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`]
  if (secure) parts.push("Secure")
  return parts.join("; ")
}

function isSecureRequest(request: Request): boolean {
  if (request.url.startsWith("https://")) return true
  return request.headers.get("x-forwarded-proto") === "https"
}

/**
 * POST /__maintenance/on|off — admin toggle guarded by
 * `Authorization: Bearer $MAINTENANCE_ADMIN_TOKEN` (constant-time compare).
 * "on" accepts an optional JSON body `{ "message": "..." }`.
 */
export async function handleMaintenanceToggle(
  action: "on" | "off",
  request: Request,
): Promise<Response> {
  const token = getAdminToken()
  if (!token || !(await bearerTokenMatches(request.headers.get("authorization"), token))) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE_HEADERS })
  }
  const secure = isSecureRequest(request)
  if (action === "on") {
    let message = getEnvMessage()
    const rawBody = await request.text()
    if (rawBody.trim().length > 0) {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawBody)
      } catch {
        return Response.json(
          { error: "bad_request", message: 'Body must be valid JSON, e.g. {"message":"..."}' },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }
      const bodyMessage =
        typeof parsed === "object" && parsed !== null ? (parsed as { message?: unknown }).message : undefined
      if (typeof bodyMessage === "string" && bodyMessage.length > 0) message = bodyMessage
    }
    const since = new Date().toISOString()
    const cookieValue = await signMaintenanceCookie({ v: 1, on: true, since, message }, token)
    return Response.json(
      { enabled: true, since, message: message ?? DEFAULT_MAINTENANCE_MESSAGE },
      {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          "set-cookie": setCookieHeader(MAINTENANCE_COOKIE, cookieValue, COOKIE_MAX_AGE_SECONDS, secure),
        },
      },
    )
  }
  return Response.json(
    { enabled: false, since: null, message: null },
    {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "set-cookie": setCookieHeader(MAINTENANCE_COOKIE, "", 0, secure),
      },
    },
  )
}

/** GET /healthz — always reachable; reports the maintenance state. */
export async function handleHealth(request: Request): Promise<Response> {
  const state = await resolveMaintenanceState(request.headers.get("cookie"))
  const body: Record<string, unknown> = { status: "ok", maintenance: state.enabled }
  if (state.enabled) {
    body.since = state.since
    body.message = state.message
  }
  return Response.json(body, { status: 200, headers: NO_STORE_HEADERS })
}
