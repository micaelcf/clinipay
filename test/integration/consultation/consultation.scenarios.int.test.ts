import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type { LenderCode, SimulationScenario } from "#/lib/enums";
import type { ConsultationPublicView } from "#/server/modules/consultation/consultation.dto";
import { createWorker } from "#/server/worker";

import { closeTestApp, testLenderRegistry } from "../setup/app-fetch";
import { createConsultation, waitSettled } from "./consultation-client";

const RUNS = 20;
/**
 * Consultations in flight at once. Forced Duna answers 400 ms inside the 2 s test deadline; with
 * all 20 (80 lender calls) at once, queue pickup on a 4-vCPU CI runner ate that margin.
 */
const BATCH = 10;

const worker = createWorker({ lenderRegistry: testLenderRegistry });
beforeAll(() => worker.start());
afterAll(async () => {
  await worker.stop();
  await closeTestApp();
});

const attemptOf = (view: ConsultationPublicView, lender: LenderCode) =>
  view.attempts.find((attempt) => attempt.lender === lender);

/** What each forced scenario guarantees for every single consultation. */
type ForcedScenario = Exclude<SimulationScenario, "NORMAL">;

const FORCED: readonly ForcedScenario[] = [
  "ALL_APPROVE",
  "DUNA_FAILS",
  "DUNA_TIMES_OUT",
  "NONE_APPROVE",
];

const GUARANTEES: Record<ForcedScenario, (view: ConsultationPublicView) => void> = {
  ALL_APPROVE: (view) => {
    expect(view.attempts.map((attempt) => attempt.status)).toEqual([
      "APPROVED",
      "APPROVED",
      "APPROVED",
      "APPROVED",
    ]);
  },
  DUNA_FAILS: (view) => {
    expect(attemptOf(view, "DUNA")).toMatchObject({
      status: "UNAVAILABLE",
      reason: "LENDER_ERROR",
    });
  },
  DUNA_TIMES_OUT: (view) => {
    expect(attemptOf(view, "DUNA")).toMatchObject({ status: "UNAVAILABLE", reason: "TIMEOUT" });
  },
  NONE_APPROVE: (view) => {
    expect(view.offers).toEqual([]);
    expect(view.journeyStatus).toBe("NO_OFFER");
  },
};

describe("forced scenarios", () => {
  it("each forced scenario holds 20 of 20", async () => {
    for (const scenario of FORCED) {
      // One scenario at a time, its consultations in batches.
      const views: ConsultationPublicView[] = [];
      for (let started = 0; started < RUNS; started += BATCH) {
        const ids = await Promise.all(
          Array.from({ length: BATCH }, () => createConsultation({}, scenario)),
        );
        views.push(...(await Promise.all(ids.map((id) => waitSettled(id)))));
      }
      expect(views).toHaveLength(RUNS);
      for (const view of views) {
        expect(view.simulationScenario).toBe(scenario);
        GUARANTEES[scenario](view);
      }
    }
  });
});
