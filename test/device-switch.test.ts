import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
} from "../src/types";

// One element, two saunas: after a config switch from A to B every surface
// must show B's figures and none of A's, in the times, the averages, the
// periods, the costs and the forecast. B's counter is higher, lower and equal
// to A's, and an answer from A may still be in flight at the switch.

const H = 3600_000;
// Days back, so every cost margin has passed.
const base = Date.now() - 3 * 86_400_000;

interface World {
  tag: "a" | "b";
  name: string;
  device: string;
  power: string;
  records: string;
  duration: string;
  energy: string;
  lastEnergy: string;
  bathing: string;
  cost: string;
  /** The counter sensor's state. */
  count: string;
  /** The last completed pass. */
  on: number;
  off: number;
  len: number;
}

function world(
  tag: "a" | "b",
  count: string,
  on: number,
  off: number,
  len: number,
): World {
  const id = (what: string): string => `sensor.${what}_${tag}`;
  return {
    tag,
    name: tag.toUpperCase(),
    device: `d_${tag}`,
    power: `switch.power_${tag}`,
    records: id("records"),
    duration: id("duration"),
    energy: id("energy"),
    lastEnergy: id("last_energy"),
    bathing: id("bathing"),
    cost: id("cost"),
    count,
    on,
    off,
    len,
  };
}

const worldA = (): World => world("a", "15", base - 2 * H, base - H, 60);
const worldB = (count: string): World =>
  world("b", count, base - 30 * 60_000, base, 30);

// A's figures and B's are disjoint on every surface, so a value alone says
// which sauna it came from: A {10, 40, 300, 100}, B {20, 50, 200, 300}.
function figureOf(id: string | undefined): number | undefined {
  if (!id) return undefined;
  const b = id.endsWith("_b");
  if (id.startsWith("sensor.records_")) return b ? 20 : 10;
  if (id.startsWith("sensor.bathing_")) return b ? 200 : 300;
  if (id.startsWith("sensor.energy_")) return b ? 50 : 40;
  if (id.startsWith("sensor.cost_")) return b ? 300 : 100;
  return undefined;
}

interface WS {
  callWS: Hass["callWS"];
  calls: HassWsMessage[];
  /** Resolve the first history answer that was held back. */
  resolveHistory: () => void;
}

function makeWS(worlds: World[], holdFirstHistory = false): WS {
  const worldOf = (id: string | undefined): World | undefined =>
    id === undefined ? undefined : worlds.find((w) => id.endsWith(`_${w.tag}`));
  const calls: HassWsMessage[] = [];
  let hold = holdFirstHistory;
  let held: { resolve: (v: unknown) => void; answer: unknown } | undefined;
  const mock = vi.fn((msg: HassWsMessage) => {
    calls.push(msg);
    if (msg.type === "history/history_during_period") {
      const w = worldOf((msg.entity_ids as string[] | undefined)?.[0]);
      const answer = w
        ? {
            [w.power]: [
              { s: "on", lu: w.on / 1000 },
              { s: "off", lu: w.off / 1000 },
            ],
          }
        : {};
      if (hold) {
        hold = false;
        return new Promise((r) => {
          held = { resolve: r, answer };
        });
      }
      return Promise.resolve(answer);
    }
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      const v = figureOf(id);
      const start =
        typeof msg.start_time === "string"
          ? Date.parse(msg.start_time)
          : Date.now();
      return Promise.resolve(
        v === undefined ? {} : { [id]: [{ start, change: v }] },
      );
    }
    if (msg.type === "recorder/statistic_during_period") {
      const v = figureOf(msg.statistic_id as string | undefined);
      return Promise.resolve({ change: v ?? null });
    }
    return Promise.resolve({});
  });
  return {
    callWS: mock as unknown as Hass["callWS"],
    calls,
    resolveHistory: () => held!.resolve(held!.answer),
  };
}

function hassFor(w: World, callWS: Hass["callWS"]): Hass {
  const states: Record<string, HassEntityState> = {
    [w.power]: {
      entity_id: w.power,
      state: "off",
      attributes: {},
      last_changed: new Date(w.off).toISOString(),
    },
    [w.records]: { entity_id: w.records, state: w.count, attributes: {} },
    [w.duration]: {
      entity_id: w.duration,
      state: String(w.len),
      attributes: {},
      last_updated: new Date(w.off).toISOString(),
    },
    [w.energy]: {
      entity_id: w.energy,
      state: "500",
      attributes: { unit_of_measurement: "kWh" },
    },
    [w.lastEnergy]: { entity_id: w.lastEnergy, state: "6.0", attributes: {} },
    [w.bathing]: {
      entity_id: w.bathing,
      state: w.tag === "a" ? "20" : "35",
      attributes: { unit_of_measurement: "h" },
    },
    [w.cost]: {
      entity_id: w.cost,
      state: String(figureOf(w.cost)),
      attributes: {},
    },
  };
  const entities: Record<string, HassRegistryEntry> = {};
  for (const id of Object.keys(states)) {
    entities[id] = { entity_id: id, platform: "manual", device_id: w.device };
  }
  return {
    states,
    entities,
    devices: { [w.device]: { id: w.device, name: w.name } },
    locale: { language: "en" },
    config: { time_zone: "UTC" },
    callWS,
  } as unknown as Hass;
}

const TILES = [
  "last_session_start",
  "last_session_end",
  "last_session_cost",
  "average_length",
  "average_energy",
  "average_cost",
  "sessions_total",
  "energy_total",
  "time_total",
  "cost_total",
];

const entityMap = (w: World): Record<string, string> => ({
  power: w.power,
  records: w.records,
  lastSessionDuration: w.duration,
  energy: w.energy,
  lastSessionEnergy: w.lastEnergy,
  totalBathingHours: w.bathing,
});

