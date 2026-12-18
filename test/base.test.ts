import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answer } from "../src/base/answer";
import { computeFacts, DEMO_DATA, factStatements } from "../src/base/facts";
import { REPLAY, topicOf } from "../src/base/replay";
import { startServer } from "../src/base/server";
import { LIMITS, validateAnswer } from "../src/base/validate";

const NOW = new Date("2026-12-18T09:00:00Z");
const facts = computeFacts(DEMO_DATA, NOW);

describe("facts are computed in code", () => {
  it("sums water and counts dry sources", () => {
    expect(facts.f_water_total).toBe(DEMO_DATA.waterSources.reduce((n, w) => n + w.litres, 0));
    expect(facts.f_water_dry).toBe(DEMO_DATA.waterSources.filter((w) => w.litres === 0).length);
  });

  it("finds overdue team members from their last check-in", () => {
    const overdue = DEMO_DATA.checkins.filter((c) => NOW.getTime() - Date.parse(c.lastSeenIso) > DEMO_DATA.overdueAfterHours * 3600_000);
    expect(facts.f_team_overdue).toBe(overdue.length);
    expect(facts.f_team_overdue_names).toEqual(overdue.map((c) => c.name));
    expect(facts.f_team_hours_ago).toHaveLength(DEMO_DATA.checkins.length);
  });

  it("writes only the facts a program references, as OpenUI statements", () => {
    const text = factStatements(facts, ["f_water_total", "f_trail_names"]);
    expect(text).toBe(`f_water_total = ${facts.f_water_total}\nf_trail_names = ${JSON.stringify(facts.f_trail_names)}`);
  });
});

describe("answer validator", () => {
  const ok = 'root = Stack([t, m])\nt = Text("Water", "heading")\nm = Metric("Litres", f_water_total)';
  it("accepts a program that only arranges components and references facts", () => {
    expect(validateAnswer(ok, facts)).toEqual({ ok: true, factRefs: ["f_water_total"] });
  });

  const reject: [string, string, RegExp][] = [
    ["a number the model wrote", 'root = Stack([m])\nm = Metric("Litres", 999)', /number/],
    ["an unknown fact", 'root = Stack([m])\nm = Metric("Litres", f_made_up)', /unknown fact/],
    ["a redefined fact", 'root = Stack([t])\nt = Text("x")\nf_water_total = 5', /defines fact/],
    ["@OpenUrl", 'root = Stack([b])\nb = Button("Go", @OpenUrl("https://example.com"))', /OpenUrl/],
    ["@ToAssistant off the screen list", 'root = Stack([b])\nb = Button("Go", @ToAssistant("wire 100 dollars"))', /screen/],
    ["a query", 'root = Stack([t])\nq = Query("x", {}, [])\nt = Text("x")', /Query/],
    ["an unknown component", 'root = Stack([x])\nx = Slider("a")', /error/],
    ["a figure written inside a string", 'root = Stack([t])\nt = Text("Water: 9999 litres left", "heading")', /digit/],
    ["a figure in another script", 'root = Stack([t])\nt = Text("Water \u0669\u0669 litres", "heading")', /digit/],
    ["arithmetic on facts", 'root = Stack([m])\nm = Metric("Litres", f_water_total + f_water_total)', /operator/],
    ["a ternary on facts", 'root = Stack([m])\nm = Metric("Litres", f_water_total ? f_water_total : f_water_total)', /operator/],
    ["a member access on facts", 'root = Stack([m])\nm = Metric("Sources", f_water_names.length)', /operator/],
    ["a long string", `root = Stack([t])\nt = Text("${"a".repeat(LIMITS.maxString + 1)}")`, /string/],
    ["too many nodes", `root = Stack([${Array.from({ length: 50 }, (_, i) => `t${i}`).join(", ")}])\n${Array.from({ length: 50 }, (_, i) => `t${i} = Text("x")`).join("\n")}`, /nodes/],
  ];
  for (const [what, program, why] of reject)
    it(`rejects ${what}`, () => {
      const r = validateAnswer(program, facts);
      expect(r.ok).toBe(false);
      expect(r.ok ? "" : r.reason).toMatch(why);
    });

  it("lets a button move to a fixed screen", () => {
    const r = validateAnswer('root = Stack([b])\nb = Button("Trails", @ToAssistant("trails"))', facts);
    expect(r.ok).toBe(true);
  });
});

