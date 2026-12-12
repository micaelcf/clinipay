import Type, { type Static } from "typebox";

import {
  CpfDigitsSchema,
  FAILURE_REPLY,
  type LenderAnswers,
  ScenarioSchema,
  type SimulatorReply,
} from "./scenario";

/** Duna `POST /duna/credit-check`: `amount` in cents. */
export const DunaRequestSchema = Type.Object({
  taxId: CpfDigitsSchema,
  amount: Type.Integer({ minimum: 1 }),
  scenario: ScenarioSchema,
});
export type DunaRequest = Static<typeof DunaRequestSchema>;

const approve = (body: DunaRequest): SimulatorReply => ({
  status: 200,
  body: {
    decision: "accept",
    amount: body.amount,
    monthlyRatePct: 2.19,
    installments: [12, 24, 36],
  },
});

/** Rule: HTTP 500 with probability `dunaFailureRate`, else approve 100 %. */
export const dunaAnswers: LenderAnswers<DunaRequest> = {
  RULE: (body, { dunaFailureRate, random }) =>
    random() < dunaFailureRate ? FAILURE_REPLY : approve(body),
  APPROVE: approve,
  REFUSE: () => ({ status: 200, body: { decision: "reject", reason: "risk" } }),
  FAIL: () => FAILURE_REPLY,
};
