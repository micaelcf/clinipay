import { Elysia } from "elysia";

import type { LenderCode, SimulationScenario } from "#/lib/enums";
import { env } from "#/server/infra/env/server-env";

import { AuroraRequestSchema, auroraAnswers } from "./aurora.simulator";
import { BorealRequestSchema, borealAnswers } from "./boreal.simulator";
import { DunaRequestSchema, dunaAnswers } from "./duna.simulator";
import { CedroRequestSchema, cedroAnswers } from "./cedro.simulator";
import { drawLatencyMs, sleepUnlessAborted } from "./latency";
import { type LenderAnswers, scenarioBehaviour, type SimulatorContext } from "./scenario";

export type SimulatorOptions = {
  timeScale: number;
  dunaFailureRate: number;
  random?: () => number;
};

/** nginx's "client closed request": the caller aborted before the simulated latency elapsed. */
const CLIENT_CLOSED_REQUEST = 499;

/**
 * The four simulated lenders (`docs/API.md` § Lender simulator): each waits its scenario latency
 * × `timeScale` (stopping early when the caller aborts), then answers per `scenario.ts`.
 */
export function createSimulatorPlugin(opts: SimulatorOptions) {
  const context: SimulatorContext = {
    dunaFailureRate: opts.dunaFailureRate,
    random: opts.random ?? Math.random,
  };

  async function answer<Body>(
    lender: LenderCode,
    scenario: SimulationScenario,
    body: Body,
    signal: AbortSignal,
    answers: LenderAnswers<Body>,
  ): Promise<Response> {
    const behaviour = scenarioBehaviour(lender, scenario);
    const latencyMs = drawLatencyMs(behaviour.latency, opts.timeScale, context.random);
    if (!(await sleepUnlessAborted(latencyMs, signal))) {
      return new Response(null, { status: CLIENT_CLOSED_REQUEST });
    }
    const reply = answers[behaviour.outcome](body, context);
    return Response.json(reply.body, { status: reply.status });
  }

  return new Elysia({ prefix: "/simulator/lenders" })
    .post("/aurora/pre-approvals", { body: AuroraRequestSchema }, ({ body, request }) =>
      answer("AURORA", body.cenario, body, request.signal, auroraAnswers),
    )
    .post("/boreal/v2/quotes", { body: BorealRequestSchema }, ({ body, request }) =>
      answer("BOREAL", body.scenario, body, request.signal, borealAnswers),
    )
    .post("/cedro/analises", { body: CedroRequestSchema }, ({ body, request }) =>
      answer("CEDRO", body.cenario, body, request.signal, cedroAnswers),
    )
    .post("/duna/credit-check", { body: DunaRequestSchema }, ({ body, request }) =>
      answer("DUNA", body.scenario, body, request.signal, dunaAnswers),
    );
}

export const simulatorPlugin = createSimulatorPlugin({
  timeScale: env.SIMULATOR_TIME_SCALE,
  dunaFailureRate: env.SIMULATOR_DUNA_FAILURE_RATE,
});
