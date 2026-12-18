import { onAirBytes, PRESETS, timeOnAirMs, type LoraPreset } from "./airtime";
import type { Clock } from "./clock";

/** What the link layer needs from a radio: send a payload, hear payloads from the other end. */
export interface Radio {
  /** Resolves once the packet has left the radio (its airtime has passed, when known). */
  send(packet: Uint8Array): Promise<void>;
  onReceive(handler: (packet: Uint8Array) => void): () => void;
}

export type NodeName = "base" | "handheld";

export interface AirEvent {
  at: number;
  from: NodeName;
  bytes: number;
  airtimeMs: number;
  delivered: boolean;
  duplicated: boolean;
  delayedMs: number;
}

export interface LoopbackOptions {
  clock: Clock;
  preset?: LoraPreset;
  /** Seed for loss, reordering and duplicates, so a run is repeatable. */
  seed?: number;
  /** Chance a packet is lost. */
  loss?: number;
  /** Chance a packet takes a slower path (a relay), arriving after later packets. */
  reorder?: number;
  /** Chance a relay delivers a second copy. */
  duplicate?: number;
  /** Decide loss yourself, e.g. "pull the antenna" after packet 3. Overrides `loss`. */
  drop?: (info: { from: NodeName; index: number; packet: Uint8Array }) => boolean;
}

/** mulberry32: a small seeded PRNG. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Two simulated LoRa nodes on one half-duplex channel. A packet occupies the channel for its
 * time on air and arrives at the other node when it ends. This stands in for two Meshtastic
 * radios; it is not one.
 */
export function createLoopbackLink(options: LoopbackOptions) {
  const { clock } = options;
  const preset = options.preset ?? PRESETS.LONG_FAST;
  const random = rng(options.seed ?? 1);
  const handlers: Record<NodeName, Set<(p: Uint8Array) => void>> = { base: new Set(), handheld: new Set() };
  const sent: Record<NodeName, number> = { base: 0, handheld: 0 };
  const log: AirEvent[] = [];
  let busyUntil = 0;
  let airtimeMs = 0;

  const deliver = (to: NodeName, packet: Uint8Array) => {
    for (const h of [...handlers[to]]) h(packet.slice());
  };

  const radio = (from: NodeName): Radio => ({
    send(packet) {
      const to: NodeName = from === "base" ? "handheld" : "base";
      const index = sent[from]++;
      const toa = timeOnAirMs(onAirBytes(packet.length), preset);
      const start = Math.max(clock.now(), busyUntil);
      const end = start + toa;
      busyUntil = end;
      airtimeMs += toa;
      // Draw every random number each time, so one option does not shift another's sequence.
      const [r1, r2, r3, r4] = [random(), random(), random(), random()];
      const delayedMs = r2 < (options.reorder ?? 0) ? toa * (1 + 2 * r4) : 0;
      const duplicated = r3 < (options.duplicate ?? 0);
      const event: AirEvent = { at: start, from, bytes: packet.length, airtimeMs: toa, delivered: true, duplicated, delayedMs };
      log.push(event);
      const copy = packet.slice();
      // Loss is decided when the packet has finished its airtime, so pulling the antenna
      // mid-message loses the packets that were on air, not the ones already queued.
      clock.setTimeout(() => {
        const lost = options.drop ? options.drop({ from, index, packet: copy }) : r1 < (options.loss ?? 0);
        if (lost) {
          event.delivered = false;
          event.duplicated = false;
          return;
        }
        if (delayedMs > 0) clock.setTimeout(() => deliver(to, copy), delayedMs);
        else deliver(to, copy);
        if (duplicated) {
          airtimeMs += toa; // the relay's rebroadcast uses the channel too
          clock.setTimeout(() => deliver(to, copy), delayedMs + toa);
        }
      }, end - clock.now());
      return new Promise<void>((resolve) => clock.setTimeout(resolve, end - clock.now()));
    },
    onReceive(handler) {
      handlers[from].add(handler);
      return () => handlers[from].delete(handler);
    },
  });

  return {
    base: radio("base"),
    handheld: radio("handheld"),
    log,
    preset,
    stats: () => ({
      airtimeMs,
      packets: { ...sent },
      lost: log.filter((e) => !e.delivered).length,
    }),
  };
}

export type LoopbackLink = ReturnType<typeof createLoopbackLink>;
