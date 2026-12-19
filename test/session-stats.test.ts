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

// Session counts across sources. Today and this week come from the
// integration's sensors; month, year and the total from the records sensor's
// statistics. The matrix below pins every source against every statistics
// situation. The records sensor counts 42 (0 after a reset), the statistics say
// month 5, year 20 and 150 in total, and a Fenix also reports 100 lifetime.

const DEVICE = "d1";
const ALL_ITEMS = [
  "sessions",
  "sessions_week",
  "sessions_month",
  "sessions_year",
  "sessions_7d",
  "sessions_30d",
  "sessions_365d",
  "sessions_total",
];

type Source = "xenio" | "fenix" | "manual";
type StatCase = "exists" | "missing" | "error" | "reset";

interface World {
  model: Source;
  records?: string;
  today?: string;
  week?: string;
  lifetime?: string;
}

interface Stats {
  month?: number | null;
  year?: number | null;
  d7?: number | null;
  d30?: number | null;
  d365?: number | null;
  total?: number | null;
  error?: boolean;
}

function makeHass(world: World, callWS?: Hass["callWS"]): Hass {
  const reg: Record<string, [string, string]> = {
    "climate.thermostat": ["harvia_sauna", "thermostat"],
    "switch.power": ["harvia_sauna", "power"],
    "sensor.cur": ["harvia_sauna", "current_temperature"],
    "sensor.tgt": ["harvia_sauna", "target_temperature"],
  };
  const states: Record<string, HassEntityState> = {};
  for (const id of Object.keys(reg)) {
    states[id] = {
      entity_id: id,
      state: id.startsWith("climate")
        ? "off"
        : id === "sensor.cur"
          ? "60"
          : "90",
      attributes: {},
    };
  }
  const add = (id: string, translationKey: string, value?: string): void => {
    if (value === undefined) return;
    reg[id] = ["harvia_sauna", translationKey];
    states[id] = { entity_id: id, state: value, attributes: {} };
  };
  add("sensor.records", "records", world.records);
  add("sensor.today", "sessions_today", world.today);
  add("sensor.week", "sessions_week", world.week);
  add("sensor.lifetime", "total_sessions", world.lifetime);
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
        model: world.model === "fenix" ? "FX10" : "CX30",
      },
    },
    locale: { language: "en" },
    callWS,
  } as unknown as Hass;
}

/** The card config for a source: Harvia is autodetected, manual maps the keys. */
function cardConfig(
  world: World,
  extra: Partial<SaunaCardConfig> = {},
): Partial<SaunaCardConfig> {
  if (world.model !== "manual") return extra;
  return {
    integration: "manual",
    entity_map: {
      thermostat: "climate.thermostat",
      power: "switch.power",
      currentTemperature: "sensor.cur",
      targetTemperature: "sensor.tgt",
      ...(world.records !== undefined ? { records: "sensor.records" } : {}),
      ...(world.today !== undefined ? { sessionsToday: "sensor.today" } : {}),
      ...(world.week !== undefined ? { sessionsWeek: "sensor.week" } : {}),
      ...(world.lifetime !== undefined
        ? { totalSessions: "sensor.lifetime" }
        : {}),
    },
    ...extra,
  };
}

/** The badge config for a source: the same source mapping as the card, so a
 * "manual" case really runs the manual adapter. */
function badgeConfig(
  world: World,
  extra: Partial<SaunaBadgeConfig> = {},
): Partial<SaunaBadgeConfig> {
  return {
    ...(cardConfig(world) as Partial<SaunaBadgeConfig>),
    ...extra,
  };
}

/** A callWS that answers the statistics requests from `answers` (mutable, so a
 * test can change the numbers between updates) and records every message. */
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
      period === "month"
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

/** Let async work settle and the element re-render. */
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

/** Intl may use a non-breaking space; compare with plain ones. */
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

/** Capture hass-more-info events and click the card tile with a given label. */
function tileTap(card: SaunaCard): {
  events: string[];
  click: (label: string) => void;
} {
  const events: string[] = [];
  card.addEventListener("hass-more-info", (e) =>
    events.push((e as CustomEvent<{ entityId: string }>).detail.entityId),
  );
  return {
    events,
    click: (label) => {
      const tile = [
        ...card.shadowRoot!.querySelectorAll<HTMLElement>(".tile.mi"),
      ].find((el) => norm(el.querySelector(".k")?.textContent) === label);
      if (!tile) throw new Error(`no clickable tile labelled ${label}`);
      tile.click();
    },
  };
}

// ---- the matrix ----

const SOURCES: Source[] = ["xenio", "fenix", "manual"];
const STAT_CASES: StatCase[] = ["exists", "missing", "error", "reset"];

function worldFor(source: Source, statCase: StatCase): World {
  return {
    model: source,
    records: statCase === "reset" ? "0" : "42",
    today: "1",
    week: "3",
    lifetime: source === "fenix" ? "100" : undefined,
  };
}

