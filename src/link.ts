import type { Clock } from "./radio/clock";
import type { Radio } from "./radio/loopback";
import type { Dictionary } from "./wire/codec";
import { decodeAck, decodeHeader, withWantAck, type Ack } from "./wire/header";
import { Packetizer, Reassembler, type AcceptResult, type ReassemblyStatus } from "./wire/packets";

export interface SendResult {
  delivered: boolean;
  /** Data packets in the message (not counting retransmits). */
  packets: number;
  retransmits: number;
  /** Retransmit rounds used. */
  rounds: number;
  /** What the handheld was still missing when the sender stopped. */
  missing: number[];
  /** Set when the radio refused a packet (for example, it was unplugged); the send stops there. */
  error?: string;
}

export interface SenderOptions {
  radio: Radio;
  clock: Clock;
  dictionary: Dictionary;
  msgId: number;
  /** How long to wait for an ack after the last packet of a round has left the radio. */
  ackTimeoutMs?: number;
  maxRounds?: number;
  onPacket?: (packet: Uint8Array, retransmit: boolean) => void;
  onAck?: (ack: Ack) => void;
}

/**
 * The base station's end: streams statements out as the model writes them, then repairs gaps.
 *
 * Only the final packet asks for an ack. The ack is a bitmap, so one round resends exactly the
 * missing statements, and the last packet of each round asks again. With no ack at all, the
 * sender resends the final packet. It stops after `maxRounds` rounds.
 */
export class LinkSender {
  private readonly o: Required<Pick<SenderOptions, "ackTimeoutMs" | "maxRounds">> & SenderOptions;
  private readonly packetizer: Packetizer;
  private readonly sent: Uint8Array[] = [];
  private lastTx: Promise<void> = Promise.resolve();
  private lastSeq = -1;
  private state: "streaming" | "sending" | "awaiting" | "done" = "streaming";
  private timer: number | null = null;
  private rounds = 0;
  private retransmits = 0;
  private missing: number[] = [];
  private failure: string | null = null;
  private finish: (r: SendResult) => void = () => undefined;
  private readonly unsubscribe: () => void;

  constructor(options: SenderOptions) {
    this.o = { ackTimeoutMs: 4000, maxRounds: 3, ...options };
    this.packetizer = new Packetizer({ msgId: options.msgId, dictionary: options.dictionary });
    this.unsubscribe = options.radio.onReceive((bytes) => this.onPacket(bytes));
  }

  push(chunk: string): void {
    for (const p of this.packetizer.push(chunk)) this.transmit(p, false);
  }

  end(): Promise<SendResult> {
    for (const p of this.packetizer.end()) this.transmit(p, false);
    this.lastSeq = this.sent.length - 1;
    this.missing = this.sent.map((_, i) => i);
    return new Promise((resolve) => {
      this.finish = resolve;
      this.afterRound();
    });
  }

  private transmit(packet: Uint8Array, retransmit: boolean) {
    const { seq } = decodeHeader(packet);
    if (!retransmit) this.sent[seq] = packet;
    this.o.onPacket?.(packet, retransmit);
    this.lastTx = this.o.radio.send(packet).catch((e: unknown) => {
      this.failure ??= (e as Error)?.message ?? String(e);
    });
  }

  private afterRound() {
    this.state = "sending";
    void this.lastTx.then(() => {
      if (this.failure !== null) return this.done(false);
      if (this.state !== "sending") return;
      this.state = "awaiting";
      this.timer = this.o.clock.setTimeout(() => this.retry([this.lastSeq]), this.o.ackTimeoutMs);
    });
  }

  private onPacket(bytes: Uint8Array) {
    let ack: Ack;
    try {
      const h = decodeHeader(bytes);
      if (h.kind !== "ack" || h.msgId !== this.o.msgId || h.fingerprint !== this.o.dictionary.fingerprint) return;
      ack = decodeAck(bytes);
    } catch {
      return;
    }
    if (this.state === "done" || this.lastSeq < 0) return;
    this.o.onAck?.(ack);
    const missing = [
      ...ack.missing.filter((s) => s <= this.lastSeq),
      ...(ack.lastSeen ? [] : range(ack.highestSeq + 1, this.lastSeq)),
    ];
    this.missing = missing;
    if (missing.length === 0) return this.done(true);
    // Acks that arrive while a round is still on air describe the previous round: ignore them.
    if (this.state === "awaiting") this.retry(missing);
  }

  private retry(seqs: number[]) {
    if (this.timer !== null) this.o.clock.clearTimeout(this.timer);
    this.timer = null;
    if (this.rounds >= this.o.maxRounds) return this.done(false);
    this.rounds += 1;
    const unique = [...new Set(seqs)].sort((a, b) => a - b);
    unique.forEach((s, i) => this.transmit(withWantAck(this.sent[s], i === unique.length - 1), true));
    this.retransmits += unique.length;
    this.afterRound();
  }

  private done(delivered: boolean) {
    if (this.state === "done") return;
    this.state = "done";
    if (this.timer !== null) this.o.clock.clearTimeout(this.timer);
    this.unsubscribe();
    this.finish({
      delivered,
      packets: this.sent.length,
      retransmits: this.retransmits,
      rounds: this.rounds,
      missing: delivered ? [] : this.missing,
      ...(this.failure !== null ? { error: this.failure } : {}),
    });
  }
}

const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

export interface ReceiverOptions {
  radio: Radio;
  dictionary: Dictionary;
  /** Called with the program text after every new data packet. */
  onUpdate: (text: string, status: ReassemblyStatus) => void;
  onPacket?: (result: AcceptResult) => void;
}

/** The handheld's end: reassembles the program, renders as statements land, acks on request. */
export class LinkReceiver {
  private readonly reassembler: Reassembler;
  private readonly unsubscribe: () => void;

  constructor(private readonly o: ReceiverOptions) {
    this.reassembler = new Reassembler({ dictionary: o.dictionary });
    this.unsubscribe = o.radio.onReceive((bytes) => this.onPacket(bytes));
  }

  private onPacket(bytes: Uint8Array) {
    const r = this.reassembler.accept(bytes);
    this.o.onPacket?.(r);
    if (r.kind !== "data" && r.kind !== "duplicate") return;
    if (r.wantAck) {
      const ack = this.reassembler.ack();
      if (ack) void this.o.radio.send(ack);
    }
    if (r.kind === "data") this.o.onUpdate(this.reassembler.text(), this.reassembler.status());
  }

  status(): ReassemblyStatus {
    return this.reassembler.status();
  }

  text(): string {
    return this.reassembler.text();
  }

  dispose(): void {
    this.unsubscribe();
  }
}
