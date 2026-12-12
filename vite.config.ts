import { availableParallelism } from "node:os";

import { defineConfig, lazyPlugins } from "vite-plus";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackStart } from "@tanstack/react-start/plugin/vite";

import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

const GENERATED = ["src/routeTree.gen.ts"];
/** CLI-owned shadcn components: not hand-edited, so not linted; still type-checked. */
const VENDORED = ["src/components/ui/**"];

/** Test-only values; never valid outside a test run. Password: "clinipay123". */
const testEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://clinipay:clinipay@localhost:5432/clinipay",
  PII_HMAC_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
  PII_ENCRYPTION_KEY: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
  BACKOFFICE_USERNAME: "operador",
  BACKOFFICE_PASSWORD_HASH:
    "scrypt:16384:8:1:/ZkED+vdbSEKKFPeGRJscA==:1bYZUC8c5Rsg/0PLPi+ZLwvaHEJAND5fCfpMTXzfNHcwBnTbQNJfWlHUUKotKPvlnuWp887pyFaWGORzEZvqiQ==",
  BACKOFFICE_SESSION_SECRET: "test-session-secret-at-least-32-chars!!",
  SIMULATION_CONTROLS: "true",
  SIMULATOR_TIME_SCALE: "0.2",
  CONSULTATION_DEADLINE_MS: "2000",
  SIMULATOR_DUNA_FAILURE_RATE: "0.3",
  // tslog prints nothing in tests; transports (the log-line assertions) still get every record.
  TSLOG_TYPE: "hidden",
  LENDER_BASE_URL: "http://localhost/api/simulator/lenders",
  GIT_SHA: "test-sha",
};

const config = defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: GENERATED,
  },
  lint: {
    ignorePatterns: [...GENERATED, ...VENDORED],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
    overrides: [
      {
        // Integration tests create data only through application code.
        files: ["test/integration/**/*.int.test.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: ["#/server/infra/db/client", "#/server/modules/*/db/*.table"],
                  message:
                    "Integration tests create and read data through services, repositories or the app, never the DB client or a table.",
                },
              ],
            },
          ],
        },
      },
      {
        // src/ runs on Node (vp dev, vp test) and Bun (containers); only scripts/ops may use Bun APIs.
        files: ["src/**/*.ts", "src/**/*.tsx"],
        rules: {
          "no-restricted-globals": [
            "error",
            { name: "Bun", message: "src/ must stay runtime-portable: use Web or node:* APIs." },
          ],
          "no-restricted-imports": [
            "error",
            {
              paths: [{ name: "bun", message: "src/ must stay runtime-portable." }],
              patterns: [{ group: ["bun:*"], message: "src/ must stay runtime-portable." }],
            },
          ],
        },
      },
    ],
  },
  resolve: { tsconfigPaths: true },
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
          env: testEnv,
        },
      },
      {
        test: {
          name: "integration",
          include: ["test/integration/**/*.int.test.ts"],
          env: testEnv,
          globalSetup: ["test/integration/setup/global-setup.ts"],
          setupFiles: ["test/integration/setup/file-db.setup.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // Each file runs a real worker and races a 2 s lender deadline; more files at once than
          // the machine carries starves the event loop enough that slow-but-valid lenders finalize
          // as TIMEOUT: at most 4 files, one per 2 CPUs (a 4-vCPU CI runner runs 2).
          maxWorkers: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
          // A project with its own maxWorkers needs its own group: units first, then integration.
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
  // Tests exercise server and isomorphic code only; the app plugins (Start, nitro, devtools) would boot a dev app.
  plugins: process.env.VITEST
    ? []
    : lazyPlugins(() => [
        devtools(),
        nitro({ preset: "bun" }),
        tailwindcss(),
        tanstackStart(),
        viteReact(),
        babel({ presets: [reactCompilerPreset()] }),
      ]),
});

export default config;
