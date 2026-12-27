import { describe, it, expect, vi, afterEach } from "vitest";
import { SaunaCard } from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
} from "../src/types";

// A tab that slept for three hours: no updates arrive, the clock jumps, then
// one hass update. What the element shows afterwards must be what a freshly
// loaded element with the same hass shows: nothing from before the sleep may
// pretend to be newer than it is, and nothing may be lost that the hass still
// holds.

const H = 3600_000;
const T0 = Date.UTC(2026, 5, 17, 12, 0, 0);
const T1 = T0 + 3 * H;

const POWER = "switch.power";
const HEAT = "binary_sensor.heat";
const COUNT = "sensor.records";
const DURATION = "sensor.duration";
const TEMP = "sensor.temp";
const TARGET = "sensor.target";
const COST = "sensor.cost";
const BATHING = "sensor.bathing";

interface Reading {
  power: "on" | "off";
  heat: "on" | "off";
  count: string;
  temp: number;
  /** When the shown power state began. */
  powerAt: number;
  /** When the shown heat relay state began (it may differ from power). */
  heatAt: number;
  /** When the counter reached its value. */
  countAt: number;
}

function hassAt(r: Reading, callWS: Hass["callWS"]): Hass {
  const states: Record<string, HassEntityState> = {
    [POWER]: {
      entity_id: POWER,
      state: r.power,
      attributes: {},
      last_changed: new Date(r.powerAt).toISOString(),
    },
    [HEAT]: {
      entity_id: HEAT,
      state: r.heat,
      attributes: {},
      last_changed: new Date(r.heatAt).toISOString(),
    },
    [COUNT]: {
      entity_id: COUNT,
      state: r.count,
      attributes: {},
      last_changed: new Date(r.countAt).toISOString(),
    },
    [DURATION]: {
      entity_id: DURATION,
      state: "30",
      attributes: {},
      last_updated: new Date(T0 - 5 * H).toISOString(),
    },
    [TEMP]: {
      entity_id: TEMP,
      state: String(r.temp),
      attributes: { unit_of_measurement: "°C" },
      last_changed: new Date(r.powerAt).toISOString(),
    },
    [TARGET]: {
      entity_id: TARGET,
      state: "60",
      attributes: { unit_of_measurement: "°C" },
    },
    [COST]: { entity_id: COST, state: "50", attributes: {} },
    [BATHING]: {
      entity_id: BATHING,
      state: "10",
      attributes: { unit_of_measurement: "h" },
    },
  };
  const entities: Record<string, HassRegistryEntry> = {};
  for (const id of Object.keys(states)) {
    entities[id] = { entity_id: id, platform: "manual", device_id: "d" };
  }
  return {
    states,
    entities,
    devices: { d: { id: "d", name: "Bastu" } },
    locale: { language: "en" },
    config: { time_zone: "UTC" },
    callWS,
  } as unknown as Hass;
}

interface Row {
  s: string;
  lu: number;
}

/** Answers the recorder with the world as it is at the requested time. The
 * counter's increase hour is fixed, like the recorder's: it does not depend
 * on when it is asked. */
function makeWS(pass: Row[], increaseHour: number): Hass["callWS"] {
  const dayStart = Math.floor(increaseHour / 86_400_000) * 86_400_000;
  return vi.fn((msg: HassWsMessage) => {
    if (msg.type === "history/history_during_period") {
      const end = Date.parse(String(msg.end_time));
      const id = (msg.entity_ids as string[])[0];
      if (id === POWER || id === HEAT) {
        const kept = pass.filter((r) => r.lu * 1000 <= end);
        return Promise.resolve(kept.length ? { [id]: kept } : {});
      }
      return Promise.resolve({});
    }
    if (msg.type === "recorder/statistics_during_period") {
      const id = (msg.statistic_ids as string[])[0];
      const from = Date.parse(String(msg.start_time));
      const to =
        msg.end_time === undefined
          ? undefined
          : Date.parse(String(msg.end_time));
      if (msg.period === "day" && to === undefined) {
        return Promise.resolve({ [id]: [{ start: dayStart, change: 1 }] });
      }
      if (
        msg.period === "hour" &&
        to !== undefined &&
        increaseHour >= from &&
        increaseHour < to
      ) {
        return Promise.resolve({ [id]: [{ start: increaseHour, change: 1 }] });
      }
      return Promise.resolve({ [id]: [{ start: from, change: 1 }] });
    }
    if (msg.type === "recorder/statistic_during_period") {
      return Promise.resolve({ change: 1 });
    }
    return Promise.resolve({});
  }) as unknown as Hass["callWS"];
}

const entityMap = {
  power: POWER,
  heating: HEAT,
  records: COUNT,
  lastSessionDuration: DURATION,
  currentTemperature: TEMP,
  targetTemperature: TARGET,
  totalBathingHours: BATHING,
};

const TILES = [
  "last_session_start",
  "last_session_end",
  "last_session_cost",
  "average_length",
  "sessions_total",
  "eta",
];

const cardConfig = {
  type: "custom:sauna-card",
  integration: "manual",
  entity_map: entityMap,
  cost_entities: { total: COST },
  dashboard_tiles: TILES,
};

const badgeConfig = {
  type: "custom:sauna-badge",
  integration: "manual",
  entity_map: entityMap,
  cost_entities: { total: COST },
  content: "row",
  items: TILES,
};

