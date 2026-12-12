import type { Locator, Page } from "@playwright/test";

import { expect, journeyTest as test } from "./support/fixtures";
import { LENDERS, lenderCard, type LenderName, STATUS_WORDS } from "./support/journey";
import { signUp } from "./support/signup";

/** The one state word a card shows; fails when it shows none or several. */
async function statusWordOf(card: Locator): Promise<(typeof STATUS_WORDS)[number]> {
  const text = await card.innerText();
  const shown = STATUS_WORDS.filter((word) => text.includes(word));
  expect(shown, `card text "${text}"`).toHaveLength(1);
  return shown[0];
}

async function statusWords(page: Page): Promise<Record<LenderName, string>> {
  const words = {} as Record<LenderName, string>;
  for (const { name } of LENDERS) words[name] = await statusWordOf(lenderCard(page, name));
  return words;
}

test.describe("consultation page", () => {
  test("shows four lender cards", async ({ page, patient }) => {
    await signUp(page, patient, "DUNA_FAILS");

    const cards = page.getByRole("status", { name: /^(Aurora|Boreal|Cedro|Duna)$/ });
    await expect(cards).toHaveCount(4);
    await statusWords(page);

    // Settled: Aurora, Boreal and Cedro approve this patient; Duna's forced failure is "indisponível".
    for (const name of ["Aurora", "Boreal", "Cedro"] as const) {
      await expect(lenderCard(page, name)).toContainText("aprovada");
    }
    await expect(lenderCard(page, "Duna")).toContainText("indisponível");
    await expect(cards).toHaveCount(4);
    expect(await statusWords(page)).toEqual({
      Aurora: "aprovada",
      Boreal: "aprovada",
      Cedro: "aprovada",
      Duna: "indisponível",
    });
  });

  test("keeps the cards updating by polling when the live stream fails", async ({
    page,
    patient,
  }) => {
    // Every SSE connection is refused, as by a proxy that doesn't pass event streams.
    await page.route("**/api/consultations/*/events", (route) =>
      route.fulfill({ status: 503, contentType: "text/plain", body: "Service Unavailable" }),
    );
    await signUp(page, patient, "ALL_APPROVE");

    const notice = page.getByText("Conexão ao vivo instável: atualizando a cada 2 segundos.");
    await expect(notice).toBeVisible();
    for (const { name } of LENDERS) await expect(lenderCard(page, name)).toContainText("aprovada");
    // Settled: nothing left to refresh, so the notice goes.
    await expect(notice).toHaveCount(0);
  });

  test("updates cards live", async ({ page, patient }) => {
    await signUp(page, patient, "NORMAL");
    const url = page.url();
    const navigations: string[] = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    // A marker on this document: a reload (or full navigation) would drop it.
    await page.evaluate(() => document.documentElement.setAttribute("data-e2e-same-document", ""));
    await expect(lenderCard(page, "Duna")).toContainText("consultando");

    await expect(lenderCard(page, "Aurora")).not.toContainText("consultando", { timeout: 9_000 });
    await expect(lenderCard(page, "Duna")).toContainText("consultando", { timeout: 1 });

    expect(navigations).toEqual([]);
    expect(page.url()).toBe(url);
    await expect(page.locator("html")).toHaveAttribute("data-e2e-same-document", "");
  });

  test("restores state on reload", async ({ page, patient }) => {
    // Duna answers after the 10 s deadline: the page stays mid-consultation for ~10 s.
    await signUp(page, patient, "DUNA_TIMES_OUT");
    for (const name of ["Aurora", "Boreal", "Cedro"] as const) {
      await expect(lenderCard(page, name)).not.toContainText("consultando", { timeout: 9_000 });
    }
    await expect(lenderCard(page, "Duna")).toContainText("consultando", { timeout: 1 });
    const before = await statusWords(page);

    await page.reload();
    await expect(page.getByRole("status", { name: /^(Aurora|Boreal|Cedro|Duna)$/ })).toHaveCount(4);
    expect(await statusWords(page)).toEqual(before);

    // Still live after the reload: Duna's card moves on when the deadline passes.
    await expect(lenderCard(page, "Duna")).toContainText("indisponível");
    await expect(lenderCard(page, "Duna")).toContainText("sem resposta dentro do prazo");
  });
});
