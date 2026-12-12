import type { LenderCode } from "#/lib/enums";
import { env } from "#/server/infra/env/server-env";

import { createAuroraAdapter } from "./aurora/aurora.adapter";
import { createBorealAdapter } from "./boreal/boreal.adapter";
import { createDunaAdapter } from "./duna/duna.adapter";
import { createCedroAdapter } from "./cedro/cedro.adapter";
import type { LenderAdapterDeps, LenderPort } from "./lender.port";

export type LenderRegistry = Readonly<Record<LenderCode, LenderPort>>;

export function createLenderRegistry(deps: LenderAdapterDeps): LenderRegistry {
  return {
    AURORA: createAuroraAdapter(deps),
    BOREAL: createBorealAdapter(deps),
    CEDRO: createCedroAdapter(deps),
    DUNA: createDunaAdapter(deps),
  };
}

export const lenderRegistry: LenderRegistry = createLenderRegistry({
  baseUrl: env.LENDER_BASE_URL,
  fetch: (input, init) => globalThis.fetch(input, init),
});
