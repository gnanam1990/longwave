import { action, createLibrary, defineComponent, markReactive } from "@openuidev/lang-core";
import * as z from "zod/v4";

/**
 * Longwave's component library: the twelve components of the OpenUI 1.0 test library, with the
 * same names and positional order, so the conformance fixtures run through the same handheld
 * renderer that draws real answers. Components carry no renderer here; render/vdom.ts draws them.
 *
 * Both ends of the radio link build the compression dictionary from this file, so the base
 * station and the handheld must ship the same version (the packet header carries a fingerprint).
 */

const bindableString = () => {
  const s = z.string().optional();
  markReactive(s);
  return s;
};

const anyChildren = () => z.array(z.any());

const Stack = defineComponent({
  name: "Stack",
  description: "Lays its children out top to bottom, or side by side with direction \"row\".",
  props: z.object({
    children: anyChildren().describe("Components in reading order"),
    direction: z.enum(["row", "column"]).optional(),
  }),
  component: null,
});

const Card = defineComponent({
  name: "Card",
  description: "A titled box that groups related components",
  props: z.object({ title: z.string(), children: anyChildren().optional() }),
  component: null,
});

const Text = defineComponent({
  name: "Text",
  description: "A run of text. Use variant \"heading\" for a screen title.",
  props: z.object({ text: z.string(), variant: z.enum(["body", "heading"]).optional() }),
  component: null,
});

const Tag = defineComponent({
  name: "Tag",
  description: "A short status label. Red for a warning, green for all clear.",
  props: z.object({ text: z.string(), color: z.enum(["gray", "green", "red"]).optional() }),
  component: null,
});

const Metric = defineComponent({
  name: "Metric",
  description: "A label and one number. The number must be a fact reference (f_...), never a literal.",
  props: z.object({ label: z.string(), value: z.number() }),
  component: null,
});

const Button = defineComponent({
  name: "Button",
  description: "A button. On the handheld it only moves between screens.",
  props: z.object({
    label: z.string(),
    action: action().optional(),
    variant: z.enum(["primary", "secondary"]).optional(),
  }),
  component: null,
});

const Form = defineComponent({
  name: "Form",
  description: "Groups its fields under a form name",
  props: z.object({ name: z.string(), children: anyChildren() }),
  component: null,
});

const Input = defineComponent({
  name: "Input",
  description: "A short text field",
  props: z.object({
    name: z.string(),
    placeholder: z.string().optional(),
    value: bindableString(),
    rules: z.record(z.string(), z.any()).optional(),
  }),
  component: null,
});

const SelectItem = defineComponent({
  name: "SelectItem",
  description: "One option of a Select",
  props: z.object({ value: z.string(), label: z.string() }),
  component: null,
});

const Select = defineComponent({
  name: "Select",
  description: "Pick one option",
  props: z.object({
    name: z.string(),
    items: z.array(SelectItem.ref),
    value: bindableString(),
  }),
  component: null,
});

const Col = defineComponent({
  name: "Col",
  description: "One table column: a header and its cell values (a fact reference)",
  props: z.object({ label: z.string(), data: z.array(z.any()).optional() }),
  component: null,
});

const Table = defineComponent({
  name: "Table",
  description: "A table built from columns",
  props: z.object({ columns: z.array(Col.ref) }),
  component: null,
});

export const COMPONENTS = [Stack, Card, Text, Tag, Metric, Button, Form, Input, Select, SelectItem, Table, Col];

export const longwaveLibrary = createLibrary({ root: "Stack", components: COMPONENTS });

export type LongwaveLibrary = typeof longwaveLibrary;
