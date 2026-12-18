import { onAirBytes, PRESETS, timeOnAirMs } from "../radio/airtime";
import { renderProgram } from "../render/session";
import { buildDictionary } from "../wire/codec";
import { MAX_PACKET } from "../wire/header";
import { Packetizer, Reassembler } from "../wire/packets";
import { FIXTURES_DIR, fixtureLibrary, loadCases, type FixtureCase } from "./fixtures";
import { runInteractionCase } from "./interactions";
import { programText, runProgramCase, runValidationCase } from "./programs";

export interface LevelResult {
  total: number;
  passed: number;
  failures: { id: string; diffs: string[] }[];
}

export interface AirStats {
  packets: number;
  /** UTF-8 bytes of the program text. */
  sourceBytes: number;
  /** Longwave payload bytes on air (headers + bodies), before Meshtastic framing. */
  payloadBytes: number;
  /** Estimated LongFast airtime for one clean pass of every case. */
  airtimeMs: number;
}

export interface ConformanceReport {
  fixtures: string;
  /** Level 1: program cases (parse + evaluate), including the validation case. */
  level1: LevelResult;
  /** Level 2: interaction cases, replayed through the handheld renderer's controls. */
  level2: LevelResult;
  /** Longwave's own check: each program case survives the radio link byte for byte. */
  overTheAir: LevelResult;
  air: AirStats;
  cases: Record<string, { level1: "pass" | "fail"; level2?: "pass" | "fail"; overTheAir?: "pass" | "fail" }>;
}

const library = fixtureLibrary();
const dictionary = buildDictionary(library);

/** Seeded Fisher-Yates, so a failing order can be replayed. */
function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Stream a program case into the packetizer (chunks.json, else one line at a time), deliver the
 * packets in a shuffled order with every third one duplicated, and require the handheld to
 * rebuild the exact text, mark the message complete and render it.
 */
function runAirCase(c: FixtureCase, seed: number, stats: AirStats): string[] {
  const text = programText(c);
  const chunks: string[] = c.files["chunks.json"] ? JSON.parse(c.files["chunks.json"]) : text.split(/(?<=\n)/);
  const packetizer = new Packetizer({ msgId: seed & 0xff, dictionary });
  const packets = [...chunks.flatMap((chunk) => packetizer.push(chunk)), ...packetizer.end()];
  const diffs: string[] = [];
  const oversize = packets.filter((p) => p.length > MAX_PACKET).length;
  if (oversize) diffs.push(`${oversize} packets over ${MAX_PACKET} bytes`);

  const order = shuffled(packets, seed).flatMap((p, i) => (i % 3 === 0 ? [p, p] : [p]));
  const receiver = new Reassembler({ dictionary });
  for (const p of order) receiver.accept(p);
  const air = receiver.text();
  if (air !== text) diffs.push(`rebuilt text differs: expected ${JSON.stringify(text)}, got ${JSON.stringify(air)}`);
  if (!receiver.status().complete) diffs.push(`message not complete: missing ${receiver.status().missing.join(", ")}`);
  renderProgram(air, { library });

  stats.packets += packets.length;
  stats.sourceBytes += new TextEncoder().encode(text).length;
  stats.payloadBytes += packets.reduce((n, p) => n + p.length, 0);
  stats.airtimeMs += packets.reduce((n, p) => n + timeOnAirMs(onAirBytes(p.length), PRESETS.LONG_FAST), 0);
  return diffs;
}

const level = (): LevelResult => ({ total: 0, passed: 0, failures: [] });
function record(result: LevelResult, id: string, diffs: string[]): "pass" | "fail" {
  result.total += 1;
  if (diffs.length) {
    result.failures.push({ id, diffs });
    return "fail";
  }
  result.passed += 1;
  return "pass";
}

const guard = (fn: () => string[]): string[] => {
  try {
    return fn();
  } catch (e) {
    return [`threw: ${(e as Error).message}`];
  }
};

export async function runConformance(): Promise<ConformanceReport> {
  const report: ConformanceReport = {
    fixtures: FIXTURES_DIR,
    level1: level(),
    level2: level(),
    overTheAir: level(),
    air: { packets: 0, sourceBytes: 0, payloadBytes: 0, airtimeMs: 0 },
    cases: {},
  };
  let seed = 1;
  for (const c of loadCases()) {
    if (c.files["validation.json"]) {
      report.cases[c.id] = { level1: record(report.level1, c.id, guard(() => runValidationCase(c))) };
      continue;
    }
    const entry: ConformanceReport["cases"][string] = {
      level1: record(report.level1, c.id, guard(() => runProgramCase(c))),
    };
    const caseSeed = seed++;
    entry.overTheAir = record(report.overTheAir, c.id, guard(() => runAirCase(c, caseSeed, report.air)));
    if (c.files["interactions.json"]) {
      let diffs: string[];
      try {
        diffs = await runInteractionCase(c);
      } catch (e) {
        diffs = [`threw: ${(e as Error).message}`];
      }
      entry.level2 = record(report.level2, `${c.id}#interactions`, diffs);
    }
    report.cases[c.id] = entry;
  }
  return report;
}
