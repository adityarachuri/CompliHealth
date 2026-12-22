/**
 * @jest-environment node
 */

import { webcrypto } from "node:crypto"

// jsdom/node test environments may not expose Web Crypto; the lib only uses it
// at call time, so installing it here is enough.
if (!globalThis.crypto || !globalThis.crypto.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true })
}

import { NextRequest } from "next/server"

import {
  BOOT_TIME,
  DEFAULT_MAINTENANCE_MESSAGE,
  MAINTENANCE_COOKIE,
  bearerTokenMatches,
  escapeHtml,
  getAdminToken,
  getCookieValue,
  getEnvMessage,
  handleHealth,
  handleMaintenanceRequest,
  handleMaintenanceStatus,
  handleMaintenanceToggle,
  INTERNAL_MAINTENANCE_PREFIX,
  isAuthorized,
  isEnvForced,
  isExemptPath,
  maintenanceHtml,
  maintenanceResponse,
  PUBLIC_MAINTENANCE_PREFIX,
  resolveMaintenanceState,
  signMaintenanceCookie,
  timingSafeEqualBytes,
  toInternalMaintenancePath,
  verifyMaintenanceCookie,
  wantsJson,
} from "@/lib/maintenance"
import { config as middlewareConfig, middleware } from "@/middleware"
import * as maintenanceStatusRoute from "@/app/api/maintenance/route"
import * as maintenanceOnRoute from "@/app/api/maintenance/on/route"
import * as maintenanceOffRoute from "@/app/api/maintenance/off/route"
import * as healthzRoute from "@/app/healthz/route"

const maintenanceStatusGET = maintenanceStatusRoute.GET
const maintenanceOnPOST = maintenanceOnRoute.POST
const maintenanceOffPOST = maintenanceOffRoute.POST
const healthzGET = healthzRoute.GET

const ADMIN_TOKEN = "test-admin-token-123"

const ENV_KEYS = ["MAINTENANCE_MODE", "MAINTENANCE_MESSAGE", "MAINTENANCE_ADMIN_TOKEN"] as const
let savedEnv: Record<(typeof ENV_KEYS)[number], string | undefined>

