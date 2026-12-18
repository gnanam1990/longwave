import pako from "pako";
import type { Library } from "@openuidev/lang-core";
import { WireError } from "./header";

/**
 * Statement bodies are deflated with a preset dictionary built from the component library both
 * ends share, so component names, enum values and common syntax cost almost nothing on air.
 * A body is sent raw when deflate would not make it smaller (short statements).
 */
export interface Dictionary {
  bytes: Uint8Array;
  /** One byte, carried in every packet header, so mismatched libraries fail loudly. */
  fingerprint: number;
}

type Schema = { $defs?: Record<string, { properties?: Record<string, { enum?: unknown[] }> }> };

const SYNTAX = [
  "@Set(", "@Reset(", "@Run(", "Query(", "Mutation(", "true", "false", "null",
  ", ", "\")", "\"), ", "]), ", "])\n", ")\n", "[\"", "\", \"", " = [", " = \"", "f_",
];

/** zlib favours the end of a preset dictionary, so the most frequent strings go last. */
export function buildDictionary(library: Library<any, any>): Dictionary {
  const schema = library.toJSONSchema() as Schema;
  const names = Object.keys(schema.$defs ?? {}).sort();
  const enums = new Set<string>();
  for (const name of names)
    for (const prop of Object.values(schema.$defs![name].properties ?? {}))
      for (const v of prop.enum ?? []) enums.add(`, "${String(v)}")`);
  const parts = [
    ...SYNTAX,
    ...[...enums].sort(),
    ...names.map((n) => ` = ${n}(`),
    ...names.map((n) => `${n}("`),
    ...names.map((n) => `${n}([`),
    "root = Stack([",
  ];
  const bytes = new TextEncoder().encode(parts.join(""));
  return { bytes, fingerprint: fingerprintOf(bytes) };
}

/** FNV-1a over the dictionary, folded to one byte. */
function fingerprintOf(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return (h ^ (h >>> 8) ^ (h >>> 16) ^ (h >>> 24)) & 0xff;
}

export function encodeBody(text: string, dictionary: Dictionary): { body: Uint8Array; compressed: boolean } {
  const raw = new TextEncoder().encode(text);
  const deflated = pako.deflateRaw(raw, { level: 9, memLevel: 9, dictionary: dictionary.bytes });
  return deflated.length < raw.length ? { body: deflated, compressed: true } : { body: raw, compressed: false };
}

const decoder = new TextDecoder("utf-8", { fatal: true });

/** No single statement may inflate past this; a hostile packet cannot make the handheld allocate more. */
export const MAX_STATEMENT_BYTES = 16 * 1024;

function inflateCapped(body: Uint8Array, dictionary: Dictionary): Uint8Array {
  const out = new Uint8Array(MAX_STATEMENT_BYTES);
  let size = 0;
  const inflater = new pako.Inflate({ raw: true, dictionary: dictionary.bytes, chunkSize: 4096 });
  inflater.onData = (chunk: Uint8Array) => {
    if (size + chunk.length > MAX_STATEMENT_BYTES) throw new WireError(`statement inflates past the ${MAX_STATEMENT_BYTES}-byte limit`);
    out.set(chunk, size);
    size += chunk.length;
  };
  inflater.push(body, true);
  if (inflater.err || !inflater.ended) throw new WireError(`cannot inflate body: ${inflater.msg || "truncated"}`);
  return out.subarray(0, size);
}

export function decodeBody(body: Uint8Array, compressed: boolean, dictionary: Dictionary): string {
  try {
    return decoder.decode(compressed ? inflateCapped(body, dictionary) : body);
  } catch (e) {
    if (e instanceof WireError) throw e;
    throw new WireError(`cannot decode body: ${(e as Error).message ?? e}`);
  }
}
