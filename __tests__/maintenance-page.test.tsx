import { render, screen } from "@testing-library/react"
import { webcrypto } from "node:crypto"

// jsdom does not expose Web Crypto; the maintenance lib only uses it at call time.
if (!globalThis.crypto || !globalThis.crypto.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true })
}

jest.mock("next/headers", () => ({
  headers: jest.fn(),
}))

import { headers } from "next/headers"

import MaintenancePage, * as maintenancePageModule from "@/app/maintenance/page"
import { DEFAULT_MAINTENANCE_MESSAGE, MAINTENANCE_COOKIE, signMaintenanceCookie } from "@/lib/maintenance"

const mockedHeaders = headers as unknown as jest.Mock

const ADMIN_TOKEN = "page-test-token"

describe("MaintenancePage (/maintenance)", () => {
  it("is force-dynamic with noindex metadata", () => {
    expect(maintenancePageModule.dynamic).toBe("force-dynamic")
    expect(maintenancePageModule.metadata).toMatchObject({
      title: "Under maintenance",
      robots: { index: false, follow: false },
    })
  })

  beforeEach(() => {
    process.env.MAINTENANCE_ADMIN_TOKEN = ADMIN_TOKEN
    delete process.env.MAINTENANCE_MODE
    delete process.env.MAINTENANCE_MESSAGE
  })

  afterEach(() => {
    delete process.env.MAINTENANCE_ADMIN_TOKEN
    delete process.env.MAINTENANCE_MODE
    delete process.env.MAINTENANCE_MESSAGE
    jest.clearAllMocks()
  })

  it("renders the default message when maintenance is OFF", async () => {
    mockedHeaders.mockResolvedValue({ get: () => null })

    render(await MaintenancePage())

    expect(screen.getByRole("heading", { name: /be right back/i })).toBeInTheDocument()
    expect(screen.getByText(DEFAULT_MAINTENANCE_MESSAGE)).toBeInTheDocument()
    expect(
      screen.getByText("This site is currently undergoing scheduled maintenance. Please check back soon."),
    ).toBeInTheDocument()
  })

  it("renders MAINTENANCE_MESSAGE when forced ON via env", async () => {
    process.env.MAINTENANCE_MODE = "true"
    process.env.MAINTENANCE_MESSAGE = "Upgrading the database"
    mockedHeaders.mockResolvedValue({ get: () => null })

    render(await MaintenancePage())

    expect(screen.getByText("Upgrading the database")).toBeInTheDocument()
  })

  it("renders the message from a valid signed cookie", async () => {
    const signed = await signMaintenanceCookie(
      { v: 1, on: true, since: "2026-02-02T10:00:00.000Z", message: "Back at 14:00 UTC" },
      ADMIN_TOKEN,
    )
    mockedHeaders.mockResolvedValue({
      get: (name: string) => (name === "cookie" ? `${MAINTENANCE_COOKIE}=${signed}` : null),
    })

    render(await MaintenancePage())

    expect(screen.getByText("Back at 14:00 UTC")).toBeInTheDocument()
  })
})
