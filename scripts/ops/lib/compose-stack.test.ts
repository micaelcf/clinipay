import { readFileSync } from "node:fs";

import { parse as parseDotenv } from "dotenv";
import Type, { type Static } from "typebox";
import { Compile } from "typebox/compile";
import { describe, expect, it } from "vite-plus/test";
import { parse as parseYaml } from "yaml";

import { runDeploy } from "./deploy-plan";
import type { Engine } from "./engine";
import { CONTAINER_CA_ROOT, DEV_CADDY_DATA } from "./local-ca";
import { prunePlan } from "./prune-plan";
import { createRunner, type Env, type Exec } from "./run";
import { TEST_ROOT_PEM } from "./test-ca.fixture";
import { devSetupPlan, runProdUp } from "./up-plan";

const SHA = "4f2d9c1e8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e";
const podman: Engine = { name: "podman", bin: "podman" };

const Scalar = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);
const PortEntry = Type.Union([
  Type.String(),
  Type.Number(),
  Type.Object({
    target: Type.Union([Type.String(), Type.Number()]),
    published: Type.Optional(Type.Union([Type.String(), Type.Number()])),
  }),
]);
const RawServiceSchema = Type.Object({
  ports: Type.Optional(Type.Array(PortEntry)),
  network_mode: Type.Optional(Type.String()),
  environment: Type.Optional(
    Type.Union([Type.Record(Type.String(), Scalar), Type.Array(Type.String())]),
  ),
});
const ComposeFile = Compile(
  Type.Object({ services: Type.Record(Type.String(), RawServiceSchema) }),
);
type RawService = Static<typeof RawServiceSchema>;
type Service = { ports: string[]; networkMode: string | null; environment: Map<string, string> };

function environmentEntries(raw: RawService["environment"]): Array<[string, string]> {
  if (raw === undefined) return [];
  if (Array.isArray(raw)) {
    return raw.map((line) => {
      const at = line.indexOf("=");
      return at === -1 ? [line, ""] : [line.slice(0, at), line.slice(at + 1)];
    });
  }
  return Object.entries(raw).map(([key, value]) => [key, value === null ? "" : String(value)]);
}

/** Compose's merge for the keys checked here: override `ports` append, `environment` keys win. */
function loadStack(files: readonly string[]): Map<string, Service> {
  const services = new Map<string, Service>();
  for (const file of files) {
    const parsed: unknown = parseYaml(readFileSync(file, "utf8"), { merge: true });
    if (!ComposeFile.Check(parsed)) throw new Error(`${file} is not a compose file`);
    for (const [name, raw] of Object.entries(parsed.services)) {
      const service: Service = services.get(name) ?? {
        ports: [],
        networkMode: null,
        environment: new Map(),
      };
      for (const entry of raw.ports ?? [])
        service.ports.push(
          typeof entry === "object" ? `${entry.published ?? ""}:${entry.target}` : String(entry),
        );
      service.networkMode = raw.network_mode ?? service.networkMode;
      for (const [key, value] of environmentEntries(raw.environment))
        service.environment.set(key, value);
      services.set(name, service);
    }
  }
  return services;
}

/** The `-f` files of one compose invocation. */
function composeFiles(argv: readonly string[]): string[] {
  return argv.flatMap((arg, i) => (argv[i - 1] === "-f" ? [arg] : []));
}

/** Every compose invocation `vp run up --prod` and a healthy `vp run deploy` make, with its env. */
async function prodComposeRuns(): Promise<{
  up: Array<{ argv: string[]; env: Env }>;
  deploy: Array<{ argv: string[]; env: Env }>;
}> {
  let calls: Array<{ argv: string[]; env: Env }> = [];
  const exec: Exec = async (argv, options) => {
    calls.push({ argv: [...argv], env: options.env ?? {} });
    const command = argv.join(" ");
    const stdout =
      command === "git rev-parse HEAD"
        ? `${SHA}\n`
        : command.endsWith(`cat ${CONTAINER_CA_ROOT}`)
          ? TEST_ROOT_PEM
          : "";
    return { exitCode: 0, stdout, stderr: "" };
  };
  const deps = {
    run: createRunner(exec, {}),
    engine: podman,
    fetch: async () => ({ status: 200, json: async () => ({ status: "ok", sha: SHA }) }),
    sleep: async () => {},
    env: {},
    log: () => {},
    readFile: async () => TEST_ROOT_PEM,
    trust: async () => true,
  };
  expect(await runProdUp(deps)).toBe(0);
  const up = calls.filter(({ argv }) => argv[1] === "compose");
  calls = [];
  expect(await runDeploy(deps)).toBe(0);
  const deploy = calls.filter(({ argv }) => argv[1] === "compose");
  return { up, deploy };
}