function statsFor(statCase: StatCase): Stats {
  if (statCase === "exists" || statCase === "reset") {
    return { month: 5, year: 20, d7: 2, d30: 8, d365: 40, total: 150 };
  }
  if (statCase === "error") return { error: true };
  return {};
}

/** What each of the five items shows; undefined = the tile hides. */
function expectedFor(
  source: Source,
  statCase: StatCase,
): Record<string, string | undefined> {
  const readable = statCase === "exists" || statCase === "reset";
  const total =
    source === "fenix"
      ? "100" // the lifetime counter wins over statistics and records
      : readable
        ? "150" // statistics win over the records sensor
        : "42"; // records is the last fallback (never a made-up 0)
  return {
    "Sessions today": "1",
    "Sessions this week": "3",
    "Sessions this month": readable ? "5" : undefined,
    "Sessions this year": readable ? "20" : undefined,
    "Sessions last 7 days": readable ? "2" : undefined,
    "Sessions last 30 days": readable ? "8" : undefined,
    "Sessions last 365 days": readable ? "40" : undefined,
    "Sessions in total": total,
  };
}

describe("session counts across sources and statistics states", () => {
  for (const source of SOURCES) {
    for (const statCase of STAT_CASES) {
      it(`${source} x statistics ${statCase}`, async () => {
        const ws = statsWS(statsFor(statCase));
        const world = worldFor(source, statCase);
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
      });
    }
  }

  it("manual mapping of a lifetime counter also wins", async () => {
    const ws = statsWS({ total: 150 });
    const world: World = {
      model: "manual",
      records: "42",
      lifetime: "100",
    };
    const card = await mountCard(
      { dashboard_tiles: ["sessions_total"], ...cardConfig(world) },
      makeHass(world, ws.callWS),
    );
    expect(tiles(card)["Sessions in total"]).toBe("100");
  });
});

