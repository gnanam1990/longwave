import { describe, expect, it } from "vitest";
import { decodeAck, decodeHeader, encodeHeader, HEADER_BYTES, MAX_PACKET, WireError } from "../src/wire/header";
import { segmentProgram } from "../src/wire/segment";
import pako from "pako";
import { buildDictionary, decodeBody, encodeBody, MAX_STATEMENT_BYTES } from "../src/wire/codec";
import { Packetizer, Reassembler } from "../src/wire/packets";
import { longwaveLibrary } from "../src/library";

const dict = buildDictionary(longwaveLibrary);

const PROGRAM = [
  'root = Stack([title, water, note])',
  'title = Text("Ridge Camp: water", "heading")',
  'water = Table([Col("Source", f_names), Col("Litres", f_litres)])',
  'f_names = ["North tank", "Spring", "Lake pump"]',
  "f_litres = [120, 0, 40]",
  'note = Tag("Spring is dry", "red")',
].join("\n");

/** Text that deflate cannot shrink much, so long statements really need several packets. */
function noise(length: number, seed = 1): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789 ";
  let s = seed;
  let out = "";
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out += letters[(s >>> 16) % letters.length];
  }
  return out;
}

function packetsOf(text: string, msgId = 7) {
  const p = new Packetizer({ msgId, dictionary: dict });
  const out = [...p.push(text), ...p.end()];
  return out;
}

describe("header", () => {
  it("round-trips every field in 4 bytes", () => {
    const h = { kind: "data" as const, msgId: 200, seq: 17, fingerprint: dict.fingerprint, last: true, more: false, cont: true, compressed: true, wantAck: true };
    const bytes = encodeHeader(h);
    expect(bytes.length).toBe(HEADER_BYTES);
    expect(HEADER_BYTES).toBe(4);
    expect(decodeHeader(bytes)).toEqual(h);
  });

  it("rejects a short packet and an unknown version", () => {
    expect(() => decodeHeader(new Uint8Array([0x40, 1]))).toThrow(WireError);
    expect(() => decodeHeader(new Uint8Array([0x00, 1, 2, 3]))).toThrow(WireError);
  });
});

describe("statement segments", () => {
  it("covers the text exactly, one statement per segment", () => {
    const { complete, rest } = segmentProgram(PROGRAM, { streaming: false });
    expect(complete.join("") + rest).toBe(PROGRAM);
    expect(complete).toHaveLength(6);
    expect(rest).toBe("");
    expect(complete[1].startsWith("title =")).toBe(true);
  });

  it("holds back the open statement while streaming", () => {
    const partial = PROGRAM.slice(0, PROGRAM.indexOf("f_names =") + 5);
    const { complete, rest } = segmentProgram(partial, { streaming: true });
    expect(complete).toHaveLength(3);
    expect(rest.startsWith("f_nam")).toBe(true);
    expect(complete.join("") + rest).toBe(partial);
  });

  it("keeps a multi-line statement in one segment", () => {
    const text = 'root = Stack([\n  a,\n  b\n])\na = Text("x")\nb = Text("y")';
    const { complete } = segmentProgram(text, { streaming: false });
    expect(complete).toHaveLength(3);
    expect(complete[0]).toBe("root = Stack([\n  a,\n  b\n])\n");
  });

  it("sends text with no statement as one segment, so parse errors still travel", () => {
    const { complete } = segmentProgram("this is not a statement", { streaming: false });
    expect(complete).toEqual(["this is not a statement"]);
  });
});

describe("dictionary compression", () => {
  it("round-trips text and is smaller than raw for a typical statement", () => {
    const s = 'water = Table([Col("Source", f_names), Col("Litres", f_litres)])\n';
    const { body, compressed } = encodeBody(s, dict);
    expect(decodeBody(body, compressed, dict)).toBe(s);
    expect(compressed).toBe(true);
    expect(body.length).toBeLessThan(new TextEncoder().encode(s).length);
  });

  it("falls back to raw bytes when deflate would not help", () => {
    const { body, compressed } = encodeBody("a=1\n", dict);
    expect(compressed).toBe(false);
    expect(decodeBody(body, compressed, dict)).toBe("a=1\n");
  });

  it("refuses a body that inflates past one statement's limit (deflate bomb)", () => {
    const bomb = pako.deflateRaw(new Uint8Array(4 * 1024 * 1024).fill(97), { level: 9, dictionary: dict.bytes });
    expect(bomb.length).toBeLessThan(8 * 1024);
    expect(() => decodeBody(bomb, true, dict)).toThrow(/limit/);
    const justUnder = pako.deflateRaw(new Uint8Array(MAX_STATEMENT_BYTES).fill(97), { dictionary: dict.bytes });
    expect(decodeBody(justUnder, true, dict)).toHaveLength(MAX_STATEMENT_BYTES);
  });

  it("round-trips non-ASCII text", () => {
    const s = 'title = Text("Café — வணக்கம் ✓")\n';
    const { body, compressed } = encodeBody(s, dict);
    expect(decodeBody(body, compressed, dict)).toBe(s);
  });
});