/** Every compose argv `vp run up --prod` and a healthy `vp run deploy` run. */
async function prodComposeCalls(): Promise<string[][]> {
  const { up, deploy } = await prodComposeRuns();
  return [...up, ...deploy].map(({ argv }) => argv);
}

/** `${NAME}`, `${NAME-}`, `${NAME:-}`, `${NAME?msg}`, `${NAME:?msg}`: from env, no literal default. */
const FROM_ENV_ONLY = /^\$\{[A-Za-z_]\w*(?::?-|:?\?[^}]*)?\}$/;
const CREDENTIAL_KEY = /PASSWORD|SECRET|TOKEN/i;
const URL_USERINFO = /:\/\/(?:\$\{[^}]*\}|[^\s:/@]+):(\$\{[^}]*\}|[^\s/@]+)@/g;

function literalCredentials(name: string, service: Service): string[] {
  const found: string[] = [];
  for (const [key, value] of service.environment) {
    if (CREDENTIAL_KEY.test(key) && !FROM_ENV_ONLY.test(value))
      found.push(`service ${name} sets ${key} to a literal in the prod stack`);
    for (const [, password] of value.matchAll(URL_USERINFO)) {
      if (!FROM_ENV_ONLY.test(password))
        found.push(`service ${name} has a literal password in ${key} in the prod stack`);
    }
  }
  return found;
}

/** A2 rule: in the prod stack only the proxy publishes host ports, and no credential is a literal. */
function prodStackViolations(stack: Map<string, Service>): string[] {
  return [...stack].flatMap(([name, service]) => [
    ...(name === "caddy"
      ? []
      : service.ports.map((port) => `service ${name} publishes ${port} in the prod stack`)),
    ...(service.networkMode === "host"
      ? [`service ${name} uses host networking in the prod stack`]
      : []),
    ...literalCredentials(name, service),
  ]);
}

