/**
 * pnpm conformance [--verbose] [--report <file>]
 * Runs the OpenUI 1.0 fixtures and prints the Level 1, Level 2 and over-the-air results.
 * Exits 1 on any failure.
 */
import fs from "node:fs";
import path from "node:path";
import { runConformance, type LevelResult } from "./run";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const reportAt = args.indexOf("--report");

const line = (name: string, r: LevelResult) =>
  `${name.padEnd(44)} ${String(r.passed).padStart(2)}/${r.total}${r.passed === r.total ? "  pass" : "  FAIL"}`;

// The error cases make lang-core log warnings on purpose. Hold them back unless --verbose.
const held: unknown[][] = [];
const original = { log: console.log, warn: console.warn, error: console.error };
if (!verbose) console.log = console.warn = console.error = (...a: unknown[]) => void held.push(a);
let report: Awaited<ReturnType<typeof runConformance>>;
try {
  report = await runConformance();
} finally {
  Object.assign(console, original);
}
const { air } = report;
console.log("Longwave conformance: OpenUI 1.0 fixtures");
console.log(`fixtures: ${path.relative(process.cwd(), report.fixtures) || report.fixtures}`);
console.log("");
console.log(line("Level 1 (program cases)", report.level1));
console.log(line("Level 2 (interaction cases)", report.level2));
console.log(line("Over the air (shuffled + duplicated packets)", report.overTheAir));
console.log("");
console.log(
  `On air: ${air.packets} packets, ${air.sourceBytes} source bytes -> ${air.payloadBytes} payload bytes ` +
    `(${Math.round((100 * air.payloadBytes) / air.sourceBytes)}% incl. 4-byte headers), ` +
    `~${(air.airtimeMs / 1000).toFixed(1)} s LongFast airtime (estimate)`,
);
if (held.length) console.log(`\n(${held.length} runtime messages from the error cases held back; --verbose shows them)`);
if (verbose) {
  console.log("\nCases:");
  for (const [id, c] of Object.entries(report.cases))
    console.log(`  ${id.padEnd(48)} L1 ${c.level1}${c.level2 ? `  L2 ${c.level2}` : ""}${c.overTheAir ? `  air ${c.overTheAir}` : ""}`);
}
const failures = [...report.level1.failures, ...report.level2.failures, ...report.overTheAir.failures];
for (const f of failures) console.log(`\nFAIL ${f.id}\n  ${f.diffs.join("\n  ")}`);

if (reportAt >= 0 && args[reportAt + 1]) {
  const file = args[reportAt + 1];
  const { fixtures: _absolute, ...rest } = report;
  fs.writeFileSync(file, JSON.stringify({ fixtures: "vendor/openui-spec/fixtures/1.0", ...rest }, null, 2) + "\n");
  console.log(`\nreport: ${file}`);
}
process.exitCode = failures.length ? 1 : 0;
