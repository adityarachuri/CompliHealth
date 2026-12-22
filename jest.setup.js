"use client"

import "@testing-library/jest-dom"

// Mock Next.js router
jest.mock("next/navigation", () => ({
  useRouter() {
    return {
      push: jest.fn(),
      replace: jest.fn(),
      prefetch: jest.fn(),
      back: jest.fn(),
      forward: jest.fn(),
      refresh: jest.fn(),
    }
  },
  useSearchParams() {
    return new URLSearchParams()
  },
  usePathname() {
    return "/"
  },
}))

// The jsdom test environment does not provide TextEncoder/TextDecoder or Web
// Crypto; polyfill them from Node so runtime-agnostic modules (e.g.
// lib/maintenance.ts) work in both node and jsdom test environments.
if (typeof globalThis.TextEncoder === "undefined" || typeof globalThis.TextDecoder === "undefined") {
  const util = require("util")
  if (typeof globalThis.TextEncoder === "undefined") globalThis.TextEncoder = util.TextEncoder
  if (typeof globalThis.TextDecoder === "undefined") globalThis.TextDecoder = util.TextDecoder
}
if (!globalThis.crypto || !globalThis.crypto.subtle) {
  try {
    Object.defineProperty(globalThis, "crypto", {
      value: require("node:crypto").webcrypto,
      configurable: true,
      writable: true,
    })
  } catch {
    // ignore: tests that need Web Crypto install it themselves
  }
}

// jsdom does not implement these Pointer Events / scroll APIs that Radix UI relies on
if (typeof Element !== "undefined") {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {}
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {}
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {}
  }
}

// Mock window.matchMedia
if (typeof window !== "undefined") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: jest.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(), // deprecated
      removeListener: jest.fn(), // deprecated
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  })
}
