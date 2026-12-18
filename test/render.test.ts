import { describe, expect, it } from "vitest";
import type { ActionEvent } from "@openuidev/lang-core";
import { longwaveLibrary } from "../src/library";
import { createLongwaveSession, renderProgram, settle } from "../src/render/session";
import { controlsOf, toHtml, toVNode } from "../src/render/vdom";

const PROGRAM = [
  "root = Stack([title, water, note, level, go])",
  'title = Text("Ridge Camp: water", "heading")',
  'water = Table([Col("Source", f_names), Col("Litres", f_litres)])',
  'f_names = ["North tank", "Spring", "Lake pump"]',
  "f_litres = [120, 0, 40]",
  'note = Tag("Spring is dry", "red")',
  'level = Metric("Litres at camp", f_total)',
  "f_total = 160",
  'go = Button("Show trail status", @ToAssistant("trail status"))',
].join("\n");

describe("handheld renderer", () => {
  it("draws every component of the program", () => {
    const html = renderProgram(PROGRAM, { library: longwaveLibrary });
    expect(html).toContain('<h1 class="lw-text lw-heading">Ridge Camp: water</h1>');
    expect(html).toContain("<th>Source</th><th>Litres</th>");
    expect(html).toContain("<tr><td>Spring</td><td>0</td></tr>");
    expect(html).toContain('<span class="lw-tag lw-tag-red">Spring is dry</span>');
    expect(html).toMatch(/<div class="lw-metric"><span>Litres at camp<\/span><strong>160<\/strong><\/div>/);
    expect(html).toContain('data-id="go"');
  });

  it("escapes text from the program", () => {
    const html = renderProgram('root = Stack([t])\nt = Text("<img src=x onerror=alert(1)> & \\"q\\"")', { library: longwaveLibrary });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;");
  });

  it("renders a half-received program without throwing", () => {
    const partial = PROGRAM.split("\n").filter((l) => !l.startsWith("f_litres") && !l.startsWith("water")).join("\n");
    const html = renderProgram(partial, { library: longwaveLibrary, streaming: true });
    expect(html).toContain("Ridge Camp: water");
    expect(html).not.toContain("<table");
  });

  it("wires a button to the OpenUI action, by statement id", async () => {
    const events: ActionEvent[] = [];
    const session = createLongwaveSession({ library: longwaveLibrary, onAction: (e) => events.push(e) });
    session.update(PROGRAM, false);
    await settle(session);
    const vnode = toVNode(session.view(), session.tree()?.root ?? null);
    const controls = controlsOf(vnode);
    expect([...controls.keys()]).toEqual(["go"]);
    await controls.get("go")!.click!();
    await settle(session);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "continue_conversation", humanFriendlyMessage: "trail status" });
    session.unmount();
  });

  it("writes typed text into the bound $state", async () => {
    const session = createLongwaveSession({ library: longwaveLibrary });
    session.update('$who = ""\nroot = Stack([f])\nf = Form("checkin", [who])\nwho = Input("who", "Your name", $who)', false);
    await settle(session);
    const controls = controlsOf(toVNode(session.view(), session.tree()?.root ?? null));
    controls.get("who")!.input!("Asha");
    await settle(session);
    expect(session.view()!.store.get("$who")).toBe("Asha");
    expect(toHtml(toVNode(session.view(), session.tree()?.root ?? null))).toContain('value="Asha"');
    session.unmount();
  });
});
