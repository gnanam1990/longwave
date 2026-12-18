/**
 * pnpm demo [--question "..."] [--clean] [--drop <seq>] [--loss 0.2] [--seed 1] [--preset LONG_FAST]
 * pnpm longwave send <file.oui> [same options]
 * pnpm longwave prompt
 *
 * Runs the base station and the handheld over a SIMULATED LoRa link (no radio), on a virtual
 * clock, and prints every packet, the airtime, and the screen the handheld ends up drawing.
 */
import fs from "node:fs";
import path from "node:path";
import { answer, systemPrompt } from "./base/answer";
import { longwaveLibrary } from "./library";
import { LinkReceiver, LinkSender } from "./link";
import { dutyCycleLimit, PRESETS, type PresetName } from "./radio/airtime";
import { VirtualClock } from "./radio/clock";
import { createLoopbackLink } from "./radio/loopback";
import { createLongwaveSession } from "./render/session";
import { toHtml, toVNode, type VNode } from "./render/vdom";
import { buildDictionary } from "./wire/codec";
import { decodeHeader } from "./wire/header";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

/** The handheld screen as plain text, for the terminal. */
function asText(node: VNode | string, out: string[] = [], indent = ""): string[] {
  if (typeof node === "string") return out;
  const text = (n: VNode | string): string => (typeof n === "string" ? n : n.children.map(text).join(""));
  const cls = node.attrs.class ?? "";
  if (cls.includes("lw-heading")) out.push(`${indent}${text(node).toUpperCase()}`, `${indent}${"=".repeat(text(node).length)}`);
  else if (node.tag === "p") out.push(indent + text(node));
  else if (cls.startsWith("lw-tag")) out.push(`${indent}[${cls.replace(/.*lw-tag-/, "").toUpperCase()}] ${text(node)}`);
  else if (cls === "lw-metric") out.push(`${indent}${text(node.children[0])}: ${text(node.children[1])}`);
  else if (node.tag === "button") out.push(`${indent}[ ${text(node)} ]`);
  else if (node.tag === "table") {
    const rows = (node.children as VNode[]).flatMap((part) => (part.children as VNode[]).map((tr) => tr.children.map(text)));
    const widths = rows[0]?.map((_, c) => Math.max(...rows.map((r) => (r[c] ?? "").length))) ?? [];
    for (const r of rows) out.push(indent + r.map((cell, c) => cell.padEnd(widths[c])).join("  "));
  } else if (cls === "lw-card") {
    out.push(`${indent}+ ${text(node.children[0])}`);
    node.children.slice(1).forEach((c) => asText(c, out, indent + "  "));
  } else node.children.forEach((c) => asText(c, out, indent));
  return out;
}

const preview = (s: string) => JSON.stringify(s.length > 44 ? `${s.slice(0, 44)}...` : s);
const seconds = (ms: number) => `${(ms / 1000).toFixed(2).padStart(6)}s`;

async function transmit(program: string, label: string) {
  const presetName = (option("preset", "LONG_FAST") as PresetName) ?? "LONG_FAST";
  const preset = PRESETS[presetName];
  if (!preset) throw new Error(`unknown preset ${presetName}; use ${Object.keys(PRESETS).join(", ")}`);
  const dropSeq = flag("clean") ? -1 : Number(option("drop", "3"));
  const loss = Number(option("loss", "0"));
  const dictionary = buildDictionary(longwaveLibrary);
  const clock = new VirtualClock();
  let dropped = false;
  const link = createLoopbackLink({
    clock,
    preset,
    seed: Number(option("seed", "1")),
    loss,
    drop:
      dropSeq >= 0
        ? ({ from, packet }) => {
            if (from !== "base" || dropped || decodeHeader(packet).seq !== dropSeq) return false;
            return (dropped = true);
          }
        : loss > 0
          ? undefined
          : () => false,
  });

  console.log(`Longwave demo: ${label}`);
  console.log(`link: SIMULATED ${preset.name} (SF${preset.spreadingFactor}, ${preset.bandwidthHz / 1000} kHz), no radio involved`);
  if (dropSeq >= 0) console.log(`fault: packet #${dropSeq} is lost the first time it is sent ("pull the antenna")`);
  console.log("");

  const session = createLongwaveSession({ library: longwaveLibrary });
  const receiver = new LinkReceiver({
    radio: link.handheld,
    dictionary,
    onUpdate: (text, status) => {
      session.update(text, !status.complete);
      const gap = status.missing.length ? `  missing #${status.missing.join(", #")}` : "";
      console.log(`${seconds(clock.now())}  handheld   ${status.statements} statement${status.statements === 1 ? "" : "s"} on screen${gap}${status.complete ? "  COMPLETE" : ""}`);
    },
  });
  const sender = new LinkSender({
    radio: link.base,
    clock,
    dictionary,
    msgId: 1,
    onPacket: (p, retransmit) => {
      const h = decodeHeader(p);
      console.log(
        `${seconds(clock.now())}  base  ->   #${String(h.seq).padEnd(3)} ${String(p.length).padStart(3)} B ${h.compressed ? "deflate" : "raw    "}` +
          `${h.wantAck ? " ack?" : "     "}${retransmit ? " RESEND" : " queued"}`,
      );
    },
    onAck: (a) =>
      console.log(`${seconds(clock.now())}  base  <-   ack: has ${a.received.length}, missing ${a.missing.length ? `#${a.missing.join(", #")}` : "none"}`),
  });
  for (let i = 0; i < program.length; i += 24) sender.push(program.slice(i, i + 24));
  const done = sender.end();
  await clock.runUntilIdle();
  const result = await done;
  receiver.dispose();

  const vnode = toVNode(session.view(), session.tree()?.root ?? null);
  const stats = link.stats();
  console.log("");
  console.log("Handheld screen:");
  console.log(asText(vnode).map((l) => `  | ${l}`).join("\n"));
  console.log("");
  console.log(
    `${result.delivered ? "Delivered" : "NOT delivered"}: ${result.packets} packets, ${result.retransmits} resent, ` +
      `${stats.lost} lost on air, ${(stats.airtimeMs / 1000).toFixed(1)} s airtime (estimate), ` +
      `${((100 * stats.airtimeMs) / (3600_000 * dutyCycleLimit("EU_868"))).toFixed(1)}% of an hour's EU 868 duty-cycle budget`,
  );
  const outDir = path.resolve("out/demo");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "screen.html"), `<!doctype html><meta charset="utf-8"><title>Longwave screen</title>\n${toHtml(vnode)}\n`);
  fs.writeFileSync(path.join(outDir, "packets.json"), JSON.stringify(link.log, null, 2) + "\n");
  fs.writeFileSync(path.join(outDir, "program.oui"), program);
  console.log(`wrote ${path.relative(process.cwd(), outDir)}/screen.html, packets.json, program.oui`);
  session.unmount();
  process.exitCode = result.delivered ? 0 : 1;
}

const [command = "demo", file] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (command === "prompt") {
  console.log(systemPrompt());
} else if (command === "send") {
  if (!file) throw new Error("usage: pnpm longwave send <file.oui>");
  await transmit(fs.readFileSync(file, "utf8"), path.basename(file));
} else if (command === "demo") {
  const question = option("question", "who hasn't checked in?")!;
  const r = await answer(question, { env: process.env });
  console.log(`question: ${preview(question)} -> ${r.topic} screen, ${r.mode.toUpperCase()} mode${r.reason ? ` (${r.reason})` : ""}`);
  await transmit(r.program, `"${question}"`);
} else {
  console.error(`unknown command ${command}; use demo, send or prompt`);
  process.exitCode = 2;
}
