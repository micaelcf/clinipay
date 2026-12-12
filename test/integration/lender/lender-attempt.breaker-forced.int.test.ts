import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { BREAKER } from "#/server/modules/lender/circuit-breaker";
import { lenderAttemptRepository } from "#/server/modules/lender/lender-attempt.repository";
import { lenderAttemptService } from "#/server/modules/lender/lender-attempt.service";
import { createWorker } from "#/server/worker";

import { createConsultation, waitFor, waitSettled } from "../consultation/consultation-client";
import { closeTestApp, testLenderRegistry } from "../setup/app-fetch";

const worker = createWorker({ lenderRegistry: testLenderRegistry });
beforeAll(() => worker.start());
afterAll(async () => {
  await worker.stop();
  await closeTestApp();
});

async function dunaAttemptOf(consultationId: string) {
  const rows = await lenderAttemptRepository.listByConsultation(consultationId);
  const duna = rows.find((row) => row.lender === "DUNA");
  if (!duna) throw new Error("no Duna attempt");
  return duna;
}

describe("Duna circuit breaker", () => {
  it("ignores forced-scenario failures", async () => {
    const forced = await Promise.all(
      Array.from({ length: BREAKER.windowSize }, () => createConsultation({}, "DUNA_FAILS")),
    );
    await Promise.all(forced.map((id) => waitSettled(id)));
    // A full window of forced failures, each from a real call: forced attempts bypass the breaker
    // and are called. Under load a call may hit the 2 s test deadline before its HTTP 500: still a
    // forced failure, which the breaker must equally ignore. The exact LENDER_ERROR outcome
    // of DUNA_FAILS is consultation.scenarios.int.test.ts's claim.
    for (const duna of await Promise.all(forced.map(dunaAttemptOf))) {
      expect(duna.calledAt).not.toBeNull();
      expect(duna.status).toBe("UNAVAILABLE");
      expect(["LENDER_ERROR", "TIMEOUT"]).toContain(duna.reason);
    }
    expect((await lenderAttemptService.breakerStates()).DUNA).toBe("CLOSED");

    const id = await createConsultation({}, "NORMAL");

    const duna = await waitFor(
      () => dunaAttemptOf(id),
      (row) => row.status !== "PENDING" || row.calledAt !== null,
    );
    expect(duna.calledAt).not.toBeNull();
    expect(duna.reason).not.toBe("CIRCUIT_OPEN");
  });
});
