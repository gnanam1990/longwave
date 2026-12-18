import type { Screen } from "./validate";

/**
 * Recorded screens for replay mode (the default, no key needed). They are written the way the
 * model is asked to write: components and labels only, every figure a fact reference. The base
 * station appends the facts each screen references before sending it.
 */
export const REPLAY: Record<Screen, string> = {
  overview: [
    "root = Stack([title, now, nav])",
    'title = Text("Ridge Camp status", "heading")',
    "now = Stack([water, open, overdue], \"row\")",
    'water = Metric("Litres in camp", f_water_total)',
    'open = Metric("Trails open", f_trails_open)',
    'overdue = Metric("Teams overdue", f_team_overdue)',
    "nav = Stack([toWater, toTrails, toWeather, toTeam], \"row\")",
    'toWater = Button("Water", @ToAssistant("water"), "secondary")',
    'toTrails = Button("Trails", @ToAssistant("trails"), "secondary")',
    'toWeather = Button("Weather", @ToAssistant("weather"), "secondary")',
    'toTeam = Button("Team", @ToAssistant("team"), "secondary")',
  ].join("\n"),
  water: [
    "root = Stack([title, warn, total, sources, back])",
    'title = Text("Water sources", "heading")',
    'warn = Tag("A source is dry: check before you walk", "red")',
    'total = Metric("Litres in camp", f_water_total)',
    'sources = Table([Col("Source", f_water_names), Col("Litres", f_water_litres)])',
    'back = Button("Back to overview", @ToAssistant("overview"), "secondary")',
  ].join("\n"),
  trails: [
    "root = Stack([title, counts, list, back])",
    'title = Text("Trail status", "heading")',
    'counts = Stack([open, closed], "row")',
    'open = Metric("Open", f_trails_open)',
    'closed = Metric("Closed", f_trails_closed)',
    'list = Table([Col("Trail", f_trail_names), Col("Status", f_trail_status)])',
    'back = Button("Weather window", @ToAssistant("weather"))',
  ].join("\n"),
  weather: [
    "root = Stack([title, front, now, back])",
    'title = Text("Weather window", "heading")',
    'front = Card("Front arrives in (hours)", [hours, advice])',
    'hours = Metric("Hours left", f_front_hours)',
    'advice = Tag("Be off the ridge before the front", "red")',
    'now = Stack([wind, temp], "row")',
    'wind = Metric("Wind km/h", f_wind_kmh)',
    'temp = Metric("Temp °C", f_temp_c)',
    'back = Button("Trail status", @ToAssistant("trails"), "secondary")',
  ].join("\n"),
  team: [
    "root = Stack([title, overdue, who, all, back])",
    'title = Text("Team check-ins", "heading")',
    'overdue = Metric("Overdue teams", f_team_overdue)',
    'who = Card("Overdue", [names])',
    'names = Table([Col("Team", f_team_overdue_names)])',
    'all = Table([Col("Team", f_team_names), Col("Hours since check-in", f_team_hours_ago)])',
    'back = Button("Back to overview", @ToAssistant("overview"), "secondary")',
  ].join("\n"),
};

const KEYWORDS: [Screen, RegExp][] = [
  ["water", /\b(water|litres?|liters?|spring|tank|drink)/i],
  ["trails", /\b(trails?|pass|route|path|open|closed|ridge)\b/i],
  ["weather", /\b(weather|storm|front|wind|rain|snow|temp|cold)/i],
  ["team", /\b(team|teams|who|check.?in|overdue|missing|late)\b/i],
];

/** The fixed screen a question maps to, for replay mode and as the fallback. */
export function topicOf(question: string): Screen {
  const q = question.trim().toLowerCase();
  if ((["overview", "water", "trails", "weather", "team"] as string[]).includes(q)) return q as Screen;
  return KEYWORDS.find(([, re]) => re.test(q))?.[0] ?? "overview";
}
