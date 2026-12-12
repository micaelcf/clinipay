import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

// Every NORMAL Duna call fails. Set before any app module reads the env (dynamic imports below).
process.env.SIMULATOR_DUNA_FAILURE_RATE = "1";

const { BREAKER } = await import("#/server/modules/lender/circuit-breaker");
const { lenderAttemptRepository } =
  await import("#/server/modules/lender/lender-attempt.repository");
const { lenderAttemptService } = await import("#/server/modules/lender/lender-attempt.service");
const { createWorker } = await import("#/server/worker");
const { closeTestApp, testLenderRegistry } = await import("../setup/app-fetch");
const { createConsultation, sleep, waitSettled } =
  await import("../consultation/consultation-client");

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

/** When the newest failing Duna call that opened the circuit started (ms epoch). */
let lastFailedCallAt: number | null = null;

/** Opens Duna's circuit with 20 failing NORMAL consultations, unless an earlier test did. */
async function openDunaCircuit(): Promise<number> {
  if (lastFailedCallAt !== null) return lastFailedCallAt;
  const ids = await Promise.all(
    Array.from({ length: BREAKER.windowSize }, () => createConsultation({}, "NORMAL")),
  );
  await Promise.all(ids.map((id) => waitSettled(id)));
  const dunas = await Promise.all(ids.map(dunaAttemptOf));
  for (const duna of dunas) {
    expect(duna.status).toBe("UNAVAILABLE");
    expect(duna.calledAt).not.toBeNull();
  }
  expect((await lenderAttemptService.breakerStates()).DUNA).toBe("OPEN");
  lastFailedCallAt = Math.max(...dunas.map((duna) => duna.calledAt?.getTime() ?? 0));
  return lastFailedCallAt;
}

describe("Duna circuit breaker", () => {
  it("skips a lender whose circuit is open", async () => {
    await openDunaCircuit();

    const id = await createConsultation({}, "NORMAL");
    await waitSettled(id);

    const duna = await dunaAttemptOf(id);
    expect(duna).toMatchObject({ status: "UNAVAILABLE", reason: "CIRCUIT_OPEN", calledAt: null });
  });

  it(
    "lets exactly one probe through after 30 s",
    // Waits out the 30 s open period on purpose.
    { timeout: 90_000 },
    async () => {
      const openedAt = await openDunaCircuit();
      await sleep(Math.max(0, openedAt + BREAKER.openMs + 500 - Date.now()));
      expect((await lenderAttemptService.breakerStates()).DUNA).toBe("HALF_OPEN");

      const ids = await Promise.all([
        createConsultation({}, "NORMAL"),
        createConsultation({}, "NORMAL"),
      ]);
      await Promise.all(ids.map((id) => waitSettled(id)));

      const dunas = await Promise.all(ids.map(dunaAttemptOf));
      const probes = dunas.filter((duna) => duna.breakerProbe);
      expect(probes).toHaveLength(1);
      expect(probes[0]?.calledAt).not.toBeNull();
      const skipped = dunas.filter((duna) => !duna.breakerProbe);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toMatchObject({
        status: "UNAVAILABLE",
        reason: "CIRCUIT_OPEN",
        calledAt: null,
      });
    },
  );
});
