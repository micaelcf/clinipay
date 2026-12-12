import { describe, expect, it } from "vite-plus/test";

import { scenarioBehaviour } from "./scenario";

describe("simulator scenarios", () => {
  it("latency ranges follow each lender's catalogue", () => {
    const latency = (...args: Parameters<typeof scenarioBehaviour>) =>
      scenarioBehaviour(...args).latency;

    expect(latency("AURORA", "NORMAL")).toEqual({ minMs: 500, maxMs: 1_500 });
    expect(latency("BOREAL", "NORMAL")).toEqual({ minMs: 2_000, maxMs: 5_000 });
    expect(latency("CEDRO", "NORMAL")).toEqual({ minMs: 1_000, maxMs: 3_000 });
    expect(latency("DUNA", "NORMAL")).toEqual({ minMs: 4_000, maxMs: 15_000 });
    expect(latency("DUNA", "ALL_APPROVE")).toEqual({ minMs: 4_000, maxMs: 8_000 });
    expect(latency("DUNA", "DUNA_FAILS")).toEqual({ minMs: 4_000, maxMs: 8_000 });
    expect(latency("DUNA", "NONE_APPROVE")).toEqual({ minMs: 4_000, maxMs: 8_000 });
    expect(latency("DUNA", "DUNA_TIMES_OUT")).toEqual({ minMs: 12_000, maxMs: 15_000 });
  });
});
