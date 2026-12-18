import { describe, expect, it } from "vitest";
import { dutyCycleLimit, onAirBytes, PRESETS, timeOnAirMs } from "../src/radio/airtime";
import { VirtualClock } from "../src/radio/clock";
import { createLoopbackLink } from "../src/radio/loopback";
import { createSerialRadio, decodeFromRadio, encodeToRadio, frame, MeshtasticDeframer, wantConfigFrame } from "../src/radio/meshtastic";

describe("LoRa time on air", () => {
  it("matches the Semtech formula for a full LongFast packet", () => {
    // SF11, 250 kHz, CR 4/5, 16-symbol preamble, explicit header, CRC on: 263.25 symbols of 8.192 ms.
    expect(timeOnAirMs(255, PRESETS.LONG_FAST)).toBeCloseTo(2156.5, 0);
  });

  it("grows with payload and with spreading factor", () => {
    expect(timeOnAirMs(40, PRESETS.LONG_FAST)).toBeLessThan(timeOnAirMs(200, PRESETS.LONG_FAST));
    expect(timeOnAirMs(100, PRESETS.SHORT_FAST)).toBeLessThan(timeOnAirMs(100, PRESETS.LONG_FAST));
    expect(timeOnAirMs(100, PRESETS.LONG_SLOW)).toBeGreaterThan(timeOnAirMs(100, PRESETS.LONG_FAST));
  });

  it("counts the Meshtastic header and Data framing around Longwave's payload", () => {
    expect(onAirBytes(233)).toBe(255);
    expect(onAirBytes(20)).toBe(20 + 21);
  });

  it("knows the EU 868 duty-cycle limit", () => {
    expect(dutyCycleLimit("EU_868")).toBe(0.1);
    expect(dutyCycleLimit("US")).toBe(1);
  });
});

describe("loopback LoRa link (simulated, no radio)", () => {
  it("delivers a packet after its time on air and logs the airtime", async () => {
    const clock = new VirtualClock();
    const link = createLoopbackLink({ clock });
    const got: number[][] = [];
    link.handheld.onReceive((p) => got.push([...p, clock.now()]));
    const sent = link.base.send(new Uint8Array([1, 2, 3]));
    await clock.runUntilIdle();
    await sent;
    const toa = timeOnAirMs(onAirBytes(3), PRESETS.LONG_FAST);
    expect(got).toEqual([[1, 2, 3, toa]]);
    expect(link.log).toHaveLength(1);
    expect(link.stats().airtimeMs).toBeCloseTo(toa);
  });

  it("is half duplex: a second packet waits for the first", async () => {
    const clock = new VirtualClock();
    const link = createLoopbackLink({ clock });
    const at: number[] = [];
    link.handheld.onReceive(() => at.push(clock.now()));
    void link.base.send(new Uint8Array(100));
    void link.base.send(new Uint8Array(100));
    await clock.runUntilIdle();
    const toa = timeOnAirMs(onAirBytes(100), PRESETS.LONG_FAST);
    expect(at[0]).toBeCloseTo(toa);
    expect(at[1]).toBeCloseTo(2 * toa);
  });

  it("drops the packets a test chooses, and only those", async () => {
    const clock = new VirtualClock();
    const link = createLoopbackLink({ clock, drop: ({ index }) => index === 1 });
    const got: number[] = [];
    link.handheld.onReceive((p) => got.push(p[0]));
    for (const n of [10, 11, 12]) void link.base.send(new Uint8Array([n]));
    await clock.runUntilIdle();
    expect(got).toEqual([10, 12]);
    expect(link.log.map((e) => e.delivered)).toEqual([true, false, true]);
  });

  it("decides loss while a packet is on air, not when it is queued", async () => {
    const clock = new VirtualClock();
    let antennaPulled = false;
    const link = createLoopbackLink({ clock, drop: ({ from }) => from === "base" && antennaPulled });
    const got: number[] = [];
    link.handheld.onReceive((p) => got.push(p[0]));
    for (const n of [0, 1, 2, 3]) void link.base.send(new Uint8Array([n]));
    const toa = timeOnAirMs(onAirBytes(1), PRESETS.LONG_FAST);
    clock.setTimeout(() => (antennaPulled = true), toa * 1.5);
    clock.setTimeout(() => (antennaPulled = false), toa * 2.5);
    await clock.runUntilIdle();
    expect(got).toEqual([0, 2, 3]);
    expect(link.stats().lost).toBe(1);
  });

  it("can reorder and duplicate deliveries, deterministically from a seed", async () => {
    const run = async () => {
      const clock = new VirtualClock();
      const link = createLoopbackLink({ clock, seed: 7, reorder: 0.5, duplicate: 0.3 });
      const got: number[] = [];
      link.handheld.onReceive((p) => got.push(p[0]));
      for (let n = 0; n < 12; n++) void link.base.send(new Uint8Array([n]));
      await clock.runUntilIdle();
      return got;
    };
    const a = await run();
    expect(a).toEqual(await run());
    expect(a.length).toBeGreaterThan(12);
    expect(a).not.toEqual([...a].sort((x, y) => x - y));
    expect(new Set(a).size).toBe(12);
  });
});