beforeEach(() => {
  savedEnv = {} as Record<(typeof ENV_KEYS)[number], string | undefined>
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  process.env.MAINTENANCE_ADMIN_TOKEN = ADMIN_TOKEN
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

function authed(url: string, init: RequestInit = {}): Request {
  return new Request(url, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${ADMIN_TOKEN}` },
  })
}

function cookieValueFrom(setCookie: string | null): string {
  expect(setCookie).toBeTruthy()
  const prefix = `${MAINTENANCE_COOKIE}=`
  const start = (setCookie as string).indexOf(prefix) + prefix.length
  const rest = (setCookie as string).slice(start)
  const end = rest.indexOf(";")
  return end === -1 ? rest : rest.slice(0, end)
}

describe("env helpers", () => {
  it("isEnvForced is true only for exactly 'true'", () => {
    expect(isEnvForced()).toBe(false)
    process.env.MAINTENANCE_MODE = "true"
    expect(isEnvForced()).toBe(true)
    process.env.MAINTENANCE_MODE = "True"
    expect(isEnvForced()).toBe(false)
    process.env.MAINTENANCE_MODE = "1"
    expect(isEnvForced()).toBe(false)
  })

  it("getEnvMessage returns the message, or null when unset/empty", () => {
    expect(getEnvMessage()).toBeNull()
    process.env.MAINTENANCE_MESSAGE = "back soon"
    expect(getEnvMessage()).toBe("back soon")
    process.env.MAINTENANCE_MESSAGE = ""
    expect(getEnvMessage()).toBeNull()
  })

  it("getAdminToken returns the token, or undefined when unset/empty", () => {
    expect(getAdminToken()).toBe(ADMIN_TOKEN)
    delete process.env.MAINTENANCE_ADMIN_TOKEN
    expect(getAdminToken()).toBeUndefined()
    process.env.MAINTENANCE_ADMIN_TOKEN = ""
    expect(getAdminToken()).toBeUndefined()
  })
})

describe("timingSafeEqualBytes", () => {
  it("compares byte arrays in constant time semantics", () => {
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true)
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false)
    expect(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false)
  })
})

describe("authorization", () => {
  it("rejects missing or malformed Authorization headers", async () => {
    expect(await isAuthorized(null)).toBe(false)
    expect(await isAuthorized("")).toBe(false)
    expect(await isAuthorized("Basic abc")).toBe(false)
    expect(await isAuthorized("Bearer")).toBe(false)
  })

  it("rejects a wrong token", async () => {
    expect(await isAuthorized("Bearer wrong-token")).toBe(false)
    expect(await bearerTokenMatches("Bearer wrong-token", ADMIN_TOKEN)).toBe(false)
  })

  it("accepts the correct token, case-insensitive scheme", async () => {
    expect(await isAuthorized(`Bearer ${ADMIN_TOKEN}`)).toBe(true)
    expect(await isAuthorized(`bearer ${ADMIN_TOKEN}`)).toBe(true)
    expect(await bearerTokenMatches(`Bearer  ${ADMIN_TOKEN} `, ADMIN_TOKEN)).toBe(true)
  })

  it("rejects everything when no admin token is configured", async () => {
    delete process.env.MAINTENANCE_ADMIN_TOKEN
    expect(await isAuthorized(`Bearer ${ADMIN_TOKEN}`)).toBe(false)
  })
})

describe("getCookieValue", () => {
  it("parses a named cookie from a Cookie header", () => {
    expect(getCookieValue(null, MAINTENANCE_COOKIE)).toBeNull()
    expect(getCookieValue("a=1; b=2", MAINTENANCE_COOKIE)).toBeNull()
    expect(getCookieValue(`a=1; ${MAINTENANCE_COOKIE}=abc123; b=2`, MAINTENANCE_COOKIE)).toBe("abc123")
    expect(getCookieValue(` ${MAINTENANCE_COOKIE} = spaced `, MAINTENANCE_COOKIE)).toBe("spaced")
    expect(getCookieValue("novalue; =empty; a=1", "a")).toBe("1")
    expect(getCookieValue("novalue", "novalue")).toBeNull()
  })
})

describe("signed maintenance cookie", () => {
  const payload = { v: 1, on: true, since: "2026-01-01T00:00:00.000Z", message: "hi" }

  it("round-trips a signed payload", async () => {
    const signed = await signMaintenanceCookie(payload, ADMIN_TOKEN)
    expect(signed.split(".")).toHaveLength(2)
    await expect(verifyMaintenanceCookie(signed, ADMIN_TOKEN)).resolves.toEqual(payload)
  })

  it("rejects missing values or secret", async () => {
    await expect(verifyMaintenanceCookie(undefined, ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie(null, ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie("abc.def", undefined)).resolves.toBeNull()
  })

  it("rejects malformed cookie strings", async () => {
    await expect(verifyMaintenanceCookie("nodots", ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie("a.b.c", ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie(".sig", ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie("body.", ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie("!!!.abc", ADMIN_TOKEN)).resolves.toBeNull()
  })

  it("rejects a tampered signature or wrong secret", async () => {
    const signed = await signMaintenanceCookie(payload, ADMIN_TOKEN)
    const [body, signature] = signed.split(".")
    const tampered = `${body}.${signature.slice(0, -2)}xx`
    await expect(verifyMaintenanceCookie(tampered, ADMIN_TOKEN)).resolves.toBeNull()
    await expect(verifyMaintenanceCookie(signed, "other-secret")).resolves.toBeNull()
  })

  it("rejects a validly signed but wrongly shaped payload", async () => {
    const weird = [
      '{"v":2,"on":true,"since":"s","message":null}',
      '{"v":1,"on":"yes","since":"s","message":null}',
      '{"v":1,"on":true,"since":5,"message":null}',
      '{"v":1,"on":true,"since":"s","message":5}',
      "5",
      "null",
    ]
    for (const raw of weird) {
      const signed = await signMaintenanceCookie(JSON.parse(raw), ADMIN_TOKEN)
      await expect(verifyMaintenanceCookie(signed, ADMIN_TOKEN)).resolves.toBeNull()
    }
  })

  it("rejects a correctly signed non-JSON body", async () => {
    const body = btoa("not json at all").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(ADMIN_TOKEN),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))
    let sig = btoa(String.fromCharCode(...sigBytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    await expect(verifyMaintenanceCookie(`${body}.${sig}`, ADMIN_TOKEN)).resolves.toBeNull()
    sig = sig // keep linter happy about unused reassign
  })
})

describe("resolveMaintenanceState", () => {
  it("is OFF by default", async () => {
    await expect(resolveMaintenanceState(null)).resolves.toEqual({
      enabled: false,
      since: null,
      message: null,
    })
  })

  it("is forced ON by MAINTENANCE_MODE=true with the default message", async () => {
    process.env.MAINTENANCE_MODE = "true"
    await expect(resolveMaintenanceState(null)).resolves.toEqual({
      enabled: true,
      since: BOOT_TIME,
      message: DEFAULT_MAINTENANCE_MESSAGE,
    })
  })

  it("uses MAINTENANCE_MESSAGE when forced ON", async () => {
    process.env.MAINTENANCE_MODE = "true"
    process.env.MAINTENANCE_MESSAGE = "env message"
    const state = await resolveMaintenanceState(null)
    expect(state).toEqual({ enabled: true, since: BOOT_TIME, message: "env message" })
  })

  it("is ON with a valid signed cookie and uses its since/message", async () => {
    const since = "2026-02-02T10:00:00.000Z"
    const signed = await signMaintenanceCookie({ v: 1, on: true, since, message: "cookie msg" }, ADMIN_TOKEN)
    const state = await resolveMaintenanceState(`other=1; ${MAINTENANCE_COOKIE}=${signed}`)
    expect(state).toEqual({ enabled: true, since, message: "cookie msg" })
  })

  it("falls back to env message, then the default, for a cookie without message", async () => {
    const signed = await signMaintenanceCookie(
      { v: 1, on: true, since: "2026-02-02T10:00:00.000Z", message: null },
      ADMIN_TOKEN,
    )
    process.env.MAINTENANCE_MESSAGE = "env fallback"
    await expect(resolveMaintenanceState(`${MAINTENANCE_COOKIE}=${signed}`)).resolves.toEqual({
      enabled: true,
      since: "2026-02-02T10:00:00.000Z",
      message: "env fallback",
    })
    delete process.env.MAINTENANCE_MESSAGE
    await expect(resolveMaintenanceState(`${MAINTENANCE_COOKIE}=${signed}`)).resolves.toEqual({
      enabled: true,
      since: "2026-02-02T10:00:00.000Z",
      message: DEFAULT_MAINTENANCE_MESSAGE,
    })
  })

  it("is OFF for a cookie signed with on:false, a tampered cookie, or no cookie", async () => {
    const offSigned = await signMaintenanceCookie(
      { v: 1, on: false, since: "2026-02-02T10:00:00.000Z", message: null },
      ADMIN_TOKEN,
    )
    await expect(resolveMaintenanceState(`${MAINTENANCE_COOKIE}=${offSigned}`)).resolves.toEqual({
      enabled: false,
      since: null,
      message: null,
    })
    await expect(resolveMaintenanceState(`${MAINTENANCE_COOKIE}=forged.value`)).resolves.toEqual({
      enabled: false,
      since: null,
      message: null,
    })
    await expect(resolveMaintenanceState("a=1")).resolves.toEqual({
      enabled: false,
      since: null,
      message: null,
    })
  })

  it("prefers the env boot override when both are set", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const signed = await signMaintenanceCookie(
      { v: 1, on: true, since: "2026-02-02T10:00:00.000Z", message: "cookie msg" },
      ADMIN_TOKEN,
    )
    const state = await resolveMaintenanceState(`${MAINTENANCE_COOKIE}=${signed}`)
    expect(state.since).toBe(BOOT_TIME)
    expect(state.message).toBe(DEFAULT_MAINTENANCE_MESSAGE)
  })
})

describe("isExemptPath", () => {
  it.each([
    "/_next/static/chunks/main.js",
    "/_next/image?url=%2Flogo.png",
    "/favicon.ico",
    "/icon.svg",
    "/logo/film.svg",
    "/showcase/mira.jpg",
    "/clip.mp4",
    "/__maintenance",
    "/__maintenance/on",
    "/api/maintenance",
    "/api/maintenance/off",
    "/healthz",
    "/health",
    "/health/",
    "/api/health",
    "/api/health/deep",
    "/maintenance",
    "/maintenance/sub",
  ])("exempt: %s", (path) => {
    expect(isExemptPath(path)).toBe(true)
  })

  it.each(["/", "/dashboard", "/api/plans", "/healthcare", "/maintenancex", "/login"])(
    "not exempt: %s",
    (path) => {
      expect(isExemptPath(path)).toBe(false)
    },
  )
})

describe("toInternalMaintenancePath", () => {
  it("exposes the public and internal prefixes", () => {
    expect(PUBLIC_MAINTENANCE_PREFIX).toBe("/__maintenance")
    expect(INTERNAL_MAINTENANCE_PREFIX).toBe("/api/maintenance")
  })

  it("maps the public /__maintenance prefix to /api/maintenance", () => {
    expect(toInternalMaintenancePath("/__maintenance")).toBe("/api/maintenance")
    expect(toInternalMaintenancePath("/__maintenance/on")).toBe("/api/maintenance/on")
    expect(toInternalMaintenancePath("/__maintenance/off")).toBe("/api/maintenance/off")
  })

  it("returns null for other paths", () => {
    expect(toInternalMaintenancePath("/dashboard")).toBeNull()
    expect(toInternalMaintenancePath("/__maintenancex")).toBeNull()
    expect(toInternalMaintenancePath("/api/maintenance")).toBeNull()
    expect(toInternalMaintenancePath("/")).toBeNull()
  })
})

describe("content negotiation and rendering", () => {
  it("wantsJson only when Accept includes application/json", () => {
    expect(wantsJson(null)).toBe(false)
    expect(wantsJson("text/html,application/xhtml+xml")).toBe(false)
    expect(wantsJson("*/*")).toBe(false)
    expect(wantsJson("application/json")).toBe(true)
    expect(wantsJson("text/html,application/json;q=0.9")).toBe(true)
  })

  it("escapeHtml escapes all HTML-significant characters", () => {
    expect(escapeHtml(`<b>"'&</b>`)).toBe("&lt;b&gt;&quot;&#39;&amp;&lt;/b&gt;")
  })

  it("maintenanceHtml is self-contained and escapes the message", () => {
    const html = maintenanceHtml('Upgrading <script>alert("x")</script>')
    expect(html).toContain("<style>")
    expect(html).not.toContain("<script>")
    expect(html).toContain("Upgrading &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;")
    expect(html).not.toMatch(/\s(src|href)=/i)
  })
})

