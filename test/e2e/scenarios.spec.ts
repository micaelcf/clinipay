import type { Page } from "@playwright/test";

import { expect, journeyTest as test } from "./support/fixtures";
import { LENDERS, lenderCard, offerRows } from "./support/journey";
import type { Patient } from "./support/patient";
import {
  fillContactStep,
  fillFinancialStep,
  fillPatientStep,
  FORCED_SCENARIOS,
  reviewAndSubmit,
  scenarioRadio,
} from "./support/signup";

/** Signs up through the picker, checking it offers every forced scenario, and runs `scenario`. */
async function runScenario(
  page: Page,
  patient: Patient,
  scenario: (typeof FORCED_SCENARIOS)[number],
) {
  await page.goto("/cadastro/paciente");
  await fillPatientStep(page, patient);
  await page.getByRole("button", { name: "Próximo" }).click();
  await fillContactStep(page, patient);
  await page.getByRole("button", { name: "Próximo" }).click();
  await fillFinancialStep(page, patient);

  const picker = page.getByRole("radiogroup", { name: "Cenário de simulação" });
  await expect(picker).toBeVisible();
  for (const forced of FORCED_SCENARIOS) await expect(scenarioRadio(page, forced)).toBeVisible();

  await scenarioRadio(page, scenario).check();
  await reviewAndSubmit(page);
}

const offersHeading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Compare as ofertas e escolha a melhor" });

test.describe("forced scenarios", () => {
  test("ALL_APPROVE ends with four approvals and their offers", async ({ page, patient }) => {
    await runScenario(page, patient, "ALL_APPROVE");
    for (const { name } of LENDERS) await expect(lenderCard(page, name)).toContainText("aprovada");
    await expect(offersHeading(page)).toBeVisible();
    for (const { code } of LENDERS) await expect(offerRows(page, code)).toHaveCount(3);
  });

  test("DUNA_FAILS ends with Duna unavailable and the others' offers", async ({
    page,
    patient,
  }) => {
    await runScenario(page, patient, "DUNA_FAILS");
    for (const name of ["Aurora", "Boreal", "Cedro"] as const) {
      await expect(lenderCard(page, name)).toContainText("aprovada");
    }
    const duna = lenderCard(page, "Duna");
    await expect(duna).toContainText("indisponível");
    await expect(duna).toContainText("a financeira teve uma falha ao responder");
    await expect(offersHeading(page)).toBeVisible();
    for (const code of ["AURORA", "BOREAL", "CEDRO"] as const) {
      await expect(offerRows(page, code)).toHaveCount(3);
    }
    await expect(offerRows(page, "DUNA")).toHaveCount(0);
  });

  test("DUNA_TIMES_OUT ends with Duna past the deadline and the others' offers", async ({
    page,
    patient,
  }) => {
    await runScenario(page, patient, "DUNA_TIMES_OUT");
    for (const name of ["Aurora", "Boreal", "Cedro"] as const) {
      await expect(lenderCard(page, name)).toContainText("aprovada");
    }
    const duna = lenderCard(page, "Duna");
    await expect(duna).toContainText("indisponível");
    await expect(duna).toContainText("sem resposta dentro do prazo");
    await expect(offersHeading(page)).toBeVisible();
    for (const code of ["AURORA", "BOREAL", "CEDRO"] as const) {
      await expect(offerRows(page, code)).toHaveCount(3);
    }
    await expect(offerRows(page, "DUNA")).toHaveCount(0);
  });

  test("NONE_APPROVE ends with four refusals and the no-offer panel", async ({ page, patient }) => {
    await runScenario(page, patient, "NONE_APPROVE");
    for (const { name } of LENDERS) await expect(lenderCard(page, name)).toContainText("recusada");
    await expect(
      page.getByRole("heading", { level: 1, name: "Nenhuma oferta desta vez" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Nenhuma financeira aprovou/ })).toBeVisible();
    await expect(offerRows(page)).toHaveCount(0);
  });
});