const cardConfig = (w: World): Record<string, unknown> => ({
  type: "custom:sauna-card",
  integration: "manual",
  device_id: w.device,
  entity_map: entityMap(w),
  cost_entities: { total: w.cost },
  dashboard_tiles: TILES,
});

const badgeConfig = (w: World): Record<string, unknown> => ({
  type: "custom:sauna-badge",
  integration: "manual",
  entity_map: entityMap(w),
  cost_entities: { total: w.cost },
  content: "row",
  items: TILES,
});

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  }
}

interface LastSnap {
  start?: number;
  end?: number;
  approximate?: boolean;
  cost?: { text: string };
}
interface AvgSnap {
  length?: number;
  energy?: number;
  cost?: { text: string };
}

const lastOf = (el: unknown): LastSnap =>
  (el as unknown as { _last: { snapshot: LastSnap } })._last.snapshot;
const averagesOf = (el: unknown): AvgSnap =>
  (el as unknown as { _averages: { snapshot: AvgSnap } })._averages.snapshot;
const totalOf = (el: unknown, name: string): number | undefined =>
  (
    el as unknown as {
      [k: string]: { snapshot: { values: Record<string, number | undefined> } };
    }
  )[name]?.snapshot.values.total;
const costsOf = (el: unknown): Record<string, { text: string } | undefined> =>
  (
    el as unknown as {
      _costs: { snapshot: { costs: Record<string, { text: string }> } };
    }
  )._costs.snapshot.costs;
const startOf = (el: unknown): number | undefined =>
  (el as unknown as { _sessionStart: { start?: number } })._sessionStart.start;

function expectA(el: SaunaCard | SaunaBadge, a: World): void {
  const last = lastOf(el);
  expect(last.start).toBe(a.on);
  expect(last.end).toBe(a.off);
  expect(last.approximate).toBe(false);
  expect(last.cost?.text).toBe("100");
  const avg = averagesOf(el);
  expect(avg.length).toBe(30);
  expect(avg.energy).toBe(4);
  expect(avg.cost?.text).toBe("10");
  expect(totalOf(el, "_sessions")).toBe(10);
  expect(totalOf(el, "_energy")).toBe(40);
  // The sauna time total is the bathing sensor's own state.
  expect(totalOf(el, "_time")).toBe(20);
  expect(costsOf(el).total?.text).toBe("100");
}

function expectB(el: SaunaCard | SaunaBadge, b: World, a: World): void {
  const last = lastOf(el);
  // B's times, never A's.
  expect(last.start).toBe(b.on);
  expect(last.end).toBe(b.off);
  expect(last.start).not.toBe(a.on);
  expect(last.end).not.toBe(a.off);
  expect(last.approximate).toBe(false);
  expect(last.cost?.text).toBe("300");
  const avg = averagesOf(el);
  expect(avg.length).toBe(10);
  expect(avg.energy).toBe(2.5);
  expect(avg.cost?.text).toBe("15");
  expect(totalOf(el, "_sessions")).toBe(20);
  expect(totalOf(el, "_energy")).toBe(50);
  expect(totalOf(el, "_time")).toBe(35);
  expect(costsOf(el).total?.text).toBe("300");
}

async function runCard(b: World, holdA: boolean): Promise<void> {
  const a = worldA();
  const ws = makeWS([a, b], holdA);
  const card = new SaunaCard();
  card.setConfig(cardConfig(a));
  document.body.appendChild(card);
  mounted.push(card);
  card.hass = hassFor(a, ws.callWS);
  await settle(card);
  if (!holdA) expectA(card, a);
  // The whole config changes; the element and its controllers stay.
  card.setConfig(cardConfig(b));
  card.hass = hassFor(b, ws.callWS);
  await settle(card);
  if (holdA) ws.resolveHistory();
  await settle(card);
  expectB(card, b, a);
  // The forecast starts from B's data, never A's.
  expect(startOf(card)).not.toBe(a.on);
  // Back to A.
  card.setConfig(cardConfig(a));
  card.hass = hassFor(a, ws.callWS);
  await settle(card);
  expectA(card, a);
}

async function runBadge(b: World, holdA: boolean): Promise<void> {
  const a = worldA();
  const ws = makeWS([a, b], holdA);
  const badge = new SaunaBadge();
  badge.setConfig(badgeConfig(a));
  document.body.appendChild(badge);
  mounted.push(badge);
  badge.hass = hassFor(a, ws.callWS);
  await settle(badge);
  if (!holdA) expectA(badge, a);
  badge.setConfig(badgeConfig(b));
  badge.hass = hassFor(b, ws.callWS);
  await settle(badge);
  if (holdA) ws.resolveHistory();
  await settle(badge);
  expectB(badge, b, a);
  expect(startOf(badge)).not.toBe(a.on);
  badge.setConfig(badgeConfig(a));
  badge.hass = hassFor(a, ws.callWS);
  await settle(badge);
  expectA(badge, a);
}

describe("a switch from sauna A to B in one element", () => {
  for (const [variant, count] of [
    ["higher", "16"],
    ["lower", "14"],
    ["equal", "15"],
  ] as const) {
    it(`the card shows B's figures, none of A's (counter ${variant})`, async () => {
      await runCard(worldB(count), false);
    });
    it(`the badge shows B's figures, none of A's (counter ${variant})`, async () => {
      await runBadge(worldB(count), false);
    });
  }
  it("the card drops A's answer that is in flight at the switch", async () => {
    await runCard(worldB("16"), true);
  });
  it("the badge drops A's answer that is in flight at the switch", async () => {
    await runBadge(worldB("16"), true);
  });
});
