import { describe, expect, it } from "vite-plus/test";

import type { OfferView } from "#/server/modules/consultation/consultation.dto";

import { groupOffersByLender, sortOffers } from "./sort-offers";

function offer(
  lender: OfferView["lender"],
  termMonths: number,
  installmentCents: number,
  totalCents: number,
): OfferView {
  return {
    id: `${lender}-${termMonths}`,
    lender,
    approvedCents: 1_000_000,
    requestedCents: 1_000_000,
    approvedBelowRequested: false,
    monthlyRate: "0.024900",
    termMonths,
    installmentCents,
    totalCents,
  };
}

/** API order (lender, then term), with ties on installment and on total across lenders. */
const OFFERS: OfferView[] = [
  offer("AURORA", 6, 181_000, 1_086_000),
  offer("AURORA", 12, 97_428, 1_169_136),
  offer("BOREAL", 12, 56_000, 672_000),
  offer("BOREAL", 24, 30_000, 720_000),
  offer("CEDRO", 10, 97_428, 974_280),
  offer("DUNA", 24, 30_000, 720_000),
  offer("DUNA", 12, 30_000, 360_000),
];

const ids = (offers: OfferView[]) => offers.map((item) => item.id);

describe("sortOffers", () => {
  it("sorts by lowest installment", () => {
    expect(ids(sortOffers(OFFERS, "installment"))).toEqual([
      "BOREAL-24",
      "DUNA-12",
      "DUNA-24",
      "BOREAL-12",
      "AURORA-12",
      "CEDRO-10",
      "AURORA-6",
    ]);
  });

  it("sorts by lowest total", () => {
    expect(ids(sortOffers(OFFERS, "total"))).toEqual([
      "DUNA-12",
      "BOREAL-12",
      "BOREAL-24",
      "DUNA-24",
      "CEDRO-10",
      "AURORA-6",
      "AURORA-12",
    ]);
  });

  it("returns a copy and leaves the API order untouched", () => {
    const before = ids(OFFERS);
    sortOffers(OFFERS, "total");
    expect(ids(OFFERS)).toEqual(before);
  });
});

describe("groupOffersByLender", () => {
  const groups = (sort: "installment" | "total") =>
    groupOffersByLender(OFFERS, sort).map((group) => [group.lender, ids(group.offers)]);

  it("orders groups by their lowest installment, ties in lender order", () => {
    expect(groups("installment")).toEqual([
      ["BOREAL", ["BOREAL-24", "BOREAL-12"]],
      ["DUNA", ["DUNA-12", "DUNA-24"]],
      ["AURORA", ["AURORA-12", "AURORA-6"]],
      ["CEDRO", ["CEDRO-10"]],
    ]);
  });

  it("orders groups by their lowest total", () => {
    expect(groups("total")).toEqual([
      ["DUNA", ["DUNA-12", "DUNA-24"]],
      ["BOREAL", ["BOREAL-12", "BOREAL-24"]],
      ["CEDRO", ["CEDRO-10"]],
      ["AURORA", ["AURORA-6", "AURORA-12"]],
    ]);
  });

  it("returns no groups without offers", () => {
    expect(groupOffersByLender([], "installment")).toEqual([]);
  });
});