describe("maintenanceResponse", () => {
  const state = { enabled: true, since: "2026-02-02T10:00:00.000Z", message: "msg" }

  it("returns 503 JSON when the client accepts application/json", async () => {
    const res = maintenanceResponse(state, "application/json")
    expect(res.status).toBe(503)
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(res.headers.get("cache-control")).toBe("no-store")
    await expect(res.json()).resolves.toEqual({
      error: "maintenance",
      enabled: true,
      since: state.since,
      message: "msg",
    })
  })

  it("returns 503 HTML otherwise, with retry-after", async () => {
    const res = maintenanceResponse(state, "text/html")
    expect(res.status).toBe(503)
    expect(res.headers.get("content-type")).toContain("text/html")
    expect(res.headers.get("retry-after")).toBe("300")
    const body = await res.text()
    expect(body).toContain("msg")
    expect(body).toContain("<style>")
  })

  it("uses the default message when state.message is null", async () => {
    const res = maintenanceResponse({ enabled: true, since: null, message: null }, null)
    const body = await res.text()
    expect(body).toContain(DEFAULT_MAINTENANCE_MESSAGE)
  })
})

describe("handleMaintenanceRequest (middleware core)", () => {
  it("passes through exempt paths even when ON", async () => {
    process.env.MAINTENANCE_MODE = "true"
    await expect(
      handleMaintenanceRequest({ pathname: "/api/maintenance", accept: null, cookie: null }),
    ).resolves.toBeNull()
    await expect(
      handleMaintenanceRequest({ pathname: "/__maintenance", accept: null, cookie: null }),
    ).resolves.toBeNull()
  })

  it("passes through when OFF", async () => {
    await expect(
      handleMaintenanceRequest({ pathname: "/dashboard", accept: null, cookie: null }),
    ).resolves.toBeNull()
  })

  it("returns 503 HTML when ON and the client wants HTML", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const res = await handleMaintenanceRequest({ pathname: "/dashboard", accept: "text/html", cookie: null })
    expect(res?.status).toBe(503)
    expect(res?.headers.get("content-type")).toContain("text/html")
  })

  it("returns 503 JSON when ON and the client accepts JSON", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const res = await handleMaintenanceRequest({
      pathname: "/api/plans",
      accept: "application/json",
      cookie: null,
    })
    expect(res?.status).toBe(503)
    expect(res?.headers.get("content-type")).toContain("application/json")
    await expect(res?.json()).resolves.toMatchObject({ error: "maintenance", enabled: true })
  })

  it("blocks via a valid signed cookie without env override", async () => {
    const signed = await signMaintenanceCookie(
      { v: 1, on: true, since: "2026-02-02T10:00:00.000Z", message: "cookie on" },
      ADMIN_TOKEN,
    )
    const res = await handleMaintenanceRequest({
      pathname: "/login",
      accept: null,
      cookie: `${MAINTENANCE_COOKIE}=${signed}`,
    })
    expect(res?.status).toBe(503)
    expect(await res?.text()).toContain("cookie on")
  })
})

