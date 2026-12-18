import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createLibrary,
  defineAction,
  defineComponent,
  defineFunction,
  markReactive,
  type Library,
  type LibraryJSONSchema,
} from "@openuidev/lang-core";
import * as z from "zod/v4";

/**
 * The OpenUI 1.0 conformance fixtures (spec/fixtures/1.0 of thesysdev/openui, MIT), vendored in
 * vendor/openui-spec. OPENUI_FIXTURES points the runner at another copy.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(
  process.env.OPENUI_FIXTURES ?? path.join(here, "../../vendor/openui-spec/fixtures/1.0"),
);

type Dict = Record<string, unknown>;
type Params = { properties?: Dict };

export interface FixtureSpec {
  root: string;
  schema: LibraryJSONSchema & {
    $defs: Record<string, Params>;
    functions?: Record<string, { description?: string; params: Params }>;
    actions?: Record<string, { description?: string; params: Params }>;
  };
  components: Record<string, { signature: string; description: string }>;
}

export const fixtureSpec: FixtureSpec = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "library.json"), "utf8"),
);

/** Implementations of library.json's functions, which a client supplies. */
export const FUNCTIONS: Record<string, (args: Dict) => unknown> = {
  Upper: ({ text }) => String(text ?? "").toUpperCase(),
};

/** Only the prop keys matter, with the reactive mark on bindable props (signature `$binding<`). */
function props({ properties = {} }: Params, bindable = new Set<string>()) {
  const shape = Object.keys(properties).map((key) => {
    const s = z.any();
    if (bindable.has(key)) markReactive(s);
    return [key, s];
  });
  return z.object(Object.fromEntries(shape));
}

/**
 * The test library as a runtime Library: components, the @Upper function and the
 * @CopyToClipboard action, with library.json's own JSON schema for the parser.
 */
export function fixtureLibrary(): Library {
  const { schema } = fixtureSpec;
  return {
    ...createLibrary({
      components: Object.entries(fixtureSpec.components).map(([name, { signature, description }]) =>
        defineComponent({
          name,
          description,
          props: props(
            schema.$defs[name],
            new Set([...signature.matchAll(/(\w+)\??: \$binding</g)].map((m) => m[1])),
          ),
          component: null as never,
        }),
      ),
      functions: Object.entries(schema.functions ?? {}).map(([name, f]) =>
        defineFunction({
          name,
          description: f.description ?? "",
          params: props(f.params),
          fn: (args: Dict) => FUNCTIONS[name]?.(args) ?? null,
        }),
      ),
      actions: Object.entries(schema.actions ?? {}).map(([name, a]) =>
        defineAction({ name, description: a.description ?? "", params: props(a.params) }),
      ) as never,
      root: fixtureSpec.root,
    }),
    toJSONSchema: () => schema,
  } as unknown as Library;
}

export interface FixtureCase {
  /** `<area>/<NNN-name>` */
  id: string;
  files: Record<string, string>;
}

const dirs = (dir: string) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

/** Every case folder, with the text of each file in it. */
export function loadCases(root = FIXTURES_DIR): FixtureCase[] {
  return dirs(root).flatMap((area) =>
    dirs(path.join(root, area)).map((name) => {
      const dir = path.join(root, area, name);
      const files = Object.fromEntries(
        fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]),
      );
      return { id: `${area}/${name}`, files };
    }),
  );
}
