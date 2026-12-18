import { describe, expect, it } from "vitest";
import { runConformance, type ConformanceReport } from "../src/conformance/run";

let report: ConformanceReport;

describe("OpenUI 1.0 conformance fixtures", () => {
  it("runs every case", async () => {
    report = await runConformance();
    expect(report.level1.total).toBe(59);
    expect(report.level2.total).toBe(12);
    expect(report.overTheAir.total).toBe(58);
  });

  it("passes every Level 1 (program) case", () => {
    expect(report.level1.failures).toEqual([]);
    expect(report.level1.passed).toBe(59);
  });

  it("passes every Level 2 (interaction) case through the handheld renderer's own controls", () => {
    expect(report.level2.failures).toEqual([]);
    expect(report.level2.passed).toBe(12);
  });

  it("sends every program case over the air, shuffled and duplicated, and rebuilds it byte for byte", () => {
    expect(report.overTheAir.failures).toEqual([]);
    expect(report.overTheAir.passed).toBe(58);
  });

  it("measures what the dictionary saves on air", () => {
    expect(report.air.packets).toBeGreaterThan(58);
    expect(report.air.payloadBytes).toBeLessThan(report.air.sourceBytes + report.air.packets * 4);
  });
});
