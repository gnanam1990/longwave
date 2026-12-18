import { decodeBody, encodeBody, type Dictionary } from "./codec";
import { decodeAck, decodeHeader, encodeAck, encodeHeader, HEADER_BYTES, MAX_BODY, MAX_SEQ, WireError, type Ack, type Header } from "./header";
import { segmentProgram } from "./segment";

/**
 * Packetizer: program text in (streamed or whole), packets out, one statement per packet.
 *
 * A statement is sent as soon as the next one starts, except the newest finished statement is
 * held back until another arrives or the stream ends, so the final packet can carry LAST and
 * WANT_ACK without an extra empty packet on air.
 */
export class Packetizer {
  readonly msgId: number;
  private readonly dictionary: Dictionary;
  private buffer = "";
  private held: string | null = null;
  private seq = 0;
  private ended = false;

  constructor(options: { msgId: number; dictionary: Dictionary }) {
    this.msgId = options.msgId;
    this.dictionary = options.dictionary;
  }

  /** Add streamed text. Returns the packets that are ready to send. */
  push(chunk: string): Uint8Array[] {
    if (this.ended) throw new WireError("push after end");
    this.buffer += chunk;
    const { complete, rest } = segmentProgram(this.buffer, { streaming: true });
    this.buffer = rest;
    return complete.flatMap((segment) => this.hold(segment));
  }

  /** The stream ended: flush everything, marking the final packet LAST and WANT_ACK. */
  end(): Uint8Array[] {
    if (this.ended) return [];
    this.ended = true;
    const { complete } = segmentProgram(this.buffer, { streaming: false });
    this.buffer = "";
    const out = complete.flatMap((segment) => this.hold(segment));
    return [...out, ...this.encode(this.held ?? "", true)];
  }

  /** Packets sent so far (the next sequence number). */
  get sent(): number {
    return this.seq;
  }

  private hold(segment: string): Uint8Array[] {
    const previous = this.held;
    this.held = segment;
    return previous === null ? [] : this.encode(previous, false);
  }

  private encode(segment: string, last: boolean): Uint8Array[] {
    const { body, compressed } = encodeBody(segment, this.dictionary);
    const count = Math.max(1, Math.ceil(body.length / MAX_BODY));
    const out: Uint8Array[] = [];
    for (let k = 0; k < count; k++) {
      if (this.seq > MAX_SEQ) throw new WireError(`message too long: more than ${MAX_SEQ + 1} packets`);
      const final = k === count - 1;
      const head = encodeHeader({
        kind: "data",
        msgId: this.msgId,
        seq: this.seq++,
        fingerprint: this.dictionary.fingerprint,
        last: last && final,
        more: !final,
        cont: k > 0,
        compressed,
        wantAck: last && final,
      });
      const piece = body.subarray(k * MAX_BODY, (k + 1) * MAX_BODY);
      const packet = new Uint8Array(HEADER_BYTES + piece.length);
      packet.set(head);
      packet.set(piece, HEADER_BYTES);
      out.push(packet);
    }
    return out;
  }
}

export type AcceptResult =
  | { kind: "data" | "duplicate"; msgId: number; seq: number; wantAck: boolean }
  | { kind: "ack"; ack: Ack }
  | { kind: "stale"; msgId: number }
  | { kind: "rejected"; reason: string };

export interface ReassemblyStatus {
  msgId: number | null;
  /** Packets held for the current message. */
  received: number;
  highestSeq: number | null;
  /** Sequence number of the LAST packet, once it has arrived. */
  lastSeq: number | null;
  /** Sequence numbers known to be missing (up to LAST, or up to the highest seen). */
  missing: number[];
  /** Every packet up to and including LAST has arrived. */
  complete: boolean;
  /** Statements rebuilt in full. */
  statements: number;
}

const RECENT_IDS = 8;

/**
 * Reassembler: packets in any order, with loss and duplicates, out comes the program text.
 *
 * Statements are put back in sequence order, not arrival order, so a statement the model
 * redefined later still wins. A statement with any fragment missing is left out whole, and the
 * text stays a valid program: hoisting lets the parser treat its name as not yet resolved.
 */
export class Reassembler {
  private readonly dictionary: Dictionary;
  private msgId: number | null = null;
  private packets = new Map<number, { header: Header; body: Uint8Array }>();
  private lastSeq: number | null = null;
  private recent: number[] = [];
  private decoded = new Map<number, { text: string; end: number }>();
  /** Statements whose fragments are all here but do not decode: never inflated twice. */
  private undecodable = new Set<number>();

