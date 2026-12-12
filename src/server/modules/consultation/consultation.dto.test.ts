import { describe, expect, it } from "vite-plus/test";

import type { AttemptReason, AttemptStatus, LenderCode, QuoteStatus } from "#/lib/enums";

import { type ConsultationViewRows, toConsultationPublicView } from "./consultation.dto";

const CREATED = new Date("2026-10-28T12:00:00.000Z");

type AttemptRow = ConsultationViewRows["attempts"][number];
type OfferRow = ConsultationViewRows["offers"][number];

function attempt(
  lender: LenderCode,
  status: AttemptStatus,
  reason: AttemptReason | null = null,
  maxApprovableCents: number | null = null,
): AttemptRow {
  const approved = status === "APPROVED";
  return {
    lender,
    status,
    reason,
    approvedCents: approved ? 1_000_000 : null,
    monthlyRate: approved ? "0.024900" : null,
    maxApprovableCents,
    settledAt: status === "PENDING" ? null : CREATED,
  };
}

function offer(lender: LenderCode, termMonths: number): OfferRow {
  return {
    id: `0190f0a0-0000-7000-8000-${String(termMonths).padStart(12, "0")}`,
    lender,
    approvedCents: 1_000_000,
    requestedCents: 1_000_000,
    monthlyRate: "0.024900",
    termMonths,
    installmentCents: 97_428,
    totalCents: 1_169_136,
  };
}

function rows(input: {
  quoteStatus: QuoteStatus;
  attempts: AttemptRow[];
  offers?: OfferRow[];
  chosenOfferId?: string | null;
  treatmentAmountCents?: number;
}): ConsultationViewRows {
  return {
    consultation: {
      id: "0190f0a0-0000-7000-8000-000000000001",
      quoteStatus: input.quoteStatus,
      createdAt: CREATED,
      deadlineAt: new Date(CREATED.getTime() + 10_000),
      settledAt: input.quoteStatus === "SETTLED" ? CREATED : null,
      treatmentAmountCents: input.treatmentAmountCents ?? 1_000_000,
      simulationScenario: "NORMAL",
      chosenOfferId: input.chosenOfferId ?? null,
      chosenAt: input.chosenOfferId ? CREATED : null,
    },
    patientFullName: "Maria da Silva",
    attempts: input.attempts,
    offers: input.offers ?? [],
  };
}

const allRefused = (hints: Array<number | null>): AttemptRow[] =>
  (["AURORA", "BOREAL", "CEDRO", "DUNA"] as const).map((lender, index) =>
    attempt(lender, "REFUSED", "AMOUNT_ABOVE_LIMIT", hints[index] ?? null),
  );

describe("consultation public view", () => {
  it("derives the journey status", () => {
    const auroraOffer = offer("AURORA", 12);

    const chosen = rows({
      quoteStatus: "QUOTING",
      attempts: [attempt("AURORA", "APPROVED"), attempt("DUNA", "PENDING")],
      offers: [auroraOffer],
      chosenOfferId: auroraOffer.id,
    });
    expect(toConsultationPublicView(chosen).journeyStatus).toBe("CHOSEN");

    const offers = rows({
      quoteStatus: "QUOTING",
      attempts: [attempt("AURORA", "APPROVED"), attempt("DUNA", "PENDING")],
      offers: [auroraOffer],
    });
    expect(toConsultationPublicView(offers).journeyStatus).toBe("OFFERS");

    const noOffer = rows({ quoteStatus: "SETTLED", attempts: allRefused([]) });
    expect(toConsultationPublicView(noOffer).journeyStatus).toBe("NO_OFFER");

    const quoting = rows({
      quoteStatus: "QUOTING",
      attempts: [attempt("AURORA", "REFUSED", "AMOUNT_ABOVE_LIMIT"), attempt("BOREAL", "PENDING")],
    });
    expect(toConsultationPublicView(quoting).journeyStatus).toBe("QUOTING");
  });

  it("suggests the highest usable hint", () => {
    // Hints at or above the requested amount and below the 100 000 minimum are unusable.
    const mixed = rows({
      quoteStatus: "SETTLED",
      treatmentAmountCents: 1_000_000,
      attempts: allRefused([500_000, 700_000, 1_000_000, 99_999]),
    });
    expect(toConsultationPublicView(mixed).suggestion).toEqual({ treatmentAmountCents: 700_000 });

    const atMinimum = rows({
      quoteStatus: "SETTLED",
      treatmentAmountCents: 1_000_000,
      attempts: allRefused([100_000, null, null, null]),
    });
    expect(toConsultationPublicView(atMinimum).suggestion).toEqual({
      treatmentAmountCents: 100_000,
    });

    const noUsableHint = rows({
      quoteStatus: "SETTLED",
      treatmentAmountCents: 1_000_000,
      attempts: allRefused([1_200_000, 99_999, null, null]),
    });
    expect(toConsultationPublicView(noUsableHint).suggestion).toBeNull();

    const withOffer = rows({
      quoteStatus: "SETTLED",
      treatmentAmountCents: 1_000_000,
      attempts: [
        attempt("AURORA", "REFUSED", "AMOUNT_ABOVE_LIMIT", 500_000),
        attempt("BOREAL", "APPROVED"),
      ],
      offers: [offer("BOREAL", 12)],
    });
    expect(toConsultationPublicView(withOffer).suggestion).toBeNull();
  });

  it("keeps lender refusal limits out of the attempts", () => {
    // Aurora's NORMAL limit is the income × 10: the public view must not carry it.
    const view = toConsultationPublicView(
      rows({
        quoteStatus: "SETTLED",
        treatmentAmountCents: 2_400_000,
        attempts: [
          attempt("AURORA", "REFUSED", "AMOUNT_ABOVE_LIMIT", 2_345_670),
          attempt("BOREAL", "APPROVED"),
          attempt("CEDRO", "REFUSED", "AMOUNT_ABOVE_LIMIT", 2_000_000),
        ],
        offers: [offer("BOREAL", 12)],
      }),
    );
    for (const item of view.attempts) expect(item).not.toHaveProperty("maxApprovableCents");
    expect(JSON.stringify(view)).not.toMatch(/2345670|2000000/);
  });
});
