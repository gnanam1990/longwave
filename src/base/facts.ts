/**
 * The base station's facts. Code computes every number here; the model only arranges
 * components that reference these names (f_...). The data is made up: a fictional camp,
 * fictional teams, no real people or places.
 */
export interface CampData {
  camp: string;
  /** When this snapshot was taken. The demo data is frozen at this time. */
  asOfIso: string;
  overdueAfterHours: number;
  waterSources: { name: string; litres: number }[];
  trails: { name: string; status: "open" | "closed" | "caution" }[];
  weather: { frontArrivesIso: string; windKmh: number; tempC: number };
  checkins: { name: string; lastSeenIso: string }[];
}

export const DEMO_DATA: CampData = {
  camp: "Ridge Camp",
  asOfIso: "2026-12-18T09:00:00Z",
  overdueAfterHours: 6,
  waterSources: [
    { name: "North tank", litres: 120 },
    { name: "Spring", litres: 0 },
    { name: "Lake pump", litres: 40 },
    { name: "Rain barrel", litres: 15 },
  ],
  trails: [
    { name: "North pass", status: "closed" },
    { name: "Lake loop", status: "open" },
    { name: "Summit ridge", status: "caution" },
  ],
  weather: { frontArrivesIso: "2026-12-18T15:30:00Z", windKmh: 45, tempC: -4 },
  checkins: [
    { name: "Team Kestrel", lastSeenIso: "2026-12-18T08:10:00Z" },
    { name: "Team Heron", lastSeenIso: "2026-12-18T01:40:00Z" },
    { name: "Team Wren", lastSeenIso: "2026-12-18T06:30:00Z" },
  ],
};

export type FactValue = string | number | string[] | number[];
export type Facts = Record<string, FactValue>;

const HOUR = 3600_000;
const oneDecimal = (n: number) => Math.round(n * 10) / 10;

export function computeFacts(data: CampData, now: Date): Facts {
  const hoursAgo = data.checkins.map((c) => oneDecimal(Math.max(0, now.getTime() - Date.parse(c.lastSeenIso)) / HOUR));
  const overdue = data.checkins.filter((_, i) => hoursAgo[i] > data.overdueAfterHours);
  return {
    f_camp: data.camp,
    f_water_names: data.waterSources.map((w) => w.name),
    f_water_litres: data.waterSources.map((w) => w.litres),
    f_water_total: data.waterSources.reduce((n, w) => n + w.litres, 0),
    f_water_dry: data.waterSources.filter((w) => w.litres === 0).length,
    f_trail_names: data.trails.map((t) => t.name),
    f_trail_status: data.trails.map((t) => t.status),
    f_trails_open: data.trails.filter((t) => t.status === "open").length,
    f_trails_closed: data.trails.filter((t) => t.status === "closed").length,
    f_front_hours: oneDecimal(Math.max(0, Date.parse(data.weather.frontArrivesIso) - now.getTime()) / HOUR),
    f_wind_kmh: data.weather.windKmh,
    f_temp_c: data.weather.tempC,
    f_team_names: data.checkins.map((c) => c.name),
    f_team_hours_ago: hoursAgo,
    f_team_overdue: overdue.length,
    f_team_overdue_names: overdue.map((c) => c.name),
  };
}

/** The named facts as OpenUI statements, in the order given. */
export function factStatements(facts: Facts, names: string[]): string {
  return names.map((n) => `${n} = ${JSON.stringify(facts[n])}`).join("\n");
}