describe("Meshtastic serial wire format (hand-written from mesh.proto field numbers)", () => {
  it("frames a ToRadio packet on a private port", () => {
    const bytes = frame(encodeToRadio(new Uint8Array([1, 2, 3]), { portnum: 300, id: 0x01020304, hopLimit: 3 }));
    // prettier-ignore
    expect([...bytes]).toEqual([
      0x94, 0xc3, 0x00, 0x18,                  // stream header, length 24
      0x0a, 0x16,                              // ToRadio.packet (1), 22 bytes
      0x15, 0xff, 0xff, 0xff, 0xff,            // MeshPacket.to (2, fixed32) = broadcast
      0x22, 0x08,                              // MeshPacket.decoded (4), 8 bytes
      0x08, 0xac, 0x02,                        //   Data.portnum (1) = 300
      0x12, 0x03, 0x01, 0x02, 0x03,            //   Data.payload (2)
      0x35, 0x04, 0x03, 0x02, 0x01,            // MeshPacket.id (6, fixed32)
      0x48, 0x03,                              // MeshPacket.hop_limit (9) = 3
    ]);
  });

  it("asks the node for its config stream so it starts sending FromRadio", () => {
    expect([...wantConfigFrame(5)]).toEqual([0x94, 0xc3, 0x00, 0x02, 0x18, 0x05]);
  });

  it("decodes a FromRadio packet and skips debug text between frames", () => {
    // FromRadio { id: 1, packet: MeshPacket { from: 0x0a0b0c0d, decoded: Data { portnum: 300, payload: [9, 8] } } }
    // prettier-ignore
    const meshPacket = [0x0d, 0x0d, 0x0c, 0x0b, 0x0a, 0x22, 0x07, 0x08, 0xac, 0x02, 0x12, 0x02, 0x09, 0x08];
    const fromRadio = [0x08, 0x01, 0x12, meshPacket.length, ...meshPacket];
    const stream = [...new TextEncoder().encode("INFO boot\r\n"), 0x94, 0xc3, 0x00, fromRadio.length, ...fromRadio];
    const d = new MeshtasticDeframer();
    const out = [...d.push(new Uint8Array(stream.slice(0, 9))), ...d.push(new Uint8Array(stream.slice(9)))];
    expect(out).toHaveLength(1);
    expect(decodeFromRadio(out[0])).toEqual({ from: 0x0a0b0c0d, portnum: 300, payload: new Uint8Array([9, 8]) });
  });

  it("ignores FromRadio messages that carry no packet", () => {
    expect(decodeFromRadio(new Uint8Array([0x08, 0x01, 0x38, 0x05]))).toBeNull();
  });
});

describe("serial radio over a Meshtastic node (fake serial streams)", () => {
  it("asks for the config stream, frames sends, and hears only its own port", async () => {
    const written: Uint8Array[] = [];
    const writable = new WritableStream<Uint8Array>({ write: (c) => void written.push(c) });
    let push!: (c: Uint8Array) => void;
    const readable = new ReadableStream<Uint8Array>({ start: (ctl) => void (push = (c) => ctl.enqueue(c)) });
    const radio = createSerialRadio({ readable, writable });
    const heard: number[][] = [];
    radio.onReceive((p) => heard.push([...p]));
    await radio.send(new Uint8Array([7, 7]));
    expect(written[0].slice(0, 2)).toEqual(new Uint8Array([0x94, 0xc3]));
    expect(written[0][4]).toBe(0x18); // ToRadio.want_config_id
    expect(written[1][4]).toBe(0x0a); // ToRadio.packet

    const fromRadio = (portLo: number, payload: number[]) => {
      const data = [0x08, portLo, 0x02, 0x12, payload.length, ...payload];
      const packet = [0x0d, 1, 0, 0, 0, 0x22, data.length, ...data];
      const msg = [0x12, packet.length, ...packet];
      return new Uint8Array([0x94, 0xc3, 0, msg.length, ...msg]);
    };
    push(fromRadio(0xac, [1, 2])); // port 300: ours
    push(fromRadio(0x81, [3])); // port 257: someone else's
    await new Promise((r) => setTimeout(r, 10));
    expect(heard).toEqual([[1, 2]]);
    await radio.close();
  });
});
