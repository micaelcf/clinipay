import Type from "typebox";
import { Compile } from "typebox/compile";

import { decimalToMonthlyRate, postLenderJson, unrecognisedResponse } from "../lender-http";
import type { LenderAdapterDeps, LenderPort, LenderResult } from "../lender.port";

const DunaApproval = Compile(
  Type.Object({
    decision: Type.Literal("accept"),
    amount: Type.Integer({ minimum: 0 }),
    monthlyRatePct: Type.Number({ minimum: 0 }),
    installments: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 1 }),
  }),
);

const DunaRefusal = Compile(
  Type.Object({ decision: Type.Literal("reject"), reason: Type.Literal("risk") }),
);

/** Duna: `amount` in cents, rate as a percent number (`2.19`). */
export function createDunaAdapter(deps: LenderAdapterDeps): LenderPort {
  return {
    code: "DUNA",
    termsMonths: [12, 24, 36],
    async preApprove(req, signal): Promise<LenderResult> {
      const body = await postLenderJson(
        deps,
        "/duna/credit-check",
        { taxId: req.cpf, amount: req.treatmentAmountCents, scenario: req.scenario },
        signal,
      );
      if (DunaApproval.Check(body)) {
        return {
          kind: "APPROVED",
          approvedCents: body.amount,
          monthlyRate: decimalToMonthlyRate(body.monthlyRatePct, "PERCENT"),
          termsMonths: body.installments,
        };
      }
      if (DunaRefusal.Check(body)) {
        return { kind: "REFUSED", reason: "PROFILE_NOT_ELIGIBLE", maxApprovableCents: null };
      }
      throw unrecognisedResponse("DUNA");
    },
  };
}
