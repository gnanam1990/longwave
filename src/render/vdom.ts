/**
 * The handheld renderer: an evaluated OpenUI tree becomes a small virtual DOM, which the browser
 * turns into elements (web/dom.ts) and Node turns into an HTML string (tests, conformance).
 *
 * Controls follow lang-core's headless interaction runner
 * (runtime/renderer/__tests__/conformance.interactions.test.ts, thesysdev/openui, MIT): Form
 * passes its name down, Input and Select write to their bound $variable or else to their form,
 * Button runs its action. Each control is keyed by its statement id.
 */
import { isElementNode, resolveStateField, type ElementNode } from "@openuidev/lang-core";
import type { RendererView } from "@openuidev/lang-core/runtime";

export interface Control {
  kind: "button" | "input" | "select";
  click?: () => unknown;
  input?: (text: string) => void;
}

export interface VNode {
  tag: string;
  attrs: Record<string, string>;
  children: (VNode | string)[];
  control?: Control;
}

type Props = Record<string, unknown>;

const h = (tag: string, attrs: Record<string, string> = {}, children: (VNode | string)[] = [], control?: Control): VNode => ({
  tag,
  attrs,
  children,
  ...(control ? { control } : {}),
});

const str = (v: unknown) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const idOf = (node: ElementNode) => node.statementId ?? node.componentId ?? node.typeName;

/** A form field's stored value is `{ value, componentType }` for unbound fields. */
const fieldText = (v: unknown) => str(v && typeof v === "object" && "value" in v ? (v as { value: unknown }).value : v);

function field(view: RendererView | null, p: Props, formName: string | undefined, componentType: string) {
  if (!view) return { value: fieldText(p.value), write: undefined };
  const f = resolveStateField(
    p.name as string,
    p.value,
    view.store,
    view.evaluationContext,
    (fieldName) => view.getFieldValue(formName, fieldName),
    (fieldName, next) => view.setFieldValue(formName, undefined, fieldName, next),
  );
  const write = (text: string) =>
    f.isReactive ? f.setValue(text) : view.setFieldValue(formName, componentType, p.name as string, text);
  return { value: fieldText(f.value), write };
}

export function toVNode(view: RendererView | null, root: ElementNode | null): VNode {
  const disabled: Record<string, string> = view?.isStreaming ? { disabled: "" } : {};

  const visit = (value: unknown, formName: string | undefined): (VNode | string)[] => {
    if (Array.isArray(value)) return value.flatMap((v) => visit(v, formName));
    if (!isElementNode(value)) return [];
    const p = value.props as Props;
    const id = idOf(value);
    switch (value.typeName) {
      case "Stack":
        return [h("div", { class: "lw-stack", "data-direction": p.direction === "row" ? "row" : "column" }, visit(p.children, formName))];
      case "Card":
        return [h("section", { class: "lw-card" }, [h("h2", {}, [str(p.title)]), ...visit(p.children, formName)])];
      case "Text":
        return p.variant === "heading"
          ? [h("h1", { class: "lw-text lw-heading" }, [str(p.text)])]
          : [h("p", { class: "lw-text" }, [str(p.text)])];
      case "Tag": {
        const color = ["green", "red"].includes(p.color as string) ? (p.color as string) : "gray";
        return [h("span", { class: `lw-tag lw-tag-${color}` }, [str(p.text)])];
      }
      case "Metric":
        return [h("div", { class: "lw-metric" }, [h("span", {}, [str(p.label)]), h("strong", {}, [str(p.value)])])];
      case "Button": {
        const click = view ? () => view.triggerAction(str(p.label), formName, p.action as never) : undefined;
        const cls = p.variant === "secondary" ? "lw-button lw-secondary" : "lw-button";
        return [h("button", { type: "button", class: cls, "data-id": id, ...disabled }, [str(p.label)], { kind: "button", click })];
      }
      case "Form":
        return [h("form", { class: "lw-form", "data-name": str(p.name) }, visit(p.children, str(p.name)))];
      case "Input": {
        const f = field(view, p, formName, "input");
        const input = h("input", { name: str(p.name), placeholder: str(p.placeholder), value: f.value, "data-id": id, ...disabled }, [], {
          kind: "input",
          input: f.write,
        });
        return [h("label", { class: "lw-input" }, [str(p.placeholder || p.name), input])];
      }
      case "Select": {
        const f = field(view, p, formName, "select");
        const items = (Array.isArray(p.items) ? p.items : []).filter(isElementNode).map((item) => {
          const ip = item.props as Props;
          const selected: Record<string, string> = str(ip.value) === f.value ? { selected: "" } : {};
          return h("option", { value: str(ip.value), ...selected }, [str(ip.label)]);
        });
        return [h("select", { name: str(p.name), "data-id": id, ...disabled }, items, { kind: "select", input: f.write })];
      }
      case "SelectItem":
        return [h("span", { class: "lw-item" }, [str(p.label)])];
      case "Table": {
        const cols = (Array.isArray(p.columns) ? p.columns : []).filter(isElementNode).map((c) => c.props as Props);
        const rows = Math.max(0, ...cols.map((c) => (Array.isArray(c.data) ? c.data.length : 0)));
        const head = h("thead", {}, [h("tr", {}, cols.map((c) => h("th", {}, [str(c.label)])))]);
        const body = h(
          "tbody",
          {},
          Array.from({ length: rows }, (_, r) => h("tr", {}, cols.map((c) => h("td", {}, [str(Array.isArray(c.data) ? c.data[r] : "")])))),
        );
        return [h("table", { class: "lw-table" }, [head, body])];
      }
      case "Col":
        return [h("span", { class: "lw-col" }, [str(p.label)])];
      default:
        return [h("span", { class: "lw-unknown" }, [`[${value.typeName}]`])];
    }
  };

  return h("div", { class: "lw-screen" }, visit(root, undefined));
}

/** Every control in the screen, keyed by statement id. */
export function controlsOf(node: VNode): Map<string, Control> {
  const out = new Map<string, Control>();
  const walk = (n: VNode | string) => {
    if (typeof n === "string") return;
    if (n.control && n.attrs["data-id"]) out.set(n.attrs["data-id"], n.control);
    n.children.forEach(walk);
  };
  walk(node);
  return out;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
const VOID = new Set(["input"]);

export function toHtml(node: VNode | string): string {
  if (typeof node === "string") return escapeHtml(node);
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => (v === "" && ["disabled", "selected"].includes(k) ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`))
    .join("");
  if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`;
  return `<${node.tag}${attrs}>${node.children.map(toHtml).join("")}</${node.tag}>`;
}