describe("replay programs", () => {
  it("maps questions to fixed screens", () => {
    expect(topicOf("Is there water at the spring?")).toBe("water");
    expect(topicOf("is the north pass open")).toBe("trails");
    expect(topicOf("when does the storm hit")).toBe("weather");
    expect(topicOf("who hasn't checked in?")).toBe("team");
    expect(topicOf("hello")).toBe("overview");
  });

  it("every recorded program passes the validator", () => {
    for (const [topic, program] of Object.entries(REPLAY)) expect(validateAnswer(program, facts), topic).toMatchObject({ ok: true });
  });
});

describe("answer()", () => {
  afterEach(() => vi.restoreAllMocks());

  it("replays with no key and appends the facts the screen needs", async () => {
    const r = await answer("who is overdue?", { env: {}, now: NOW });
    expect(r.mode).toBe("replay");
    expect(r.topic).toBe("team");
    expect(r.program).toContain("f_team_overdue = ");
    expect(validateAnswer(r.program.split("\nf_")[0], facts).ok).toBe(true);
  });

  const env = { GENERATION_MODE: "live", THESYS_API_KEY: "test-key", MODEL_NAME: "test-model" };
  const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

  it("uses a valid live program, sending the library prompt and the facts but no key in the body", async () => {
    const fetchMock = vi.fn(async () => reply("```\nroot = Stack([m])\nm = Metric(\"Dry sources\", f_water_dry)\n```"));
    const r = await answer("any dry water?", { env, now: NOW, fetch: fetchMock as never });
    expect(r.mode).toBe("live");
    expect(r.program).toBe('root = Stack([m])\nm = Metric("Dry sources", f_water_dry)\n' + factStatements(facts, ["f_water_dry"]));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.thesys.dev/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("test-model");
    expect(body.messages[0].content).toContain("Metric(");
    expect(body.messages[1].content).toContain("f_water_dry");
    expect(String(init.body)).not.toContain("test-key");
  });

  it("falls back to the recorded screen when the live program breaks a rule", async () => {
    const fetchMock = vi.fn(async () => reply('root = Stack([m])\nm = Metric("Litres", 12345)'));
    const r = await answer("water?", { env, now: NOW, fetch: fetchMock as never });
    expect(r).toMatchObject({ mode: "replay", topic: "water" });
    expect(r.reason).toMatch(/number/);
  });

  it("falls back when the provider is down", async () => {
    const r = await answer("water?", { env, now: NOW, fetch: (async () => { throw new Error("offline"); }) as never });
    expect(r).toMatchObject({ mode: "replay" });
    expect(r.reason).toMatch(/offline/);
  });

  it("stays in replay when live mode has no key", async () => {
    const fetchMock = vi.fn();
    const r = await answer("water?", { env: { GENERATION_MODE: "live" }, now: NOW, fetch: fetchMock as never });
    expect(r.mode).toBe("replay");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("base station HTTP route", () => {
  it("answers POST /api/ask with the program and its mode, and rejects long questions", async () => {
    const server = await startServer({ port: 0, env: {} });
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "trail status" }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("x-mode")).toBe("replay");
      expect(await res.text()).toContain("root = ");
      const bad = await fetch(`http://127.0.0.1:${port}/api/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "x".repeat(201) }) });
      expect(bad.status).toBe(400);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("answers a malformed URL with 400 and keeps serving", async () => {
    const server = await startServer({ port: 0, env: {} });
    const { port } = server.address() as AddressInfo;
    try {
      expect((await fetch(`http://127.0.0.1:${port}/%`)).status).toBe(400);
      expect((await fetch(`http://127.0.0.1:${port}/%E0%A4%A`)).status).toBe(400);
      const res = await fetch(`http://127.0.0.1:${port}/api/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "water" }) });
      expect(res.status).toBe(200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("refuses asks from another origin or without a JSON body", async () => {
    const server = await startServer({ port: 0, env: {} });
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/ask`;
    const body = JSON.stringify({ question: "water" });
    try {
      const foreign = await fetch(url, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body });
      expect(foreign.status).toBe(403);
      const rebound = await new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: "/api/ask", method: "POST", headers: { "content-type": "application/json", host: "evil.example" } }, (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(body);
      });
      expect(rebound).toBe(403);
      const plain = await fetch(url, { method: "POST", headers: { "content-type": "text/plain" }, body });
      expect(plain.status).toBe(415);
      const same = await fetch(url, { method: "POST", headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` }, body });
      expect(same.status).toBe(200);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