describe("handleMaintenanceStatus (GET /__maintenance)", () => {
  it("returns the OFF status", async () => {
    const res = await handleMaintenanceStatus(new Request("http://localhost/__maintenance"))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    await expect(res.json()).resolves.toEqual({ enabled: false, since: null, message: null })
  })

  it("returns the ON status", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const res = await handleMaintenanceStatus(new Request("http://localhost/__maintenance"))
    await expect(res.json()).resolves.toEqual({
      enabled: true,
      since: BOOT_TIME,
      message: DEFAULT_MAINTENANCE_MESSAGE,
    })
  })
})

describe("handleMaintenanceToggle (POST /__maintenance/on|off)", () => {
  const onUrl = "http://localhost/__maintenance/on"
  const offUrl = "http://localhost/__maintenance/off"

  it("rejects with 401 when no admin token is configured", async () => {
    delete process.env.MAINTENANCE_ADMIN_TOKEN
    const res = await handleMaintenanceToggle("on", new Request(onUrl, { method: "POST" }))
    expect(res.status).toBe(401)
    await expect(res.json()).resolves.toEqual({ error: "unauthorized" })
  })

  it("rejects with 401 on a missing or wrong bearer token", async () => {
    const noAuth = await handleMaintenanceToggle("on", new Request(onUrl, { method: "POST" }))
    expect(noAuth.status).toBe(401)
    const wrongAuth = await handleMaintenanceToggle(
      "off",
      new Request(offUrl, { method: "POST", headers: { authorization: "Bearer nope" } }),
    )
    expect(wrongAuth.status).toBe(401)
  })

  it("turns ON: sets a signed httpOnly cookie and returns the status", async () => {
    const res = await handleMaintenanceToggle("on", authed(onUrl, { method: "POST" }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.enabled).toBe(true)
    expect(typeof body.since).toBe("string")
    expect(body.message).toBe(DEFAULT_MAINTENANCE_MESSAGE)
    const setCookie = res.headers.get("set-cookie") as string
    expect(setCookie).toContain(`${MAINTENANCE_COOKIE}=`)
    expect(setCookie).toContain("HttpOnly")
    expect(setCookie).toContain("Path=/")
    expect(setCookie).toContain("SameSite=Lax")
    expect(setCookie).toContain("Max-Age=2592000")
    expect(setCookie).not.toContain("Secure")
    const payload = await verifyMaintenanceCookie(cookieValueFrom(setCookie), ADMIN_TOKEN)
    expect(payload).toMatchObject({ v: 1, on: true, message: null })
    expect(payload?.since).toBe(body.since)
  })

  it("marks the cookie Secure for https and x-forwarded-proto https", async () => {
    const httpsRes = await handleMaintenanceToggle(
      "on",
      authed("https://example.com/__maintenance/on", { method: "POST" }),
    )
    expect(httpsRes.headers.get("set-cookie")).toContain("Secure")
    const proxiedRes = await handleMaintenanceToggle(
      "on",
      authed(offUrl.replace("off", "on"), {
        method: "POST",
        headers: { "x-forwarded-proto": "https" },
      }),
    )
    expect(proxiedRes.headers.get("set-cookie")).toContain("Secure")
  })

  it("uses MAINTENANCE_MESSAGE as the default message", async () => {
    process.env.MAINTENANCE_MESSAGE = "env default"
    const res = await handleMaintenanceToggle("on", authed(onUrl, { method: "POST" }))
    const body = await res.json()
    expect(body.message).toBe("env default")
    const payload = await verifyMaintenanceCookie(cookieValueFrom(res.headers.get("set-cookie")), ADMIN_TOKEN)
    expect(payload?.message).toBe("env default")
  })

  it("accepts an optional JSON body message", async () => {
    const res = await handleMaintenanceToggle(
      "on",
      authed(onUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "custom downtime text" }),
      }),
    )
    const body = await res.json()
    expect(body.message).toBe("custom downtime text")
    const payload = await verifyMaintenanceCookie(cookieValueFrom(res.headers.get("set-cookie")), ADMIN_TOKEN)
    expect(payload?.message).toBe("custom downtime text")
  })

  it("rejects invalid JSON bodies with 400", async () => {
    const res = await handleMaintenanceToggle(
      "on",
      authed(onUrl, { method: "POST", body: "{not json" }),
    )
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toMatchObject({ error: "bad_request" })
  })

  it("ignores non-object bodies and non-string/empty messages", async () => {
    for (const rawBody of ["5", '{"message":42}', '{"message":""}', "   "]) {
      const res = await handleMaintenanceToggle("on", authed(onUrl, { method: "POST", body: rawBody }))
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.message).toBe(DEFAULT_MAINTENANCE_MESSAGE)
    }
  })

  it("turns OFF: clears the cookie and returns the OFF status", async () => {
    const res = await handleMaintenanceToggle("off", authed(offUrl, { method: "POST" }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ enabled: false, since: null, message: null })
    const setCookie = res.headers.get("set-cookie") as string
    expect(setCookie).toContain(`${MAINTENANCE_COOKIE}=;`)
    expect(setCookie).toContain("Max-Age=0")
  })
})

