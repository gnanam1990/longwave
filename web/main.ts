/**
 * The Longwave page: a base station and a handheld, side by side.
 *
 * Default: both run in this page over a SIMULATED LoRa link with real LongFast timing.
 * Experimental: connect a Meshtastic node over Web Serial and run one role per device
 * (not yet tested on radios).
 */
import type { ActionEvent } from "@openuidev/lang-core";
import { answer } from "../src/base/answer";
import { SCREENS } from "../src/base/validate";
import { longwaveLibrary } from "../src/library";
import { LinkReceiver, LinkSender } from "../src/link";
import { dutyCycleLimit, onAirBytes, PRESETS, timeOnAirMs, type PresetName } from "../src/radio/airtime";
import { realClock, type Clock } from "../src/radio/clock";
import { createLoopbackLink, type Radio } from "../src/radio/loopback";
import { createSerialRadio } from "../src/radio/meshtastic";
import { createLongwaveSession, type LongwaveSession } from "../src/render/session";
import { toVNode, type VNode } from "../src/render/vdom";
import { buildDictionary } from "../src/wire/codec";
import { decodeHeader } from "../src/wire/header";
import type { ReassemblyStatus } from "../src/wire/packets";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dictionary = buildDictionary(longwaveLibrary);

// ── DOM rendering of the virtual DOM ──

function toDom(node: VNode | string): Node {
  if (typeof node === "string") return document.createTextNode(node);
  const el = document.createElement(node.tag);
  for (const [k, v] of Object.entries(node.attrs)) el.setAttribute(k, v);
  if (node.tag === "input") (el as HTMLInputElement).value = node.attrs.value ?? "";
  const c = node.control;
  if (c?.click) el.addEventListener("click", () => void c.click!());
  if (c?.input && node.tag === "input") el.addEventListener("change", (e) => c.input!((e.target as HTMLInputElement).value));
  if (c?.input && node.tag === "select") el.addEventListener("change", (e) => c.input!((e.target as HTMLSelectElement).value));
  for (const child of node.children) el.appendChild(toDom(child));
  return el;
}

// ── Time: real LoRa timing, optionally sped up ──

function scaledClock(scale: () => number): Clock {
  return {
    now: () => realClock.now() * scale(),
    setTimeout: (fn, ms) => realClock.setTimeout(fn, ms / scale()),
    clearTimeout: (id) => realClock.clearTimeout(id),
  };
}

// ── State ──

// Random start: after a reload, new ids must not match the handheld's recent ones (it drops those as stale).
let msgId = Math.floor(Math.random() * 256);
let session: LongwaveSession | null = null;
let receiver: LinkReceiver | null = null;
let antennaPulled = false;
let stats = { packets: 0, resent: 0, airtimeMs: 0, lost: 0 };
let serial: (Radio & { close(): Promise<void> }) | null = null;

const presetName = () => $<HTMLSelectElement>("preset").value as PresetName;
const speed = () => Number($<HTMLSelectElement>("speed").value);
const clock = scaledClock(speed);

function log(text: string, cls = "") {
  const li = document.createElement("li");
  li.textContent = `${(clock.now() / 1000).toFixed(1).padStart(6)}s  ${text}`;
  if (cls) li.className = cls;
  const list = $("log");
  list.prepend(li);
  while (list.children.length > 200) list.lastChild?.remove();
}

function showStats() {
  const budget = 3600_000 * dutyCycleLimit("EU_868");
  $("stats").textContent =
    `${stats.packets} packets · ${stats.resent} resent · ${stats.lost} lost · ` +
    `${(stats.airtimeMs / 1000).toFixed(1)} s on air (est.) · ${((100 * stats.airtimeMs) / budget).toFixed(1)}% of EU hourly budget`;
}

function drawScreen(status?: ReassemblyStatus) {
  const screen = $("screen");
  screen.replaceChildren(toDom(toVNode(session?.view() ?? null, session?.tree()?.root ?? null)));
  if (!status) return;
  const total = status.lastSeq === null ? "?" : String(status.lastSeq + 1);
  $("counter").textContent = `${status.received}/${total} packets · ${status.statements} statements`;
  const banner = $("banner");
  banner.hidden = status.missing.length === 0;
  banner.textContent = `Lost packet${status.missing.length > 1 ? "s" : ""} #${status.missing.join(", #")}: the page is still valid, waiting for a resend`;
}

function newSession(): LongwaveSession {
  session?.unmount();
  session = createLongwaveSession({
    library: longwaveLibrary,
    onAction: (e: ActionEvent) => {
      // Buttons may only open a fixed screen. The base station's validator enforces it; the handheld
      // checks again, because a packet can come from any node on the channel.
      const screen = e.humanFriendlyMessage;
      if (e.type === "continue_conversation" && (SCREENS as readonly string[]).includes(screen)) void ask(screen);
    },
    onRender: () => drawScreen(),
  });
  return session;
}