describe("session counts in the card", () => {
  it("the default tiles show this week, not today", async () => {
    const ws = statsWS({});
    const card = await mountCard(
      {},
      makeHass(
        { model: "xenio", records: "42", today: "1", week: "3" },
        ws.callWS,
      ),
    );
    const shown = tiles(card);
    expect(shown["Sessions this week"]).toBe("3");
    expect(shown["Sessions today"]).toBeUndefined();
  });

  it("an old config with the records item shows the total", async () => {
    const ws = statsWS({ total: 150 });
    const card = await mountCard(
      { dashboard_tiles: ["records"] },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(tiles(card)["Sessions in total"]).toBe("150");
  });

  it("shows a real zero and hides a missing value", async () => {
    const ws = statsWS({ month: 0, year: null });
    const card = await mountCard(
      { dashboard_tiles: ["sessions_month", "sessions_year"] },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    const shown = tiles(card);
    expect(shown["Sessions this month"]).toBe("0");
    expect(shown["Sessions this year"]).toBeUndefined();
  });

  it("shows the rolling periods and hides a missing one", async () => {
    const ws = statsWS({ d7: 2, d30: 8 }); // no answer for 365 days
    const card = await mountCard(
      { dashboard_tiles: ["sessions_7d", "sessions_30d", "sessions_365d"] },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    const shown = tiles(card);
    expect(shown["Sessions last 7 days"]).toBe("2");
    expect(shown["Sessions last 30 days"]).toBe("8");
    expect(shown["Sessions last 365 days"]).toBeUndefined();
  });

  it("no default list contains a statistics-backed count", () => {
    for (const item of [
      "sessions_month",
      "sessions_year",
      "sessions_7d",
      "sessions_30d",
      "sessions_365d",
      "sessions_total",
    ]) {
      expect(DEFAULT_DASHBOARD_TILES).not.toContain(item);
      expect(Object.values(DEFAULT_COMPACT_SLOTS)).not.toContain(item);
    }
  });

  it("makes no statistics call for items that are not shown", async () => {
    const ws = statsWS({ month: 5, year: 20, total: 150 });
    await mountCard(
      { dashboard_tiles: ["humidity"] },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(ws.calls).toHaveLength(0);
  });

  it("keeps one call per figure and change", async () => {
    const ws = statsWS({ month: 5, year: 20, total: 150 });
    const card = await mountCard(
      { dashboard_tiles: ALL_ITEMS },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(ws.calls).toHaveLength(6);
    // Repeated hass updates with the same records value change nothing.
    for (let i = 0; i < 2; i++) {
      card.hass = makeHass({ model: "xenio", records: "42" }, ws.callWS);
      await card.updateComplete;
    }
    expect(ws.calls).toHaveLength(6);
  });

  it("a new session refetches and updates the numbers", async () => {
    vi.useFakeTimers();
    try {
      const answers: Stats = { month: 5 };
      const ws = statsWS(answers);
      const card = new SaunaCard();
      card.setConfig({
        type: "custom:sauna-card",
        dashboard_tiles: ["sessions_month"],
      });
      document.body.appendChild(card);
      mounted.push(card);
      card.hass = makeHass({ model: "xenio", records: "42" }, ws.callWS);
      await card.updateComplete;
      await vi.advanceTimersByTimeAsync(0);
      await card.updateComplete;
      expect(tiles(card)["Sessions this month"]).toBe("5");

      // A finished session: the records sensor moves and the statistics follow.
      answers.month = 6;
      card.hass = makeHass({ model: "xenio", records: "43" }, ws.callWS);
      await card.updateComplete;
      await vi.advanceTimersByTimeAsync(10_000); // the per-figure throttle
      await card.updateComplete;
      expect(ws.calls).toHaveLength(2);
      expect(tiles(card)["Sessions this month"]).toBe("6");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("session counts in the badge", () => {
  it("shows a statistics-backed count in single content", async () => {
    const ws = statsWS({ month: 5 });
    const badge = await mountBadge(
      { content: "single", single_item: "sessions_month" },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(badgeValues(badge)).toEqual(["5"]);
  });

  it("shows several counts in a row and hides the unreadable ones", async () => {
    const ws = statsWS({ month: 5, year: null, total: 150 });
    const badge = await mountBadge(
      {
        content: "row",
        items: ["sessions_month", "sessions_year", "sessions_total"],
      },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(badgeValues(badge)).toEqual(["5", "150"]);
  });

  it("an old config with the records item shows the total", async () => {
    const ws = statsWS({ total: 150 });
    const badge = await mountBadge(
      { content: "single", single_item: "records" },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(badgeValues(badge)).toEqual(["150"]);
  });

  it("makes no statistics call for a badge item that is not shown", async () => {
    const ws = statsWS({ month: 5 });
    await mountBadge(
      { content: "single", single_item: "humidity" },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(ws.calls).toHaveLength(0);
  });

  it("the total follows the same order for every source", async () => {
    const cases: Array<[Source, string]> = [
      ["xenio", "150"], // statistics over the records sensor
      ["fenix", "100"], // the lifetime counter wins
      ["manual", "150"],
    ];
    for (const [source, expected] of cases) {
      const ws = statsWS({ total: 150 });
      const world = worldFor(source, "exists");
      const badge = await mountBadge(
        {
          content: "single",
          single_item: "sessions_total",
          ...badgeConfig(world),
        },
        makeHass(world, ws.callWS),
      );
      expect(badgeValues(badge), source).toEqual([expected]);
    }
  });

  it("manual with only a lifetime counter shows it", async () => {
    const world: World = { model: "manual", lifetime: "100" };
    const badge = await mountBadge(
      {
        content: "single",
        single_item: "sessions_total",
        ...badgeConfig(world),
      },
      makeHass(world),
    );
    expect(badgeValues(badge)).toEqual(["100"]);
  });

  it("shows the rolling periods in a row", async () => {
    const ws = statsWS({ d7: 2, d30: 8, d365: 40 });
    const badge = await mountBadge(
      {
        content: "row",
        items: ["sessions_7d", "sessions_30d", "sessions_365d"],
      },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    expect(badgeValues(badge)).toEqual(["2", "8", "40"]);
  });
});

// The card opens more-info per tile. The sensor behind the total depends on
// where the value came from, so the tap must follow it (and still work when
// records is not mapped at all).
describe("tapping the session total opens the sensor behind it", () => {
  const cases: Array<[Source, string]> = [
    ["xenio", "sensor.records"],
    ["fenix", "sensor.lifetime"],
    ["manual", "sensor.records"],
  ];
  for (const [source, expected] of cases) {
    it(`${source}`, async () => {
      const ws = statsWS({ total: 150 });
      const world = worldFor(source, "exists");
      const card = await mountCard(
        { dashboard_tiles: ["sessions_total"], ...cardConfig(world) },
        makeHass(world, ws.callWS),
      );
      const tap = tileTap(card);
      tap.click("Sessions in total");
      expect(tap.events).toEqual([expected]);
    });
  }

  it("the old records item follows the same source", async () => {
    const ws = statsWS({ total: 150 });
    const world = worldFor("fenix", "exists");
    const card = await mountCard(
      { dashboard_tiles: ["records"] },
      makeHass(world, ws.callWS),
    );
    const tap = tileTap(card);
    tap.click("Sessions in total");
    expect(tap.events).toEqual(["sensor.lifetime"]);
  });

  it("manual with only a lifetime counter still opens it", async () => {
    const world: World = { model: "manual", lifetime: "100" };
    const card = await mountCard(
      { dashboard_tiles: ["sessions_total"], ...cardConfig(world) },
      makeHass(world),
    );
    const tap = tileTap(card);
    tap.click("Sessions in total");
    expect(tap.events).toEqual(["sensor.lifetime"]);
  });

  it("a rolling period opens the records sensor", async () => {
    const ws = statsWS({ d7: 2 });
    const card = await mountCard(
      { dashboard_tiles: ["sessions_7d"] },
      makeHass({ model: "xenio", records: "42" }, ws.callWS),
    );
    const tap = tileTap(card);
    tap.click("Sessions last 7 days");
    expect(tap.events).toEqual(["sensor.records"]);
  });
});