describe("handleHealth (GET /healthz)", () => {
  it("reports maintenance:false when OFF", async () => {
    const res = await handleHealth(new Request("http://localhost/healthz"))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ status: "ok", maintenance: false })
  })

  it("reports maintenance:true with details when ON", async () => {
    process.env.MAINTENANCE_MODE = "true"
    process.env.MAINTENANCE_MESSAGE = "health msg"
    const res = await handleHealth(new Request("http://localhost/healthz"))
    await expect(res.json()).resolves.toEqual({
      status: "ok",
      maintenance: true,
      since: BOOT_TIME,
      message: "health msg",
    })
  })
})

describe("middleware", () => {
  it("exposes a matcher config", () => {
    expect(middlewareConfig.matcher).toEqual(["/((?!_next/static|_next/image|favicon.ico).*)"])
  })

  it("passes requests through when OFF", async () => {
    const res = await middleware(new NextRequest("http://localhost/dashboard"))
    expect(res.headers.get("x-middleware-next")).toBe("1")
  })

  it("returns 503 HTML when ON via env", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const res = await middleware(new NextRequest("http://localhost/dashboard"))
    expect(res.status).toBe(503)
    expect(res.headers.get("content-type")).toContain("text/html")
  })

  it("returns 503 JSON when ON and Accept is application/json", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const res = await middleware(
      new NextRequest("http://localhost/api/plans", {
        headers: { accept: "application/json" },
      }),
    )
    expect(res.status).toBe(503)
    expect(res.headers.get("content-type")).toContain("application/json")
  })

  it("returns 503 when ON via a valid signed cookie", async () => {
    const signed = await signMaintenanceCookie(
      { v: 1, on: true, since: "2026-02-02T10:00:00.000Z", message: null },
      ADMIN_TOKEN,
    )
    const res = await middleware(
      new NextRequest("http://localhost/login", {
        headers: { cookie: `${MAINTENANCE_COOKIE}=${signed}` },
      }),
    )
    expect(res.status).toBe(503)
  })

  it("rewrites the public /__maintenance alias to the internal route, even when ON", async () => {
    process.env.MAINTENANCE_MODE = "true"
    const res = await middleware(new NextRequest("http://localhost/__maintenance"))
    expect(res.headers.get("x-middleware-rewrite")).toBe("http://localhost/api/maintenance")
    const resOn = await middleware(new NextRequest("http://localhost/__maintenance/on?x=1"))
    expect(resOn.headers.get("x-middleware-rewrite")).toBe("http://localhost/api/maintenance/on?x=1")
  })

  it.each(["/healthz", "/api/maintenance", "/_next/static/chunk.js", "/favicon.ico"])(
    "lets exempt path %s through even when ON",
    async (path) => {
      process.env.MAINTENANCE_MODE = "true"
      const res = await middleware(new NextRequest(`http://localhost${path}`))
      expect(res.headers.get("x-middleware-next")).toBe("1")
    },
  )
})

