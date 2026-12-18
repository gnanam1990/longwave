import { createParser, isElementNode, split, tokenize } from "@openuidev/lang-core";
import { longwaveLibrary } from "../library";
import { factStatements, type Facts } from "./facts";

/**
 * What a model's program may do on Longwave. The program travels over a slow radio and is
 * drawn on a handheld, so it is small, and it may only arrange components:
 * - no number literals, no digits in any script inside strings, and no operators (arithmetic,
 *   comparison, ternary, member access): every figure is a bare fact reference, f_...;
 * - no new f_ names;
 * - only facts the base station has; no Query, Mutation, @OpenUrl, @Set, @Reset or @Run;
 * - a Button may only use @ToAssistant to open one of the fixed screens;
 * - size caps sized for LoRa (about ten full packets).
 */
export const SCREENS = ["overview", "water", "trails", "weather", "team"] as const;
export type Screen = (typeof SCREENS)[number];

export const LIMITS = { maxChars: 2400, maxNodes: 40, maxDepth: 6, maxString: 80 };

export type Validation = { ok: true; factRefs: string[] } | { ok: false; reason: string };

type Token = { t: number; v?: string | number };
const kind = (src: string, i = 0) => (tokenize(src) as Token[])[i].t;
const NUMBER = kind("1");
const STRING = kind('"a"');
const IDENT = kind("a");
const TYPE = kind("A");
const AT = kind("@A");
const LPAREN = kind("(");
/** The only token kinds a model program may use: names, components, strings, lists, calls, @ToAssistant. */
const ALLOWED = new Set((tokenize('a = B("s", [c], @E("x"))\n') as Token[]).map((t) => t.t).concat(NUMBER));
const DIGIT = /\p{N}/u;

const fail = (reason: string): Validation => ({ ok: false, reason });

/** Names a disallowed token for the fallback reason, without echoing model text at length. */
function describe(tokens: Token[], i: number): string {
  const after = tokens[i + 1]?.v;
  return `after ${tokens[i - 1]?.v ?? "start"}${after === undefined ? "" : ` (before ${after})`}`.slice(0, 60);
}

function shape(node: unknown, depth = 1): { nodes: number; depth: number } {
  if (Array.isArray(node)) return node.map((n) => shape(n, depth)).reduce((a, b) => ({ nodes: a.nodes + b.nodes, depth: Math.max(a.depth, b.depth) }), { nodes: 0, depth: 0 });
  if (!isElementNode(node)) return { nodes: 0, depth: 0 };
  const inner = Object.values(node.props as Record<string, unknown>).map((v) => shape(v, depth + 1));
  return inner.reduce((a, b) => ({ nodes: a.nodes + b.nodes, depth: Math.max(a.depth, b.depth) }), { nodes: 1, depth });
}

export function validateAnswer(program: string, facts: Facts): Validation {
  if (program.length > LIMITS.maxChars) return fail(`program too long: ${program.length} > ${LIMITS.maxChars} chars`);
  let tokens: Token[];
  try {
    tokens = tokenize(program) as Token[];
  } catch (e) {
    return fail(`parse error: ${(e as Error).message}`);
  }
  const ids = (split(tokens as never) as { id: string }[]).map((s) => s.id);
  const redefined = ids.find((id) => id.startsWith("f_"));
  if (redefined) return fail(`program defines fact ${redefined}`);

  const refs: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.t === NUMBER) return fail(`number literal ${tok.v}: figures must be fact references`);
    if (!ALLOWED.has(tok.t)) return fail(`operator ${describe(tokens, i)} is not allowed: figures must be fact references`);
    if (tok.t === STRING && String(tok.v).length > LIMITS.maxString) return fail(`string longer than ${LIMITS.maxString} chars`);
    if (tok.t === STRING && DIGIT.test(String(tok.v))) return fail("a string contains a digit: figures must be fact references");
    if (tok.t === TYPE && (tok.v === "Query" || tok.v === "Mutation")) return fail(`${tok.v} is not allowed on the handheld`);
    if (tok.t === AT) {
      if (tok.v !== "ToAssistant") return fail(`@${tok.v} is not allowed on the handheld`);
      const message = tokens[i + 1]?.t === LPAREN && tokens[i + 2]?.t === STRING ? String(tokens[i + 2].v) : null;
      if (!message || !(SCREENS as readonly string[]).includes(message))
        return fail(`@ToAssistant must name a screen (${SCREENS.join(", ")})`);
    }
    if (tok.t === IDENT && String(tok.v).startsWith("f_")) {
      if (!(String(tok.v) in facts)) return fail(`unknown fact ${tok.v}`);
      if (!refs.includes(String(tok.v))) refs.push(String(tok.v));
    }
  }
  const full = `${program.trimEnd()}\n${factStatements(facts, refs)}`;
  const parsed = createParser(longwaveLibrary.toJSONSchema(), "Stack").parse(full);
  if (parsed.meta.errors.length) return fail(`parse error: ${parsed.meta.errors.map((e) => e.code).join(", ")}`);
  if (!parsed.root) return fail("parse error: no root");
  if (parsed.meta.unresolved.length) return fail(`unresolved names: ${parsed.meta.unresolved.join(", ")}`);
  const size = shape(parsed.root);
  if (size.nodes > LIMITS.maxNodes) return fail(`too many nodes: ${size.nodes} > ${LIMITS.maxNodes}`);
  if (size.depth > LIMITS.maxDepth) return fail(`too deep: ${size.depth} > ${LIMITS.maxDepth}`);
  return { ok: true, factRefs: refs };
}
