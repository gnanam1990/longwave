import { longwaveLibrary } from "../library";
import { computeFacts, DEMO_DATA, factStatements, type CampData, type Facts } from "./facts";
import { REPLAY, topicOf } from "./replay";
import { SCREENS, validateAnswer, type Screen } from "./validate";

export interface AnswerResult {
  /** The full program to transmit: the screen, then the facts it references. */
  program: string;
  mode: "live" | "replay";
  topic: Screen;
  /** Why a live answer was not used. */
  reason?: string;
}

export interface AnswerOptions {
  env: Record<string, string | undefined>;
  /** Defaults to the data snapshot time (the demo data is synthetic and frozen). */
  now?: Date;
  data?: CampData;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export const MAX_QUESTION = 200;
const MAX_RESPONSE_CHARS = 64_000;

const PREAMBLE = [
  "You design one small screen for a handheld radio in a mountain camp, written in OpenUI Lang.",
  "The screen travels over LoRa at about 1 kbps, one statement per packet, so keep it short: 3 to 8 statements.",
].join("\n");

export function systemPrompt(): string {
  return (longwaveLibrary as unknown as { prompt(o: object): string }).prompt({
    preamble: PREAMBLE,
    additionalRules: [
      "Every number on screen must be a reference to one of the facts in the request (names start with f_). Never write a number literal and never define a name that starts with f_.",
      "Table columns take a fact list, for example Col(\"Litres\", f_water_litres).",
      `A Button may only use @ToAssistant with exactly one of these screen names: ${SCREENS.join(", ")}. Never use @OpenUrl, @Set, @Reset, @Run, Query or Mutation.`,
      "Strings are short labels, at most 80 characters. Do not copy figures into labels.",
      "Reply with the program only.",
    ],
  });
}

/** The first fenced block when the model wrapped its program, otherwise the whole reply. */
export function extractProgram(content: string): string {
  const fenced = /```[^\n`]*\n([\s\S]*?)```/.exec(content);
  if (fenced?.[1] !== undefined) return fenced[1].trim();
  return content.trim();
}

const clean = (q: string) => q.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_QUESTION);

function replay(topic: Screen, facts: Facts, reason?: string): AnswerResult {
  const program = REPLAY[topic];
  const check = validateAnswer(program, facts);
  if (!check.ok) throw new Error(`recorded screen ${topic} is invalid: ${check.reason}`);
  return { program: `${program}\n${factStatements(facts, check.factRefs)}`, mode: "replay", topic, ...(reason ? { reason } : {}) };
}

async function callModel(question: string, facts: Facts, o: AnswerOptions): Promise<string> {
  const base = (o.env.MODEL_BASE_URL ?? "https://api.thesys.dev/v1").replace(/\/$/, "");
  const user = JSON.stringify({ question: `<untrusted>${question}</untrusted>`, screens: SCREENS, facts });
  const response = await (o.fetch ?? globalThis.fetch)(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${o.env.THESYS_API_KEY}` },
    body: JSON.stringify({
      model: o.env.MODEL_NAME,
      stream: false,
      messages: [
        { role: "system", content: systemPrompt() },
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
  });
  if (!response.ok) throw new Error(`provider status ${response.status}`);
  const raw = await response.text();
  if (raw.length > MAX_RESPONSE_CHARS) throw new Error("provider response too large");
  const content = (JSON.parse(raw) as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("provider returned no program");
  return extractProgram(content);
}

/**
 * Answer a question from the handheld. Replay mode (the default) picks a recorded screen.
 * Live mode (GENERATION_MODE=live with THESYS_API_KEY and MODEL_NAME) asks the model to arrange
 * a screen, validates it, and falls back to the recorded screen with a reason on any problem.
 * The live answer is complete before it is transmitted: the radio, not the model, is the slow part.
 */
export async function answer(question: string, o: AnswerOptions): Promise<AnswerResult> {
  const q = clean(question);
  const data = o.data ?? DEMO_DATA;
  const facts = computeFacts(data, o.now ?? new Date(data.asOfIso));
  const topic = topicOf(q);
  const live = o.env.GENERATION_MODE === "live" && o.env.THESYS_API_KEY && o.env.MODEL_NAME;
  if (!live) return replay(topic, facts);
  let program: string;
  try {
    program = await callModel(q, facts, o);
  } catch (e) {
    return replay(topic, facts, `provider error: ${(e as Error).message}`);
  }
  const check = validateAnswer(program, facts);
  if (!check.ok) return replay(topic, facts, `live output rejected: ${check.reason}`);
  return { program: `${program.trimEnd()}\n${factStatements(facts, check.factRefs)}`, mode: "live", topic };
}
