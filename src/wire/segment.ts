import { split, tokenize } from "@openuidev/lang-core";

/**
 * Cuts program text into statement segments, one per packet.
 *
 * Boundaries come from lang-core's own tokenizer and statement splitter, so a multi-line
 * statement, a string with brackets in it, or a comment lands in the same segment the parser
 * would give it. Segment i runs from statement i's first character to statement i+1's first
 * character, and any text before the first statement rides with the first segment, so the
 * segments joined in order are exactly the input text: a receiver that gets every packet
 * parses the same bytes the model wrote.
 */
export interface Segments {
  /** Segments whose statement is finished. */
  complete: string[];
  /** While streaming, the statement still being written (empty when not streaming). */
  rest: string;
}

type Token = { t: number };
type RawStmt = { start?: number; end?: number };

// Token kinds, read from lang-core's own lexer so they follow its numbering.
const NEWLINE = (tokenize("\n") as Token[])[0].t;
const EOF = (tokenize("") as Token[])[0].t;

function statements(text: string): { start: number; end: number }[] {
  let stmts: RawStmt[];
  try {
    stmts = split(tokenize(text) as never) as RawStmt[];
  } catch {
    return [];
  }
  return stmts.map((s) => {
    if (s.start === undefined || s.end === undefined) throw new Error("lang-core split() gave no source offsets");
    return { start: s.start, end: s.end };
  });
}

/**
 * While streaming, a statement is finished only once a real token follows it: a newline alone
 * is not enough, because the next line may continue it (a multi-line ternary starts with `?`).
 */
function hasTokenAfter(text: string, at: number): boolean {
  try {
    return (tokenize(text.slice(at)) as Token[]).some((t) => t.t !== NEWLINE && t.t !== EOF);
  } catch {
    return false;
  }
}

export function segmentProgram(text: string, options: { streaming: boolean }): Segments {
  const stmts = statements(text);
  if (stmts.length === 0) {
    if (options.streaming) return { complete: [], rest: text };
    return { complete: text ? [text] : [], rest: "" };
  }
  const bounds = [0, ...stmts.slice(1).map((s) => s.start), text.length];
  const segments = bounds.slice(0, -1).map((b, i) => text.slice(b, bounds[i + 1]));
  if (!options.streaming) return { complete: segments, rest: "" };
  const last = stmts[stmts.length - 1];
  const open = segments.pop()!;
  if (!hasTokenAfter(text, last.end)) return { complete: segments, rest: open };
  // The last statement is finished; what follows it (a half-written line) is the open rest.
  const cut = last.end + 1 - bounds[bounds.length - 2];
  return { complete: [...segments, open.slice(0, cut)], rest: open.slice(cut) };
}
