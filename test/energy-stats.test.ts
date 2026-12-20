import { describe, it, expect, vi, afterEach } from "vitest";
import {
  DEFAULT_COMPACT_SLOTS,
  DEFAULT_DASHBOARD_TILES,
  SaunaCard,
} from "../src/sauna-card";
import { SaunaBadge } from "../src/sauna-badge";
import type {
  Hass,
  HassEntityState,
  HassRegistryEntry,
  HassWsMessage,
  SaunaBadgeConfig,
  SaunaCardConfig,
} from "../src/types";

// Energy per period across sources. Every figure reads the statistics of the
// energy sensor, so the source only changes how that sensor is reached
// (integration entity or manual mapping) and what unit it reports. The
// statistics answer is always in kWh, as Home Assistant converts it when the
// request asks for kWh.

const DEVICE = "d1";
const ENERGY = "sensor.energy";
const ALL_ITEMS = [
  "energy_week",
  "energy_month",
  "energy_year",
  "energy_7d",
  "energy_30d",
  "energy_365d",
  "energy_total",
];

type Source = "xenio" | "fenix" | "manual-kwh" | "manual-wh";
type StatCase = "exists" | "missing" | "error" | "reset";

interface World {
  model: Source;
  /** The energy sensor's raw state (default 1234.5, 0 after a reset). */
  sensor?: string;
}

interface Stats {
  week?: number | null;
  month?: number | null;
  year?: number | null;
  d7?: number | null;
  d30?: number | null;
  d365?: number | null;
  total?: number | null;
  error?: boolean;
}

/** The unit the energy sensor reports for a source. */
const unitOf = (world: World): string =>
  world.model === "manual-wh" ? "Wh" : "kWh";

function makeHass(world: World, callWS?: Hass["callWS"]): Hass {
  const reg: Record<string, [string, string]> = {
    "climate.thermostat": ["harvia_sauna", "thermostat"],
    "switch.power": ["harvia_sauna", "power"],
    "sensor.cur": ["harvia_sauna", "current_temperature"],
    "sensor.tgt": ["harvia_sauna", "target_temperature"],
    [ENERGY]: ["harvia_sauna", "energy"],
  };
  const states: Record<string, HassEntityState> = {
    "climate.thermostat": {
      entity_id: "climate.thermostat",
      state: "off",
      attributes: {},
    },
    "switch.power": { entity_id: "switch.power", state: "off", attributes: {} },
    "sensor.cur": { entity_id: "sensor.cur", state: "60", attributes: {} },
    "sensor.tgt": { entity_id: "sensor.tgt", state: "90", attributes: {} },
    [ENERGY]: {
      entity_id: ENERGY,
      state: world.sensor ?? "1234.5",
      attributes: { unit_of_measurement: unitOf(world) },
    },
  };
  const entities: Record<string, HassRegistryEntry> = {};
  for (const [id, [platform, translation_key]] of Object.entries(reg)) {
    entities[id] = {
      entity_id: id,
      platform,
      translation_key,
      device_id: DEVICE,
    };
  }
  return {
    states,
    entities,
    devices: {
      [DEVICE]: {
        id: DEVICE,
        name: "Bastu",
        model:
          world.model === "xenio"
            ? "CX30"
            : world.model === "fenix"
              ? "FX10"
              : undefined,
      },
    },
    locale: { language: "en" },
    callWS,
  } as unknown as Hass;
}

/** The card config for a source: Harvia is autodetected, manual maps the sensor. */
function cardConfig(
  world: World,
  extra: Partial<SaunaCardConfig> = {},
): Partial<SaunaCardConfig> {
  if (!world.model.startsWith("manual")) return extra;
  return {
    integration: "manual",
    entity_map: {
      thermostat: "climate.thermostat",
      power: "switch.power",
      currentTemperature: "sensor.cur",
      targetTemperature: "sensor.tgt",
      energy: ENERGY,
    },
    ...extra,
  };
}

/** A callWS that answers the statistics requests from `answers` and records
 * every message sent. */