describe("route handlers", () => {
  it("route modules opt out of caching (force-dynamic)", () => {
    expect(maintenanceStatusRoute.dynamic).toBe("force-dynamic")
    expect(maintenanceOnRoute.dynamic).toBe("force-dynamic")
    expect(maintenanceOffRoute.dynamic).toBe("force-dynamic")
    expect(healthzRoute.dynamic).toBe("force-dynamic")
  })

  it("GET /__maintenance returns status JSON", async () => {
    const res = await maintenanceStatusGET(new Request("http://localhost/__maintenance"))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ enabled: false, since: null, message: null })
  })

  it("POST /__maintenance/on toggles ON with a valid token", async () => {
    const res = await maintenanceOnPOST(authed("http://localhost/__maintenance/on", { method: "POST" }))
    expect(res.status).toBe(200)
    expect(res.headers.get("set-cookie")).toContain(`${MAINTENANCE_COOKIE}=`)
  })

  it("POST /__maintenance/on rejects a bad token with 401", async () => {
    const res = await maintenanceOnPOST(
      new Request("http://localhost/__maintenance/on", {
        method: "POST",
        headers: { authorization: "Bearer wrong" },
      }),
    )
    expect(res.status).toBe(401)
  })

  it("POST /__maintenance/off toggles OFF with a valid token", async () => {
    const res = await maintenanceOffPOST(authed("http://localhost/__maintenance/off", { method: "POST" }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ enabled: false, since: null, message: null })
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0")
  })

  it("GET /healthz reports maintenance state", async () => {
    const res = await healthzGET(new Request("http://localhost/healthz"))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ status: "ok", maintenance: false })
  })
})