function mountCard(): SaunaCard {
  const card = new SaunaCard();
  card.setConfig(cardConfig);
  return card;
}

function mountBadge(): SaunaBadge {
  const badge = new SaunaBadge();
  badge.setConfig(badgeConfig);
  return badge;
}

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

const totalOf = (el: unknown, name: string): number | undefined =>
  (
    el as unknown as {
      [k: string]: { snapshot: { values: Record<string, number | undefined> } };
    }
  )[name]?.snapshot.values.total;

const startOf = (el: SaunaCard | SaunaBadge): number | undefined =>
  (el as unknown as { _sessionStart: { start?: number } })._sessionStart.start;

function surfaces(el: SaunaCard | SaunaBadge): Record<string, unknown> {
  const out: Record<string, unknown> = {
    last: (el as unknown as { _last: { snapshot: unknown } })._last.snapshot,
    averages: (el as unknown as { _averages: { snapshot: unknown } })._averages
      .snapshot,
    costs: (
      el as unknown as {
        _costs: { snapshot: { costs: unknown } };
      }
    )._costs.snapshot.costs,
    sessions: totalOf(el, "_sessions"),
    start: startOf(el),
  };
  if (el instanceof SaunaCard) {
    const c = el as unknown as {
      _heatup: { points: unknown[] };
      _cooldown: { points: unknown[] };
      _cooldownAnchor?: unknown;
    };
    out.heatup = c._heatup.points;
    out.cooldown = c._cooldown.points;
    out.anchor = c._cooldownAnchor;
  }
  return out;
}

/** The element lived through the sleep; the other is loaded afterwards. */
async function sleptAndFresh(
  make: () => SaunaCard | SaunaBadge,
  before: Reading,
  after: Reading,
  pass: Row[],
): Promise<{ slept: Record<string, unknown>; fresh: Record<string, unknown> }> {
  let clock = T0;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const ws = makeWS(pass, Math.floor(after.countAt / H) * H);
  const sleptEl = make();
  document.body.appendChild(sleptEl);
  mounted.push(sleptEl);
  sleptEl.hass = hassAt(before, ws);
  await settle(sleptEl);
  // The tab sleeps: no updates at all, the clock jumps three hours.
  clock = T1;
  const afterHass = hassAt(after, ws);
  sleptEl.hass = afterHass;
  await settle(sleptEl);
  const freshEl = make();
  document.body.appendChild(freshEl);
  mounted.push(freshEl);
  freshEl.hass = afterHass;
  await settle(freshEl);
  return { slept: surfaces(sleptEl), fresh: surfaces(freshEl) };
}

const passOn = T0; // the pass started as the sleep began
const passOff = T0 + 30 * 60_000; // and ended inside it
const passRows: Row[] = [
  { s: "on", lu: passOn / 1000 },
  { s: "off", lu: passOff / 1000 },
];

const running: Reading = {
  power: "on",
  heat: "on",
  count: "5",
  temp: 50,
  powerAt: passOn,
  heatAt: passOn + 10_000,
  countAt: passOn,
};

const ended = (temp: number): Reading => ({
  power: "off",
  heat: "off",
  count: "6",
  temp,
  powerAt: passOff,
  heatAt: passOff - 10_000,
  countAt: passOff,
});

const scenarios: Array<[string, Reading, Reading, Row[]]> = [
  ["the pass's end", running, ended(70), passRows],
  [
    "the whole pass",
    {
      power: "off",
      heat: "off",
      count: "5",
      temp: 40,
      powerAt: T0 - 2 * H,
      heatAt: T0 - 2 * H + 30_000,
      countAt: T0 - 2 * H,
    },
    {
      power: "off",
      heat: "off",
      count: "6",
      temp: 70,
      powerAt: T0 + H,
      heatAt: T0 + H - 30_000,
      countAt: T0 + H,
    },
    [
      { s: "on", lu: (T0 + 30 * 60_000) / 1000 },
      { s: "off", lu: (T0 + H) / 1000 },
    ],
  ],
  [
    "the pass's start",
    {
      power: "off",
      heat: "off",
      count: "5",
      temp: 40,
      powerAt: T0 - 2 * H,
      heatAt: T0 - 2 * H - 30_000,
      countAt: T0 - 2 * H,
    },
    {
      power: "on",
      heat: "on",
      count: "5",
      temp: 40,
      powerAt: T0 + H,
      heatAt: T0 + H + 10_000,
      countAt: T0 - 2 * H,
    },
    [{ s: "on", lu: (T0 + H) / 1000 }],
  ],
  ["the cooldown's beginning", running, ended(90), passRows],
];

describe("a tab that slept three hours", () => {
  for (const [name, before, after, pass] of scenarios) {
    it(`the card shows what a fresh card shows, sleeping over ${name}`, async () => {
      const { slept, fresh } = await sleptAndFresh(
        () => mountCard(),
        before,
        after,
        pass,
      );
      expect(slept).toEqual(fresh);
    });
    it(`the badge shows what a fresh badge shows, sleeping over ${name}`, async () => {
      const { slept, fresh } = await sleptAndFresh(
        () => mountBadge(),
        before,
        after,
        pass,
      );
      expect(slept).toEqual(fresh);
    });
  }
});
