import Type from "typebox";

import { SIMULATION_SCENARIOS, type LenderCode, type SimulationScenario } from "#/lib/enums";

/** Request fields every simulated lender shares. */
export const ScenarioSchema = Type.Union(SIMULATION_SCENARIOS.map((value) => Type.Literal(value)));
export const CpfDigitsSchema = Type.String({ pattern: "^\\d{11}$" });

export type SimulatorContext = { readonly dunaFailureRate: number; readonly random: () => number };

/** Unscaled latency bounds in ms; the simulator draws uniformly in `[minMs, maxMs]`. */
export type LatencyRange = { readonly minMs: number; readonly maxMs: number };

/**
 * What a lender does under a scenario: `RULE` applies its own rule, `APPROVE`/`REFUSE` force
 * the lender's own approval/refusal answer, `FAIL` forces an HTTP 500.
 */
export type SimulatedOutcome = "RULE" | "APPROVE" | "REFUSE" | "FAIL";

export type ScenarioBehaviour = {
  readonly outcome: SimulatedOutcome;
  readonly latency: LatencyRange;
};

/** One HTTP answer of a simulated lender. */
export type SimulatorReply = { readonly status: 200 | 201 | 500; readonly body: object };

/** A lender's answer per outcome (lookup table; `FAIL` is always {@link FAILURE_REPLY}). */
export type LenderAnswers<Body> = Record<
  SimulatedOutcome,
  (body: Body, context: SimulatorContext) => SimulatorReply
>;

export const FAILURE_REPLY: SimulatorReply = { status: 500, body: { error: "internal" } };

/** Catalogue latencies (`NORMAL`). */
const NORMAL_LATENCY: Record<LenderCode, LatencyRange> = {
  AURORA: { minMs: 500, maxMs: 1_500 },
  BOREAL: { minMs: 2_000, maxMs: 5_000 },
  CEDRO: { minMs: 1_000, maxMs: 3_000 },
  DUNA: { minMs: 4_000, maxMs: 15_000 },
};

type Override = Partial<ScenarioBehaviour>;

/** Forced outcomes must answer before the deadline every time, so Duna's latency is capped at 8 s. */
const DUNA_FORCED_LATENCY = { minMs: 4_000, maxMs: 8_000 };

/** Every cell not listed follows the lender's `NORMAL` behaviour. */
const OVERRIDES: Record<SimulationScenario, Partial<Record<LenderCode, Override>>> = {
  NORMAL: {},
  ALL_APPROVE: {
    AURORA: { outcome: "APPROVE" },
    BOREAL: { outcome: "APPROVE" },
    CEDRO: { outcome: "APPROVE" },
    DUNA: { outcome: "APPROVE", latency: DUNA_FORCED_LATENCY },
  },
  DUNA_FAILS: { DUNA: { outcome: "FAIL", latency: DUNA_FORCED_LATENCY } },
  DUNA_TIMES_OUT: { DUNA: { latency: { minMs: 12_000, maxMs: 15_000 } } },
  NONE_APPROVE: {
    AURORA: { outcome: "REFUSE" },
    BOREAL: { outcome: "REFUSE" },
    CEDRO: { outcome: "REFUSE" },
    DUNA: { outcome: "REFUSE", latency: DUNA_FORCED_LATENCY },
  },
};

export function scenarioBehaviour(
  lender: LenderCode,
  scenario: SimulationScenario,
): ScenarioBehaviour {
  return { outcome: "RULE", latency: NORMAL_LATENCY[lender], ...OVERRIDES[scenario][lender] };
}