describe("packets and reassembly", () => {
  it("never exceeds the Meshtastic payload limit and marks only the final packet LAST", () => {
    const pkts = packetsOf(PROGRAM);
    expect(pkts.length).toBe(6);
    for (const p of pkts) expect(p.length).toBeLessThanOrEqual(MAX_PACKET);
    const heads = pkts.map(decodeHeader);
    expect(heads.map((h) => h.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(heads.map((h) => h.last)).toEqual([false, false, false, false, false, true]);
    expect(heads[5].wantAck).toBe(true);
  });

  it("fragments a statement larger than one packet and reassembles it", () => {
    const big = `root = Stack([t])\nt = Text("${noise(900)}")`;
    const pkts = packetsOf(big);
    expect(pkts.length).toBeGreaterThan(2);
    for (const p of pkts) expect(p.length).toBeLessThanOrEqual(MAX_PACKET);
    const r = new Reassembler({ dictionary: dict });
    for (const p of pkts) r.accept(p);
    expect(r.text()).toBe(big);
    expect(r.status().complete).toBe(true);
  });

  it("rebuilds the exact text from packets in any order, ignoring duplicates", () => {
    const pkts = packetsOf(PROGRAM);
    const r = new Reassembler({ dictionary: dict });
    const shuffled = [pkts[3], pkts[5], pkts[0], pkts[3], pkts[1], pkts[4], pkts[2], pkts[0]];
    const kinds = shuffled.map((p) => r.accept(p).kind);
    expect(kinds.filter((k) => k === "duplicate")).toHaveLength(2);
    expect(r.text()).toBe(PROGRAM);
    expect(r.status()).toMatchObject({ complete: true, missing: [], lastSeq: 5 });
  });

  it("drops only the lost statement and reports the gap", () => {
    const pkts = packetsOf(PROGRAM);
    const r = new Reassembler({ dictionary: dict });
    pkts.forEach((p, i) => i !== 4 && r.accept(p));
    expect(r.text()).not.toContain("f_litres = ");
    expect(r.text()).toContain('note = Tag("Spring is dry", "red")');
    expect(r.status()).toMatchObject({ complete: false, missing: [4] });
  });

  it("drops a whole statement when one of its fragments is lost", () => {
    const big = `root = Stack([t, u])\nt = Text("${noise(600, 2)}")\nu = Text("kept")`;
    const pkts = packetsOf(big);
    const r = new Reassembler({ dictionary: dict });
    pkts.forEach((p, i) => i !== 2 && r.accept(p));
    expect(r.text()).toBe('root = Stack([t, u])\nu = Text("kept")');
  });

  it("acks with a bitmap of what arrived", () => {
    const pkts = packetsOf(PROGRAM);
    const r = new Reassembler({ dictionary: dict });
    pkts.forEach((p, i) => i !== 2 && r.accept(p));
    const ack = decodeAck(r.ack()!);
    expect(ack).toMatchObject({ msgId: 7, lastSeen: true, highestSeq: 5, missing: [2] });
  });

  it("rejects packets built with another library's dictionary", () => {
    const pkts = packetsOf(PROGRAM);
    const r = new Reassembler({ dictionary: { ...dict, fingerprint: (dict.fingerprint + 1) & 0xff } });
    expect(r.accept(pkts[0]).kind).toBe("rejected");
  });

  it("starts over on a new message id and ignores late packets of the old one", () => {
    const r = new Reassembler({ dictionary: dict });
    const first = packetsOf(PROGRAM, 1);
    const second = packetsOf('root = Text("second")', 2);
    r.accept(first[0]);
    second.forEach((p) => r.accept(p));
    expect(r.accept(first[1]).kind).toBe("stale");
    expect(r.text()).toBe('root = Text("second")');
  });
});
