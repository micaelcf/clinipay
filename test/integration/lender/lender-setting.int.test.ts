import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { lenderAttemptRepository } from "#/server/modules/lender/lender-attempt.repository";
import { lenderSettingService } from "#/server/modules/lender/lender-setting.service";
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

describe("lender kill switch", () => {
  it("skips a disabled lender without calling it", async () => {
    await lenderSettingService.setEnabled({ lender: "DUNA", enabled: false, actor: "teste" });

    const disabledId = await createConsultation({}, "NORMAL");
    await waitSettled(disabledId);
    expect(await dunaAttemptOf(disabledId)).toMatchObject({
      status: "UNAVAILABLE",
      reason: "DISABLED",
      calledAt: null,
    });

    await lenderSettingService.setEnabled({ lender: "DUNA", enabled: true, actor: "teste" });

    const enabledId = await createConsultation({}, "NORMAL");
    const duna = await waitFor(
      () => dunaAttemptOf(enabledId),
      (row) => row.status !== "PENDING" || row.calledAt !== null,
    );
    expect(duna.calledAt).not.toBeNull();
    expect(duna.reason).not.toBe("DISABLED");
  });
});