  constructor(options: { dictionary: Dictionary }) {
    this.dictionary = options.dictionary;
  }

  accept(bytes: Uint8Array): AcceptResult {
    let header: Header;
    try {
      header = decodeHeader(bytes);
    } catch (e) {
      return { kind: "rejected", reason: (e as Error).message };
    }
    if (header.fingerprint !== this.dictionary.fingerprint)
      return { kind: "rejected", reason: "library fingerprint differs: both ends need the same library" };
    if (header.kind === "ack") {
      try {
        return { kind: "ack", ack: decodeAck(bytes) };
      } catch (e) {
        return { kind: "rejected", reason: (e as Error).message };
      }
    }
    if (header.msgId !== this.msgId) {
      if (this.recent.includes(header.msgId)) return { kind: "stale", msgId: header.msgId };
      this.startMessage(header.msgId);
    }
    const base = { msgId: header.msgId, seq: header.seq, wantAck: header.wantAck };
    if (this.packets.has(header.seq)) return { kind: "duplicate", ...base };
    this.packets.set(header.seq, { header, body: bytes.slice(HEADER_BYTES) });
    if (header.last) this.lastSeq = header.seq;
    return { kind: "data", ...base };
  }

  /** The program text from every statement that arrived whole, in sequence order. */
  text(): string {
    const pieces: { text: string; afterGap: boolean }[] = [];
    const top = this.top();
    let gap = false;
    for (let s = 0; s <= top; ) {
      const stmt = this.statementAt(s);
      if (!stmt) {
        gap = true;
        s += 1;
        continue;
      }
      pieces.push({ text: stmt.text, afterGap: gap && pieces.length > 0 });
      gap = false;
      s = stmt.end + 1;
    }
    return pieces
      .map((p, i) => (p.afterGap && !/\n\s*$/.test(pieces[i - 1].text) ? `\n${p.text}` : p.text))
      .join("");
  }

  status(): ReassemblyStatus {
    const seqs = [...this.packets.keys()];
    const highestSeq = seqs.length ? Math.max(...seqs) : null;
    const until = this.lastSeq ?? highestSeq ?? -1;
    const missing: number[] = [];
    for (let s = 0; s <= until; s++) if (!this.packets.has(s)) missing.push(s);
    let statements = 0;
    for (let s = 0; s <= this.top(); s++) {
      const stmt = this.statementAt(s);
      if (stmt) {
        statements += 1;
        s = stmt.end;
      }
    }
    return {
      msgId: this.msgId,
      received: this.packets.size,
      highestSeq,
      lastSeq: this.lastSeq,
      missing,
      complete: this.lastSeq !== null && missing.length === 0,
      statements,
    };
  }

  /** The ack to send for the current message, or null before any data has arrived. */
  ack(): Uint8Array | null {
    if (this.msgId === null || this.packets.size === 0) return null;
    return encodeAck({
      msgId: this.msgId,
      fingerprint: this.dictionary.fingerprint,
      lastSeen: this.lastSeq !== null,
      received: this.packets.keys(),
    });
  }

  private startMessage(msgId: number) {
    if (this.msgId !== null) this.recent = [this.msgId, ...this.recent].slice(0, RECENT_IDS);
    this.recent = this.recent.filter((id) => id !== msgId);
    this.msgId = msgId;
    this.packets = new Map();
    this.decoded = new Map();
    this.undecodable = new Set();
    this.lastSeq = null;
  }

  private top(): number {
    const seqs = [...this.packets.keys()];
    return seqs.length ? Math.max(...seqs) : -1;
  }

  /** The statement that starts at `seq`, if every fragment of it has arrived. */
  private statementAt(seq: number): { text: string; end: number } | null {
    const cached = this.decoded.get(seq);
    if (cached) return cached;
    if (this.undecodable.has(seq)) return null;
    const first = this.packets.get(seq);
    if (!first || first.header.cont) return null;
    const bodies = [first.body];
    let end = seq;
    let current = first;
    while (current.header.more) {
      const next = this.packets.get(end + 1);
      if (!next || !next.header.cont) return null;
      bodies.push(next.body);
      current = next;
      end += 1;
    }
    const total = bodies.reduce((n, b) => n + b.length, 0);
    const joined = new Uint8Array(total);
    let at = 0;
    for (const b of bodies) {
      joined.set(b, at);
      at += b.length;
    }
    let text: string;
    try {
      text = decodeBody(joined, first.header.compressed, this.dictionary);
    } catch {
      this.undecodable.add(seq);
      return null;
    }
    const stmt = { text, end };
    this.decoded.set(seq, stmt);
    return stmt;
  }
}