function statsWS(answers: Stats): {
  callWS: Hass["callWS"];
  calls: HassWsMessage[];
} {
  const calls: HassWsMessage[] = [];
  const mock = vi.fn((msg: HassWsMessage) => {
    if (msg.type !== "recorder/statistic_during_period") {
      return Promise.resolve({});
    }
    calls.push(msg);
    if (answers.error) return Promise.reject(new Error("boom"));
    const period = (msg.calendar as { period?: string } | undefined)?.period;
    const days = (
      msg.rolling_window as { duration?: { days?: number } } | undefined
    )?.duration?.days;
    const v =
      period === "week"
        ? answers.week
        : period === "month"
          ? answers.month
          : period === "year"
            ? answers.year
            : days === 7
              ? answers.d7
              : days === 30
                ? answers.d30
                : days === 365
                  ? answers.d365
                  : answers.total;
    return Promise.resolve(v === undefined || v === null ? {} : { change: v });
  });
  return { callWS: mock as unknown as Hass["callWS"], calls };
}

async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

async function mountCard(
  config: Partial<SaunaCardConfig>,
  hass: Hass,
): Promise<SaunaCard> {
  const card = new SaunaCard();
  card.setConfig({ type: "custom:sauna-card", ...config });
  document.body.appendChild(card);
  mounted.push(card);
  card.hass = hass;
  await settle(card);
  return card;
}

async function mountBadge(
  config: Partial<SaunaBadgeConfig>,
  hass: Hass,
): Promise<SaunaBadge> {
  const badge = new SaunaBadge();
  badge.setConfig({ type: "custom:sauna-badge", ...config });
  document.body.appendChild(badge);
  mounted.push(badge);
  badge.hass = hass;
  await settle(badge);
  return badge;
}

const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Rendered tiles by their label, so a hidden tile cannot shift the others. */
const tiles = (card: SaunaCard): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const tile of card.shadowRoot!.querySelectorAll(".tile")) {
    out[norm(tile.querySelector(".k")?.textContent)] = norm(
      tile.querySelector(".v")?.textContent,
    );
  }
  return out;
};

const badgeValues = (badge: SaunaBadge): string[] =>
  [...(badge.shadowRoot?.querySelectorAll(".val") ?? [])].map((el) =>
    norm(el.textContent),
  );

// ---- the matrix ----

const SOURCES: Source[] = ["xenio", "fenix", "manual-kwh", "manual-wh"];
const STAT_CASES: StatCase[] = ["exists", "missing", "error", "reset"];

function worldFor(statCase: StatCase): World {
  return {
    // Any Harvia model works for the manual rows too: the config decides.
    model: "xenio",
    sensor: statCase === "reset" ? "0" : "1234.5",
  };
}

function statsFor(statCase: StatCase): Stats {
  if (statCase === "exists" || statCase === "reset") {
    return {
      week: 1,
      month: 2,
      year: 3,
      d7: 4,
      d30: 5,
      d365: 6,
      total: 7,
    };
  }
  if (statCase === "error") return { error: true };
  return {};
}

/** What each of the seven items shows; undefined = the tile hides. The
 * statistics answers are in kWh for every source; only the total's fallback to
 * the sensor's own value differs, since a Wh sensor is normalized to kWh when
 * SaunaState is built. */
function expectedFor(
  source: Source,
  statCase: StatCase,
): Record<string, string | undefined> {
  const readable = statCase === "exists" || statCase === "reset";
  const fallbackKwh = source === "manual-wh" ? 1234.5 / 1000 : 1234.5;
  return {
    "Energy this week": readable ? "1.0 kWh" : undefined,
    "Energy this month": readable ? "2.0 kWh" : undefined,
    "Energy this year": readable ? "3.0 kWh" : undefined,
    "Energy last 7 days": readable ? "4.0 kWh" : undefined,
    "Energy last 30 days": readable ? "5.0 kWh" : undefined,
    "Energy last 365 days": readable ? "6.0 kWh" : undefined,
    // The total falls back to the sensor's own value while statistics are
    // unavailable.
    "Energy in total": readable
      ? "7.0 kWh"
      : `${new Intl.NumberFormat("en", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(fallbackKwh)} kWh`,
  };
}

