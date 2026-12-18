import { createParser } from "@openuidev/lang-core";
import { describe, expect, it } from "vitest";
import { LinkReceiver, LinkSender, type SendResult } from "../src/link";
import { longwaveLibrary } from "../src/library";
import { VirtualClock } from "../src/radio/clock";
import { createLoopbackLink, type LoopbackOptions } from "../src/radio/loopback";
import { decodeHeader } from "../src/wire/header";
import { buildDictionary } from "../src/wire/codec";
import type { ReassemblyStatus } from "../src/wire/packets";

const dictionary = buildDictionary(longwaveLibrary);

const PROGRAM = [
  "root = Stack([title, water, note])",
  'title = Text("Ridge Camp: water", "heading")',
  'water = Table([Col("Source", f_names), Col("Litres", f_litres)])',
  'f_names = ["North tank", "Spring", "Lake pump"]',
  "f_litres = [120, 0, 40]",
  'note = Tag("Spring is dry", "red")',
].join("\n");

/** Send PROGRAM in small chunks, as a model streams, and run the simulated air until quiet. */
async function transmit(options: Omit<LoopbackOptions, "clock"> = {}, maxRounds = 3) {
  const clock = new VirtualClock();
  const link = createLoopbackLink({ clock, ...options });
  const updates: { text: string; status: ReassemblyStatus }[] = [];
  const receiver = new LinkReceiver({ radio: link.handheld, dictionary, onUpdate: (text, status) => updates.push({ text, status }) });
  const sender = new LinkSender({ radio: link.base, clock, dictionary, msgId: 3, maxRounds });
  for (let i = 0; i < PROGRAM.length; i += 7) sender.push(PROGRAM.slice(i, i + 7));
  const done = sender.end();
  await clock.runUntilIdle();
  const result: SendResult = await done;
  receiver.dispose();
  return { result, updates, link, clock, final: updates.at(-1)! };
}

const parse = (text: string) => createParser(longwaveLibrary.toJSONSchema(), "Stack").parse(text);

describe("one statement per packet over a simulated LoRa link", () => {
  it("delivers the exact program with no retransmits on a clean channel", async () => {
    const { result, final, link } = await transmit();
    expect(final.text).toBe(PROGRAM);
    expect(final.status.complete).toBe(true);
    expect(result).toMatchObject({ delivered: true, packets: 6, retransmits: 0 });
    // Six data packets out, one ack back.
    expect(link.log.filter((e) => e.from === "base")).toHaveLength(6);
    expect(link.log.filter((e) => e.from === "handheld")).toHaveLength(1);
  });

  it("renders statement by statement while packets arrive", async () => {
    const { updates } = await transmit();
    expect(updates.map((u) => u.status.statements)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("keeps the page valid when one packet is lost, then repairs it from the ack", async () => {
    let dropped = false;
    const { result, updates, final } = await transmit({
      drop: ({ from, packet }) => {
        if (from !== "base" || dropped || decodeHeader(packet).seq !== 4) return false;
        return (dropped = true);
      },
    });
    const gap = updates.find((u) => u.status.lastSeq !== null && !u.status.complete)!;
    expect(gap.status.missing).toEqual([4]);
    expect(gap.text).not.toContain("f_litres =");
    const parsed = parse(gap.text);
    expect(parsed.meta.errors).toEqual([]);
    expect(parsed.meta.unresolved).toContain("f_litres");
    expect(final.text).toBe(PROGRAM);
    expect(result).toMatchObject({ delivered: true, retransmits: 1, rounds: 1 });
  });

  it("asks again when the final packet is lost and no ack comes back", async () => {
    let dropped = false;
    const { result, final } = await transmit({
      drop: ({ from, packet }) => {
        if (from !== "base" || dropped || !decodeHeader(packet).last) return false;
        return (dropped = true);
      },
    });
    expect(final.text).toBe(PROGRAM);
    expect(result).toMatchObject({ delivered: true, retransmits: 1 });
  });

  it("gives up after its retry budget when the antenna is pulled, keeping what arrived", async () => {
    const { result, final } = await transmit({ drop: ({ from, index }) => from === "base" && index >= 2 });
    expect(result.delivered).toBe(false);
    expect(result.rounds).toBe(3);
    expect(final.text).toBe(PROGRAM.split("\n").slice(0, 2).join("\n") + "\n");
    expect(parse(final.text).meta.errors).toEqual([]);
  });

  it("survives a noisy mesh: loss, reordering and duplicates", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { result, final } = await transmit({ seed, loss: 0.25, reorder: 0.4, duplicate: 0.2 }, 8);
      expect(result.delivered, `seed ${seed}`).toBe(true);
      expect(final.text, `seed ${seed}`).toBe(PROGRAM);
    }
  });
});

describe("radio failures", () => {
  it("finishes with delivered false when the radio stops accepting packets (unplugged)", async () => {
    const clock = new VirtualClock();
    let sends = 0;
    const radio = {
      send: () => (++sends > 2 ? Promise.reject(new Error("device unplugged")) : Promise.resolve()),
      onReceive: () => () => undefined,
    };
    const sender = new LinkSender({ radio, clock, dictionary, msgId: 9 });
    sender.push(PROGRAM);
    const done = sender.end();
    await clock.runUntilIdle();
    const result = await done;
    expect(result.delivered).toBe(false);
    expect(result.error).toMatch(/unplugged/);
    expect(result.rounds).toBe(0);
  });
});
