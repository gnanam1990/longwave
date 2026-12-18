/**
 * Level 2 (interaction) cases: mount the program in a Longwave session, replay the clicks and
 * typing through the controls the handheld renderer actually draws, then compare host events,
 * state and tool calls with interactions.json.
 *
 * Follows lang-core's headless interaction runner
 * (runtime/renderer/__tests__/conformance.interactions.test.ts, thesysdev/openui, MIT) by way of
 * Inkback's runner. A step whose id is not a drawn control of the right kind fails the case.
 */
import { isDeepStrictEqual } from "node:util";
import type { ActionEvent } from "@openuidev/lang-core";
import { createLongwaveSession, settle, type LongwaveSession } from "../render/session";
import { controlsOf, toVNode } from "../render/vdom";
import { fixtureLibrary, type FixtureCase } from "./fixtures";

type Dict = Record<string, unknown>;
type Interaction = { click: string } | { type: [string, string] } | { select: [string, string] } | { tool: string; result: unknown };

const json = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const same = (a: unknown, b: unknown) => isDeepStrictEqual(json(a), json(b));
const str = JSON.stringify;

const library = fixtureLibrary();

/** Apply one user step through the drawn controls. Returns an error, or null when it ran. */
async function apply(session: LongwaveSession, step: Exclude<Interaction, { tool: string }>): Promise<string | null> {
  const controls = controlsOf(toVNode(session.view(), session.tree()?.root ?? null));
  if ("click" in step) {
    const c = controls.get(step.click);
    if (c?.kind !== "button" || !c.click) return `no button drawn for ${step.click}`;
    await c.click();
  } else {
    const [id, text] = "type" in step ? step.type : step.select;
    const c = controls.get(id);
    const want = "type" in step ? "input" : "select";
    if (c?.kind !== want || !c.input) return `no ${want} drawn for ${id}`;
    c.input(text);
  }
  await settle(session);
  return null;
}

export async function runInteractionCase(c: FixtureCase): Promise<string[]> {
  const program = c.files["input.oui"];
  const { interactions: steps, expected } = JSON.parse(c.files["interactions.json"]) as {
    interactions: Interaction[];
    expected: Dict;
  };
  const events: Dict[] = [];
  const toolCalls: Dict[] = [];
  const session = createLongwaveSession({ library, onAction: (e: ActionEvent) => events.push(e as unknown as Dict) });
  const setTool = (name: string, result: unknown) =>
    session.setTool(name, async (args) => (toolCalls.push({ tool: name, args: json(args) }), json(result)));

  const diffs: string[] = [];
  try {
    // Tool steps before the first user step apply before the program mounts.
    let i = 0;
    for (; i < steps.length && "tool" in steps[i]; i++) {
      const s = steps[i] as { tool: string; result: unknown };
      setTool(s.tool, s.result);
    }
    session.update(program, false);
    await settle(session);

    for (; i < steps.length; i++) {
      const s = steps[i];
      if ("tool" in s) {
        setTool(s.tool, s.result);
        continue;
      }
      const error = await apply(session, s);
      if (error) {
        diffs.push(`step ${i}: ${error}`);
        break;
      }
    }

    // Each expected event is compared on the keys it lists; null means absent or null.
    const want = (expected.events as Dict[]) ?? [];
    const eventsOk =
      want.length === events.length && want.every((w, k) => Object.entries(w).every(([key, v]) => same(v, events[k][key])));
    if (!eventsOk) diffs.push(`events: expected ${str(want)}, got ${str(json(events))}`);
    for (const [key, v] of Object.entries((expected.state as Dict) ?? {})) {
      const got = session.view()!.store.get(key);
      if (!same(v, got)) diffs.push(`state ${key}: expected ${str(v)}, got ${str(got)}`);
    }
    // Consecutive identical calls count once.
    const calls = toolCalls.filter((call, k) => k === 0 || !same(call, toolCalls[k - 1]));
    if (expected.toolCalls && !same(expected.toolCalls, calls))
      diffs.push(`toolCalls: expected ${str(expected.toolCalls)}, got ${str(calls)}`);
  } finally {
    session.unmount();
  }
  return diffs;
}