describe("energy per period across sources and statistics states", () => {
  for (const source of SOURCES) {
    for (const statCase of STAT_CASES) {
      it(`${source} x statistics ${statCase}`, async () => {
        const ws = statsWS(statsFor(statCase));
        const world = { ...worldFor(statCase), model: source };
        const card = await mountCard(
          { dashboard_tiles: ALL_ITEMS, ...cardConfig(world) },
          makeHass(world, ws.callWS),
        );
        const shown = tiles(card);
        for (const [label, value] of Object.entries(
          expectedFor(source, statCase),
        )) {
          if (value === undefined) {
            expect(shown[label], label).toBeUndefined();
          } else {
            expect(shown[label], label).toBe(value);
          }
        }
        // Whatever the sensor's unit, every request asks the recorder for kWh.
        for (const msg of ws.calls)
          expect(msg.units).toEqual({ energy: "kWh" });
      });
    }
  }

  it("a Wh sensor still asks for kWh (the recorder converts)", async () => {
    const ws = statsWS({ month: 2 });
    const world: World = { model: "manual-wh", sensor: "1234500" };
    const card = await mountCard(
      { dashboard_tiles: ["energy_month"], ...cardConfig(world) },
      makeHass(world, ws.callWS),
    );
    expect(ws.calls).toHaveLength(1);
    expect(ws.calls[0]).toMatchObject({
      statistic_id: ENERGY,
      units: { energy: "kWh" },
      calendar: { period: "month" },
    });
    expect(tiles(card)["Energy this month"]).toBe("2.0 kWh");
  });
});

describe("energy per period in the card", () => {
  it("shows a real zero and hides a missing value", async () => {
    const ws = statsWS({ week: 0, month: null });
    const card = await mountCard(
      { dashboard_tiles: ["energy_week", "energy_month"] },
      makeHass({ model: "xenio" }, ws.callWS),
    );
    const shown = tiles(card);
    expect(shown["Energy this week"]).toBe("0.0 kWh");
    expect(shown["Energy this month"]).toBeUndefined();
  });

  it("makes no statistics call for items that are not shown", async () => {
    const ws = statsWS({ week: 1 });
    await mountCard(
      { dashboard_tiles: ["humidity"] },
      makeHass({ model: "xenio" }, ws.callWS),
    );
    expect(ws.calls).toHaveLength(0);
  });

  it("keeps one call per figure and change", async () => {
    const ws = statsWS({ week: 1, month: 2, total: 7 });
    const card = await mountCard(
      { dashboard_tiles: ALL_ITEMS },
      makeHass({ model: "xenio" }, ws.callWS),
    );
    expect(ws.calls).toHaveLength(7);
    for (let i = 0; i < 2; i++) {
      card.hass = makeHass({ model: "xenio" }, ws.callWS);
      await card.updateComplete;
    }
    expect(ws.calls).toHaveLength(7);
  });

  it("no default list contains an energy period", async () => {
    // Defaults: energy stays, the period items are opt-in.
    expect(DEFAULT_DASHBOARD_TILES).toContain("energy");
    for (const item of ALL_ITEMS) {
      expect(DEFAULT_DASHBOARD_TILES).not.toContain(item);
      expect(Object.values(DEFAULT_COMPACT_SLOTS)).not.toContain(item);
    }
  });
});

describe("energy per period in the badge", () => {
  it("shows a figure in single content", async () => {
    const ws = statsWS({ month: 2 });
    const badge = await mountBadge(
      { content: "single", single_item: "energy_month" },
      makeHass({ model: "xenio" }, ws.callWS),
    );
    expect(badgeValues(badge)).toEqual(["2.0kWh"]);
  });

  it("shows several figures in a row and hides the unreadable ones", async () => {
    const ws = statsWS({ week: 1, month: null, total: 7 });
    const badge = await mountBadge(
      {
        content: "row",
        items: ["energy_week", "energy_month", "energy_total"],
      },
      makeHass({ model: "xenio" }, ws.callWS),
    );
    expect(badgeValues(badge)).toEqual(["1.0kWh", "7.0kWh"]);
  });

  it("makes no statistics call for a badge item that is not shown", async () => {
    const ws = statsWS({ week: 1 });
    await mountBadge(
      { content: "single", single_item: "humidity" },
      makeHass({ model: "xenio" }, ws.callWS),
    );
    expect(ws.calls).toHaveLength(0);
  });
});