// ── Base station: get a program (server if present, else in-page replay) ──

async function getProgram(question: string): Promise<{ program: string; mode: string; reason?: string }> {
  try {
    const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }) });
    if (res.ok) return { program: await res.text(), mode: res.headers.get("x-mode") ?? "replay", reason: res.headers.get("x-reason") ?? undefined };
  } catch {
    // No base-station server (e.g. opened from a static host): answer in the page.
  }
  return answer(question, { env: {} });
}

async function ask(question: string) {
  const q = question.trim().slice(0, 200);
  if (!q) return;
  const { program, mode, reason } = await getProgram(q);
  $("mode").textContent = mode.toUpperCase();
  $("mode").className = `badge ${mode === "live" ? "live" : "replay"}`;
  log(`question "${q}" -> ${program.split("\n").length} statements, ${mode}${reason ? ` (${reason})` : ""}`, "q");
  if (serial) return transmit(program, serial, null);
  const preset = PRESETS[presetName()];
  const link = createLoopbackLink({ clock, preset, drop: ({ from }) => from === "base" && antennaPulled });
  receiver?.dispose();
  newSession();
  receiver = new LinkReceiver({
    radio: link.handheld,
    dictionary,
    onUpdate: (text, status) => {
      session!.update(text, !status.complete);
      drawScreen(status);
      log(`handheld: ${status.statements} statements${status.complete ? ", complete" : ""}`, "rx");
    },
  });
  await transmit(program, link.base, link);
}

async function transmit(program: string, radio: Radio, link: ReturnType<typeof createLoopbackLink> | null) {
  msgId = (msgId + 1) & 0xff;
  const preset = PRESETS[presetName()];
  const lostBefore = stats.lost;
  const countLost = () => {
    if (link) stats.lost = lostBefore + link.stats().lost;
    showStats();
  };
  const sender = new LinkSender({
    radio,
    clock,
    dictionary,
    msgId,
    ackTimeoutMs: 6000,
    onPacket: (p, retransmit) => {
      const h = decodeHeader(p);
      stats.packets += 1;
      if (retransmit) stats.resent += 1;
      stats.airtimeMs += timeOnAirMs(onAirBytes(p.length), preset);
      log(`base -> #${h.seq} ${p.length} B${h.compressed ? " deflate" : ""}${h.wantAck ? " ack?" : ""}${retransmit ? " RESEND" : ""}`, "tx");
      showStats();
    },
    onAck: (a) => {
      countLost();
      log(`base <- ack, missing ${a.missing.length ? `#${a.missing.join(", #")}` : "none"}`, "ack");
    },
  });
  for (let i = 0; i < program.length; i += 24) sender.push(program.slice(i, i + 24));
  const result = await sender.end();
  countLost();
  const why = result.error ? `radio error: ${result.error}` : `missing #${result.missing.join(", #")}`;
  log(result.delivered ? "delivered" : `not delivered, ${why}`, result.delivered ? "ok" : "bad");
}

// ── Experimental: Meshtastic over Web Serial ──

async function connectSerial() {
  const nav = navigator as Navigator & { serial?: { requestPort(): Promise<{ open(o: object): Promise<void>; readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }> } };
  if (!nav.serial) return log("Web Serial is not available in this browser (try Chrome or Edge on desktop)", "bad");
  const port = await nav.serial.requestPort();
  await port.open({ baudRate: 115200 });
  serial = createSerialRadio({ readable: port.readable, writable: port.writable, onError: (e) => log(`serial: ${String(e)}`, "bad") });
  const role = $<HTMLSelectElement>("role").value;
  $("linkmode").textContent = `MESHTASTIC SERIAL (${role}, untested)`;
  if (role === "handheld") {
    receiver?.dispose();
    newSession();
    receiver = new LinkReceiver({
      radio: serial,
      dictionary,
      onUpdate: (text, status) => {
        session!.update(text, !status.complete);
        drawScreen(status);
      },
    });
  }
  log(`connected to a Meshtastic node as ${role}. Check your licence and region settings before transmitting.`, "q");
}

// ── Wiring ──

$<HTMLFormElement>("askform").addEventListener("submit", (e) => {
  e.preventDefault();
  void ask($<HTMLInputElement>("question").value);
});
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-q]")) b.addEventListener("click", () => void ask(b.dataset.q!));
$<HTMLInputElement>("antenna").addEventListener("change", (e) => {
  antennaPulled = (e.target as HTMLInputElement).checked;
  log(antennaPulled ? "antenna pulled: base packets are lost" : "antenna back", "bad");
});
$("serial").addEventListener("click", () => void connectSerial().catch((e) => log(`serial: ${String(e)}`, "bad")));
$("reset").addEventListener("click", () => {
  stats = { packets: 0, resent: 0, airtimeMs: 0, lost: 0 };
  showStats();
});
showStats();
newSession();
drawScreen();