/** `${NAME:-…${…` / `${NAME-…${…`: podman-compose < 1.6 ends the default at the first `}`. */
const NESTED_DEFAULT = /\$\{[A-Za-z_]\w*:?-[^}]*\$\{/;

/** Every string in a compose value, with the mapping key it sits under. */
function* keyedStrings(value: unknown, key: string): Generator<[string, string]> {
  if (typeof value === "string") yield [key, value];
  else if (Array.isArray(value)) for (const item of value) yield* keyedStrings(item, key);
  else if (typeof value === "object" && value !== null)
    for (const [child, item] of Object.entries(value)) yield* keyedStrings(item, child);
}

function nestedDefaults(file: string): string[] {
  const parsed: unknown = parseYaml(readFileSync(file, "utf8"), { merge: true });
  if (!ComposeFile.Check(parsed)) throw new Error(`${file} is not a compose file`);
  return Object.entries(parsed.services).flatMap(([name, raw]) =>
    [...keyedStrings(raw, name)]
      .filter(([, value]) => NESTED_DEFAULT.test(value))
      .map(([key]) => `service ${name} nests an interpolation inside a default in ${key}`),
  );
}

describe("compose stacks", () => {
  it("publishes only caddy and holds no literal credential in the prod stack", async () => {
    const calls = await prodComposeCalls();
    expect(calls.length).toBeGreaterThan(0);
    const fileSets = new Set(calls.map((argv) => composeFiles(argv).join(" ")));

    for (const files of fileSets) {
      const stack = loadStack(files.split(" "));
      expect(stack.get("caddy")?.ports.length ?? 0, files).toBeGreaterThan(0);
      expect(prodStackViolations(stack), files).toEqual([]);
    }
  });

  it("publishes Postgres for the dev flow with the credentials .env.example connects with", () => {
    const [postgresUp] = devSetupPlan(podman);
    const stack = loadStack(composeFiles(postgresUp));
    const postgres = stack.get("postgres");
    expect(postgres?.ports).toEqual([expect.stringMatching(/^\$\{POSTGRES_PORT:-5432\}:5432$/)]);

    // `vp run up` without a .env: compose falls back to each `${NAME:-default}`.
    const devValue = (key: string) =>
      (postgres?.environment.get(key) ?? "").replace(/^\$\{\w+:-([^}]*)\}$/, "$1");
    const example = parseDotenv(readFileSync(".env.example"));
    const url = new URL(example.DATABASE_URL ?? "");
    expect([url.username, url.password, url.pathname.slice(1), url.port]).toEqual([
      devValue("POSTGRES_USER"),
      devValue("POSTGRES_PASSWORD"),
      devValue("POSTGRES_DB"),
      "5432",
    ]);
    expect(devValue("POSTGRES_PASSWORD")).not.toBe("");
    expect([example.POSTGRES_USER, example.POSTGRES_PASSWORD, example.POSTGRES_DB]).toEqual([
      url.username,
      url.password,
      url.pathname.slice(1),
    ]);
  });

  it("runs Caddy on the ports it publishes, in both stacks", async () => {
    const [devUp] = devSetupPlan(podman);
    const prodFiles = composeFiles((await prodComposeCalls())[0] ?? []);
    // The public proxy listens on every host address; caddy-dev only on loopback (off the LAN).
    const stacks = [
      { proxy: "caddy", bind: "", stack: loadStack(prodFiles) },
      { proxy: "caddy-dev", bind: "127.0.0.1:", stack: loadStack(composeFiles(devUp)) },
    ];
    for (const { proxy, bind, stack } of stacks) {
      const service = stack.get(proxy);
      expect(service?.ports, proxy).toEqual([
        `${bind}\${HTTP_PORT:-8080}:\${HTTP_PORT:-8080}`,
        `${bind}\${HTTPS_PORT:-8443}:\${HTTPS_PORT:-8443}`,
      ]);
      // The Caddyfile's http_port/https_port: the same values the ports above publish.
      expect(service?.environment.get("HTTP_PORT"), proxy).toBe("${HTTP_PORT:-8080}");
      expect(service?.environment.get("HTTPS_PORT"), proxy).toBe("${HTTPS_PORT:-8443}");
    }
    expect(stacks[0]?.stack.has("caddy-dev")).toBe(false);
  });

  it("serves clinipay.localhost over HTTPS by default; dev keeps its CA in a bind mount", () => {
    const [devUp] = devSetupPlan(podman);
    expect(devUp).toContain("caddy-dev");
    const prod = loadStack(["compose.yaml"]);
    for (const name of ["caddy", "app", "worker"])
      expect(prod.get(name)?.environment.get("APP_DOMAIN"), name).toBe(
        "${APP_DOMAIN:-clinipay.localhost}",
      );
    expect(prod.get("caddy")?.environment.get("CADDY_TRUSTED_PROXIES")).toBeUndefined();

    const dev = loadStack(composeFiles(devUp)).get("caddy-dev");
    expect(dev?.environment.get("APP_DOMAIN")).toBe("clinipay.localhost");
    expect(dev?.environment.get("CADDY_UPSTREAM")).toBe(
      "${DEV_UPSTREAM_HOST:-host.containers.internal}:3000",
    );
    const raw = parseYaml(readFileSync("compose.dev.yaml", "utf8")) as {
      services: Record<string, { volumes?: string[]; extra_hosts?: string[] }>;
    };
    expect(raw.services["caddy-dev"]?.volumes).toContain(`./${DEV_CADDY_DATA}:/data`);
    expect(raw.services["caddy-dev"]?.extra_hosts).toEqual([
      "host.containers.internal:host-gateway",
    ]);
  });

  it("prod-parity Caddy shares caddy-dev's CA directory; deploy keeps the named volume", async () => {
    const raw = parseYaml(readFileSync("compose.yaml", "utf8")) as {
      services: Record<string, { volumes?: string[] }>;
      volumes: Record<string, unknown>;
    };
    expect(raw.services.caddy?.volumes).toContain("${CADDY_DATA:-caddy_data}:/data");
    expect(Object.keys(raw.volumes)).toContain("caddy_data");

    const { up, deploy } = await prodComposeRuns();
    const caddyStarts = (runs: Array<{ argv: string[]; env: Env }>) =>
      runs.filter(({ argv }) => argv.includes("up"));
    expect(caddyStarts(up).map(({ env }) => env.CADDY_DATA)).toEqual([`./${DEV_CADDY_DATA}`]);
    expect(caddyStarts(deploy).map(({ env }) => env.CADDY_DATA)).toEqual([undefined]);
  });

  it("never nests an interpolation inside a default", async () => {
    const calls = [
      ...(await prodComposeCalls()),
      ...devSetupPlan(podman),
      ...prunePlan(podman).commands,
    ];
    const files = new Set(
      calls.filter((argv) => argv[1] === "compose").flatMap((argv) => composeFiles(argv)),
    );
    expect([...files].sort()).toEqual(["compose.dev.yaml", "compose.yaml"]);

    for (const file of files) expect(nestedDefaults(file), file).toEqual([]);
  });
});
