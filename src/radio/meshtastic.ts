import type { Radio } from "./loopback";

/**
 * The Meshtastic serial ("stream") API, enough to send and receive Longwave packets through a
 * Meshtastic node over USB serial (Web Serial in the browser).
 *
 * Written by hand from the field numbers in meshtastic/protobufs mesh.proto and portnums.proto,
 * with no Meshtastic code copied (that code is GPL-3.0; Longwave is MIT):
 *   ToRadio   { MeshPacket packet = 1; uint32 want_config_id = 3; }
 *   FromRadio { uint32 id = 1; MeshPacket packet = 2; ... }
 *   MeshPacket{ fixed32 from = 1; fixed32 to = 2; uint32 channel = 3; Data decoded = 4;
 *               fixed32 id = 6; uint32 hop_limit = 9; bool want_ack = 10; }
 *   Data      { PortNum portnum = 1; bytes payload = 2; }
 *   PortNum   PRIVATE_APP = 256 ... MAX = 511 are free for private apps.
 * Stream framing: 0x94 0xC3, a 16-bit big-endian length (at most 512), then the protobuf.
 *
 * NOT TESTED ON A RADIO. The byte layouts are unit-tested against hand-derived vectors only.
 */

/** Longwave's private Meshtastic port (any of 256-511 works if both ends agree). */
export const LONGWAVE_PORT = 300;
const START1 = 0x94;
const START2 = 0xc3;
const MAX_FRAME = 512;
const BROADCAST = 0xffffffff;

const LEN = 2;
const VARINT = 0;
const FIXED32 = 5;

function varint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

const tag = (field: number, wire: number) => varint((field << 3) | wire);
const fixed32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const lenField = (field: number, bytes: ArrayLike<number>) => [...tag(field, LEN), ...varint(bytes.length), ...Array.from(bytes)];

export interface ToRadioOptions {
  portnum?: number;
  to?: number;
  channel?: number;
  id?: number;
  hopLimit?: number;
  wantAck?: boolean;
}

/** A ToRadio message carrying `payload` on a private port (default: broadcast, 3 hops). */
export function encodeToRadio(payload: Uint8Array, options: ToRadioOptions = {}): Uint8Array {
  const portnum = options.portnum ?? LONGWAVE_PORT;
  const data = [...tag(1, VARINT), ...varint(portnum), ...lenField(2, payload)];
  const id = options.id ?? (Math.random() * 0xffffffff) >>> 0;
  const packet = [
    ...tag(2, FIXED32), ...fixed32(options.to ?? BROADCAST),
    ...(options.channel ? [...tag(3, VARINT), ...varint(options.channel)] : []),
    ...lenField(4, data),
    ...tag(6, FIXED32), ...fixed32(id),
    ...tag(9, VARINT), ...varint(options.hopLimit ?? 3),
    ...(options.wantAck ? [...tag(10, VARINT), 1] : []),
  ];
  return new Uint8Array(lenField(1, packet));
}

/** Wraps a protobuf message in the stream header. */
export function frame(message: Uint8Array): Uint8Array {
  if (message.length > MAX_FRAME) throw new Error(`frame too long: ${message.length} bytes`);
  return new Uint8Array([START1, START2, message.length >> 8, message.length & 0xff, ...message]);
}

/** ToRadio { want_config_id }: asks the node to start streaming FromRadio messages. */
export function wantConfigFrame(id: number): Uint8Array {
  return frame(new Uint8Array([...tag(3, VARINT), ...varint(id)]));
}

/** Splits the serial byte stream into protobuf messages, skipping the node's debug text. */
export class MeshtasticDeframer {
  private buffer: number[] = [];

  push(chunk: Uint8Array): Uint8Array[] {
    this.buffer.push(...chunk);
    const out: Uint8Array[] = [];
    for (;;) {
      const start = this.buffer.findIndex((b, i) => b === START1 && this.buffer[i + 1] === START2);
      if (start < 0) {
        // Keep a trailing START1 in case START2 is in the next chunk.
        this.buffer = this.buffer.at(-1) === START1 ? [START1] : [];
        return out;
      }
      this.buffer = this.buffer.slice(start);
      if (this.buffer.length < 4) return out;
      const length = (this.buffer[2] << 8) | this.buffer[3];
      if (length > MAX_FRAME) {
        this.buffer = this.buffer.slice(1); // not a real header: resync
        continue;
      }
      if (this.buffer.length < 4 + length) return out;
      out.push(new Uint8Array(this.buffer.slice(4, 4 + length)));
      this.buffer = this.buffer.slice(4 + length);
    }
  }
}

type Field = { field: number; wire: number; value: number | Uint8Array };

function readFields(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  let i = 0;
  const readVarint = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (i >= bytes.length) throw new Error("truncated varint");
      const b = bytes[i++];
      result += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) return result;
      shift += 7;
      if (shift > 63) throw new Error("varint too long");
    }
  };
  while (i < bytes.length) {
    const key = readVarint();
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === VARINT) fields.push({ field, wire, value: readVarint() });
    else if (wire === FIXED32) {
      if (i + 4 > bytes.length) throw new Error("truncated fixed32");
      fields.push({ field, wire, value: (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0 });
      i += 4;
    } else if (wire === 1) {
      i += 8; // fixed64: not used by the fields Longwave reads
    } else if (wire === LEN) {
      const n = readVarint();
      if (i + n > bytes.length) throw new Error("truncated field");
      fields.push({ field, wire, value: bytes.subarray(i, i + n) });
      i += n;
    } else throw new Error(`unsupported wire type ${wire}`);
  }
  return fields;
}

const get = (fields: Field[], n: number) => fields.find((f) => f.field === n)?.value;

/** The decoded Data of a FromRadio packet, or null (no packet, encrypted, or malformed). */
export function decodeFromRadio(message: Uint8Array): { from: number; portnum: number; payload: Uint8Array } | null {
  try {
    const packet = get(readFields(message), 2);
    if (!(packet instanceof Uint8Array)) return null;
    const p = readFields(packet);
    const decoded = get(p, 4);
    if (!(decoded instanceof Uint8Array)) return null;
    const d = readFields(decoded);
    const payload = get(d, 2);
    return {
      from: Number(get(p, 1) ?? 0),
      portnum: Number(get(d, 1) ?? 0),
      payload: payload instanceof Uint8Array ? payload.slice() : new Uint8Array(),
    };
  } catch {
    return null;
  }
}

/**
 * A Radio over a Meshtastic node's serial port, e.g. Web Serial's port.readable / port.writable.
 * send() resolves when the bytes are written to the node, not when they leave the antenna.
 */
export function createSerialRadio(options: {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  portnum?: number;
  onError?: (e: unknown) => void;
}): Radio & { close(): Promise<void> } {
  const portnum = options.portnum ?? LONGWAVE_PORT;
  const handlers = new Set<(p: Uint8Array) => void>();
  const writer = options.writable.getWriter();
  const reader = options.readable.getReader();
  const deframer = new MeshtasticDeframer();
  let closed = false;

  void writer.write(wantConfigFrame((Math.random() * 0xffffffff) >>> 0)).catch(options.onError);
  void (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) return;
        for (const message of deframer.push(value)) {
          const data = decodeFromRadio(message);
          if (data && data.portnum === portnum) for (const h of [...handlers]) h(data.payload);
        }
      }
    } catch (e) {
      if (!closed) options.onError?.(e);
    }
  })();

  return {
    async send(packet) {
      await writer.write(frame(encodeToRadio(packet, { portnum })));
    },
    onReceive(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    async close() {
      closed = true;
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
      writer.releaseLock();
    },
  };
}
