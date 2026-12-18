/**
 * Longwave's 4-byte packet header and its ack packet.
 *
 * byte 0  bits 7-6 version (1) | bit 5 kind (0 data, 1 ack) | bit 4 LAST | bit 3 MORE | bit 2 CONT
 *         | bit 1 Z (body deflated with the library dictionary) | bit 0 WANT_ACK
 * byte 1  message id (0-255; one model answer is one message)
 * byte 2  sequence number within the message (0-255)
 * byte 3  library fingerprint (both ends must hold the same dictionary)
 *
 * A statement that fits one packet has MORE = 0 and CONT = 0. A longer one is split across
 * consecutive packets: every fragment but the last sets MORE, every fragment but the first sets
 * CONT, so a receiver can tell where a statement starts even when the packet before it was lost.
 */

/** Meshtastic's Data.payload limit (DATA_PAYLOAD_LEN in mesh.proto). */
export const MAX_PACKET = 233;
export const HEADER_BYTES = 4;
export const MAX_BODY = MAX_PACKET - HEADER_BYTES;
export const MAX_SEQ = 255;
const VERSION = 1;

export class WireError extends Error {}

export interface Header {
  kind: "data" | "ack";
  msgId: number;
  seq: number;
  fingerprint: number;
  /** data: the final packet of the message. ack: the receiver has seen the final packet. */
  last: boolean;
  more: boolean;
  cont: boolean;
  compressed: boolean;
  wantAck: boolean;
}

const byte = (n: number, what: string) => {
  if (!Number.isInteger(n) || n < 0 || n > 255) throw new WireError(`${what} out of range: ${n}`);
  return n;
};

export function encodeHeader(h: Header): Uint8Array {
  const flags =
    (VERSION << 6) |
    (h.kind === "ack" ? 0x20 : 0) |
    (h.last ? 0x10 : 0) |
    (h.more ? 0x08 : 0) |
    (h.cont ? 0x04 : 0) |
    (h.compressed ? 0x02 : 0) |
    (h.wantAck ? 0x01 : 0);
  return new Uint8Array([flags, byte(h.msgId, "msgId"), byte(h.seq, "seq"), byte(h.fingerprint, "fingerprint")]);
}

export function decodeHeader(bytes: Uint8Array): Header {
  if (bytes.length < HEADER_BYTES) throw new WireError(`packet too short: ${bytes.length} bytes`);
  if (bytes.length > MAX_PACKET) throw new WireError(`packet too long: ${bytes.length} bytes`);
  const b0 = bytes[0];
  if (b0 >> 6 !== VERSION) throw new WireError(`unknown version ${b0 >> 6}`);
  return {
    kind: b0 & 0x20 ? "ack" : "data",
    msgId: bytes[1],
    seq: bytes[2],
    fingerprint: bytes[3],
    last: Boolean(b0 & 0x10),
    more: Boolean(b0 & 0x08),
    cont: Boolean(b0 & 0x04),
    compressed: Boolean(b0 & 0x02),
    wantAck: Boolean(b0 & 0x01),
  };
}

/** Sets or clears WANT_ACK on an encoded packet, returning a copy. */
export function withWantAck(packet: Uint8Array, wantAck: boolean): Uint8Array {
  const copy = packet.slice();
  copy[0] = wantAck ? copy[0] | 0x01 : copy[0] & ~0x01;
  return copy;
}

export interface Ack {
  msgId: number;
  fingerprint: number;
  /** Highest sequence number the receiver has seen. */
  highestSeq: number;
  /** The receiver has the LAST packet, so it knows how long the message is. */
  lastSeen: boolean;
  received: number[];
  missing: number[];
}

/** An ack: the header (seq = highest seen) and a bitmap with bit i set when seq i arrived. */
export function encodeAck(a: { msgId: number; fingerprint: number; lastSeen: boolean; received: Iterable<number> }): Uint8Array {
  const got = [...a.received];
  const highest = got.length ? Math.max(...got) : 0;
  const bitmap = new Uint8Array(Math.ceil((highest + 1) / 8));
  for (const s of got) bitmap[s >> 3] |= 1 << (s & 7);
  const head = encodeHeader({
    kind: "ack",
    msgId: a.msgId,
    seq: highest,
    fingerprint: a.fingerprint,
    last: a.lastSeen,
    more: false,
    cont: false,
    compressed: false,
    wantAck: false,
  });
  const out = new Uint8Array(HEADER_BYTES + bitmap.length);
  out.set(head);
  out.set(bitmap, HEADER_BYTES);
  return out;
}

export function decodeAck(bytes: Uint8Array): Ack {
  const h = decodeHeader(bytes);
  if (h.kind !== "ack") throw new WireError("not an ack packet");
  const bitmap = bytes.subarray(HEADER_BYTES);
  if (bitmap.length < Math.ceil((h.seq + 1) / 8)) throw new WireError("ack bitmap too short");
  const received: number[] = [];
  const missing: number[] = [];
  for (let s = 0; s <= h.seq; s++) (bitmap[s >> 3] & (1 << (s & 7)) ? received : missing).push(s);
  return { msgId: h.msgId, fingerprint: h.fingerprint, highestSeq: h.seq, lastSeen: h.last, received, missing };
}
