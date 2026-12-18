/**
 * Time for the link layer. Tests and the terminal demo use a virtual clock, so a minute of LoRa
 * airtime runs in milliseconds and every run is repeatable; the browser uses the real clock.
 */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

export const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/** Lets pending promise callbacks run before the next simulated event. */
const yieldToPromises = () =>
  new Promise<void>((resolve) => (typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0)));

export class VirtualClock implements Clock {
  private time = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  /** Run events in time order until none are left. Throws if simulated time runs past the limit. */
  async runUntilIdle(limitMs = 24 * 3600 * 1000): Promise<void> {
    for (;;) {
      await yieldToPromises();
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (!next || entry[1].at < next[1].at) next = entry;
      if (!next) return;
      if (next[1].at > limitMs) throw new Error(`simulation passed ${limitMs} ms`);
      this.timers.delete(next[0]);
      this.time = next[1].at;
      next[1].fn();
    }
  }
}
