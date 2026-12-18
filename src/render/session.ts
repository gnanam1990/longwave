/**
 * One rendered message: lang-core's renderer runtime, driven without a UI framework.
 *
 * Ported from lang-core's headless test driver
 * (packages/lang-core/src/runtime/renderer/__tests__/headless.ts, thesysdev/openui, MIT) by way
 * of Inkback's session.ts: getters for initialState and toolProvider, a permanent subscription
 * that renders again, render -> mount (first time) or commit.
 */
import type { ActionEvent, Library } from "@openuidev/lang-core";
import {
  createRendererRuntime,
  type RendererCallbacks,
  type RendererRuntime,
  type RendererTree,
  type RendererView,
  type ToolProviderInput,
} from "@openuidev/lang-core/runtime";
import { toHtml, toVNode } from "./vdom";

export interface SessionOptions {
  library: Library<any, any>;
  onAction?: (event: ActionEvent) => void;
  onStateUpdate?: RendererCallbacks["onStateUpdate"];
  initialState?: Record<string, unknown>;
  toolProvider?: ToolProviderInput;
  /** Called after a store or query change rendered the tree again. */
  onRender?: () => void;
}

export interface LongwaveSession {
  /** Render the program text so far, then mount (first time) or commit. */
  update(response: string | null, isStreaming: boolean): RendererTree;
  view(): RendererView | null;
  tree(): RendererTree | null;
  /** Resolves after any re-render a store or query change scheduled. */
  settled(): Promise<void>;
  /** Set what a tool returns from now on. */
  setTool(name: string, fn: (args: Record<string, unknown>) => Promise<unknown>): void;
  unmount(): void;
}

export function createLongwaveSession(options: SessionOptions): LongwaveSession {
  const tools: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {};
  const toolProvider = options.toolProvider ?? tools;
  const callbacks: RendererCallbacks = {
    onAction: (e) => options.onAction?.(e),
    onStateUpdate: options.onStateUpdate,
  };

  let response: string | null = null;
  let streaming = false;
  let out: { view: RendererView; tree: RendererTree } | null = null;
  let mounted = false;
  let ended = false;
  let pending: Promise<void> | null = null;

  const runtime: RendererRuntime = createRendererRuntime({
    library: options.library,
    initialState: () => options.initialState,
    toolProvider: () => toolProvider,
    callbacks: () => callbacks,
  });

  function render(): RendererTree {
    out = runtime.render(response, streaming);
    if (!mounted) {
      mounted = true;
      runtime.mount();
    } else {
      runtime.commit();
    }
    out = runtime.render(response, streaming);
    return out.tree;
  }

  function schedule() {
    if (ended || pending) return;
    pending = Promise.resolve().then(() => {
      pending = null;
      if (ended) return;
      render();
      options.onRender?.();
    });
  }
  const stop = runtime.subscribe(schedule);

  return {
    update(next, isStreaming) {
      if (ended) return out!.tree;
      response = next;
      streaming = isStreaming;
      return render();
    },
    view: () => out?.view ?? null,
    tree: () => out?.tree ?? null,
    async settled() {
      while (pending) await pending;
    },
    setTool(name, fn) {
      tools[name] = fn;
    },
    unmount() {
      if (ended) return;
      ended = true;
      stop();
      runtime.unmount();
    },
  };
}

/** A few macrotask turns, each followed by the re-render it scheduled (as react-lang's runner). */
export async function settle(session: LongwaveSession): Promise<void> {
  for (let k = 0; k < 5; k++) {
    await new Promise((r) => setTimeout(r, 0));
    await session.settled();
  }
}

/** Render program text once to an HTML string (no interaction). */
export function renderProgram(text: string, options: { library: Library<any, any>; streaming?: boolean }): string {
  const session = createLongwaveSession({ library: options.library });
  try {
    session.update(text, options.streaming ?? false);
    return toHtml(toVNode(session.view(), session.tree()?.root ?? null));
  } finally {
    session.unmount();
  }
}
