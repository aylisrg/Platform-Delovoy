// Watchdog «всплеск 5xx» (2026-12-23): сканеры дёргают GET /api/auth/signin/<x>,
// Auth.js уводил их на встроенную /api/auth/error?error=Configuration, а та
// отвечает 500. Гоняем настоящий обработчик Auth.js с нашим authConfig.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Auth } from "@auth/core";
import Credentials from "@auth/core/providers/credentials";
import { authConfig } from "../auth.config";

function get(path: string): Promise<Response> {
  return Auth(new Request(`http://localhost${path}`), {
    ...(authConfig as object),
    basePath: "/api/auth",
    secret: "test-secret",
    trustHost: true,
    providers: [Credentials({ authorize: () => null })],
  }) as Promise<Response>;
}

describe("Auth.js — мусорные запросы не дают 5xx", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it.each([
    "/api/auth/signin/credentials",
    "/api/auth/callback/credentials",
    "/api/auth/error?error=Configuration",
  ])("GET %s → редирект на /auth/signin", async (path) => {
    const res = await get(path);

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!, "http://localhost");
    expect(location.pathname).toBe("/auth/signin");
    expect(location.searchParams.get("error")).toBe("Configuration");
  });
});
