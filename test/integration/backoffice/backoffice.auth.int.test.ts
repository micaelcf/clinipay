import { randomUUID } from "node:crypto";

import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appFetch, closeTestApp } from "../setup/app-fetch";
import { readProblem, uniqueCpf } from "../consultation/consultation-client";
import {
  backofficeFetch,
  login,
  PASSWORD,
  postLogin,
  sessionCookieOf,
  signedSessionCookie,
  USERNAME,
} from "./backoffice-client";

afterAll(closeTestApp);

/**
 * Every backoffice route except `POST /session`, each with an otherwise valid request, plus
 * requests that would fail validation: the session is checked first, so they get 401, not 422.
 */
const GUARDED_ROUTES: ReadonlyArray<{ method: string; path: string; body?: unknown }> = [
  { method: "GET", path: "/session" },
  { method: "DELETE", path: "/session" },
  { method: "GET", path: "/metrics/pipeline" },
  { method: "GET", path: "/metrics/lenders" },
  { method: "GET", path: "/metrics/abuse" },
  { method: "PUT", path: "/lenders/duna/switch", body: { enabled: true } },
  { method: "GET", path: "/lenders/switch-log" },
  { method: "GET", path: "/consultations" },
  { method: "GET", path: `/consultations/${randomUUID()}` },
  { method: "POST", path: "/consultations/search-by-cpf", body: { cpf: uniqueCpf() } },
  { method: "GET", path: "/throttle-events" },
  { method: "PUT", path: "/lenders/duna/switch", body: { enabled: "x" } },
  { method: "GET", path: "/consultations?nope=1" },
];

describe("backoffice session", () => {
  it("logs in with the configured credentials", async () => {
    const response = await postLogin(USERNAME, PASSWORD);
    expect(response.status).toBe(204);
    const setCookie = response.headers
      .getSetCookie()
      .find((line) => line.startsWith("bo_session="));
    expect(setCookie).toBeDefined();
    const attributes = (setCookie ?? "").split(";").map((part) => part.trim());
    expect(attributes).toContain("HttpOnly");
    expect(attributes).toContain("SameSite=Lax");
    expect(attributes).toContain("Max-Age=28800");

    const current = await backofficeFetch("/session", { cookie: sessionCookieOf(response) });
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual({ username: USERNAME });
  });

  it("refuses a wrong password without a session", async () => {
    const response = await postLogin(USERNAME, `${PASSWORD}-errada`);
    expect(response.status).toBe(401);
    expect((await readProblem(response)).code).toBe("INVALID_CREDENTIALS");
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("logs in over a stale or forged session cookie", async () => {
    // A browser can still hold a cookie signed with an old secret (or a forged one); the login
    // must replace it, not fail on it.
    const response = await appFetch(`http://localhost/api/backoffice/session`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "bo_session=operador%7C1.forged" },
      body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
    });

    expect(response.status).toBe(204);
    const current = await backofficeFetch("/session", { cookie: sessionCookieOf(response) });
    expect(current.status).toBe(200);
  });

  it("refuses every route without a valid session", async () => {
    const valid = await login();
    // Same signed cookie with a later expiry: the signature no longer matches.
    const tampered = valid.replace(/%7C\d+/, "%7C9999999999");
    expect(tampered).not.toBe(valid);
    const expired = await signedSessionCookie(`${USERNAME}|${Math.floor(Date.now() / 1000) - 60}`);
    const cases: ReadonlyArray<{ name: string; cookie?: string }> = [
      { name: "missing" },
      { name: "tampered", cookie: tampered },
      { name: "expired", cookie: expired },
    ];

    const outcomes: string[] = [];
    for (const route of GUARDED_ROUTES) {
      for (const { name, cookie } of cases) {
        const response = await backofficeFetch(route.path, {
          method: route.method,
          cookie,
          body: route.body,
        });
        const code = response.status === 401 ? (await readProblem(response)).code : "";
        outcomes.push(`${route.method} ${route.path} ${name}: ${response.status} ${code}`);
      }
    }
    expect(outcomes).toEqual(
      GUARDED_ROUTES.flatMap((route) =>
        cases.map(({ name }) => `${route.method} ${route.path} ${name}: 401 UNAUTHENTICATED`),
      ),
    );

    // The same table with the valid session is never refused (the routes exist and are guarded only).
    for (const route of GUARDED_ROUTES.filter((r) => r.method === "GET")) {
      const response = await backofficeFetch(route.path, { cookie: valid });
      expect([route.path, response.status]).not.toEqual([route.path, 401]);
    }
  });

  it("logs out", async () => {
    // A minimal cookie jar: Set-Cookie with Max-Age=0 removes the cookie.
    const jar = new Map<string, string>();
    const store = (response: Response) => {
      for (const line of response.headers.getSetCookie()) {
        const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
        const name = pair.slice(0, pair.indexOf("="));
        if (attributes.includes("Max-Age=0")) jar.delete(name);
        else jar.set(name, pair);
      }
    };
    const cookieHeader = () => [...jar.values()].join("; ") || undefined;

    store(await postLogin(USERNAME, PASSWORD));
    expect((await backofficeFetch("/session", { cookie: cookieHeader() })).status).toBe(200);

    const logout = await backofficeFetch("/session", { method: "DELETE", cookie: cookieHeader() });
    expect(logout.status).toBe(204);
    const cleared = logout.headers.getSetCookie().find((line) => line.startsWith("bo_session="));
    expect(cleared?.split(";").map((part) => part.trim())).toContain("Max-Age=0");
    store(logout);

    const after = await backofficeFetch("/session", { cookie: cookieHeader() });
    expect(after.status).toBe(401);
    expect((await readProblem(after)).code).toBe("UNAUTHENTICATED");
  });
});

// The env is read once at module load, so each case re-imports a fresh module graph (Elysia
// included, so the routes and the root share one Elysia instance) after stubbing it.
describe("backoffice session cookie over HTTP and HTTPS", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** The login Set-Cookie attributes of a fresh app module graph built from the current env. */
  async function loginAttributes(): Promise<string[]> {
    vi.resetModules();
    const { Elysia } = await import("elysia");
    const { backofficeCookieConfig } =
      await import("#/server/modules/backoffice/auth/backoffice-auth.plugin");
    const { backofficeRoutes } = await import("#/server/modules/backoffice/backoffice.routes");
    const app = new Elysia({ cookie: backofficeCookieConfig }).use(backofficeRoutes);
    const response = await app.handle(
      new Request("http://localhost/backoffice/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
      }),
    );
    expect(response.status).toBe(204);
    const header = response.headers.getSetCookie().find((line) => line.startsWith("bo_session="));
    return (header ?? "").split(";").map((part) => part.trim());
  }

  it("marks the session cookie Secure exactly when Caddy terminates TLS", async () => {
    // Plain-HTTP prod-parity deploy: no APP_DOMAIN, Caddy on :80; a Secure cookie would be dropped.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_DOMAIN", undefined);
    expect(await loginAttributes()).not.toContain("Secure");

    // APP_DOMAIN set: Caddy serves HTTPS for it, whatever NODE_ENV says.
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("APP_DOMAIN", "clinipay.example.com");
    expect(await loginAttributes()).toContain("Secure");
  });
});
