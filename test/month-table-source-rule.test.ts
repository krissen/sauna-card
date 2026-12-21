import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { t } from "../src/i18n";
import {
  buildMonthRows,
  formatMonthValue,
  monthCostOptions,
  monthSources,
  monthWindowStart,
} from "../src/utils/month-table";
import { SaunaCard } from "../src/sauna-card";
import type {
  Hass,
  HassEntityState,
  HassWsMessage,
  SaunaCardConfig,
} from "../src/types";

// The current month's cell follows the same source rule as the tile: an own
// month sensor, once configured, is the only source for that cell, and the
// currency of a cost cell is the unit of the entity the amount came from.

const TZ = "Europe/Stockholm";
const now = new Date(2026, 5, 17, 12).getTime();
const thisMonth = monthWindowStart(now, 1, TZ);
const lastMonth = monthWindowStart(now, 2, TZ);
const tr = (key: string, vars?: Record<string, string | number>): string =>
  t(key, "en", vars);
const number = { locale: "en" };

function makeHass(
  o: {
    states?: Record<string, [string, string?]>;
    currency?: string;
    timeZone?: string;
    callWS?: Hass["callWS"];
  } = {},
): Hass {
  const states: Record<string, HassEntityState> = {};
  for (const [id, [state, unit]] of Object.entries(o.states ?? {})) {
    states[id] = {
      entity_id: id,
      state,
      attributes: unit === undefined ? {} : { unit_of_measurement: unit },
    };
  }
  return {
    states,
    entities: {},
    devices: {},
    locale: { language: "en" },
    config: {
      ...(o.timeZone ? { time_zone: o.timeZone } : {}),
      ...(o.currency === undefined ? {} : { currency: o.currency }),
    },
    callWS: o.callWS,
  } as unknown as Hass;
}

describe("the current month's cell follows the tile's source rule", () => {
  interface ColCase {
    col: "sessions" | "energy" | "cost" | "sauna_time";
    map:
      | "session_entities"
      | "energy_entities"
      | "cost_entities"
      | "time_entities";
    month: string;
    total: string;
    /** The unit a readable month sensor reports. */
    unit?: string;
    /** A readable month sensor reads 7; this is the cell it gives. */
    readable: number;
    /** The cell when the month sensor reports an unknown unit. */
    unknownUnit: number | undefined;
    /** The cell when the month sensor is negative. */
    negative: number | undefined;
  }
  const COLS: ColCase[] = [
    {
      col: "sessions",
      map: "session_entities",
      month: "sensor.m_sessions",
      total: "sensor.t_sessions",
      readable: 7,
      unknownUnit: 7, // a count has no unit to convert
      negative: -3, // only a negative cost is a correction
    },
    {
      col: "energy",
      map: "energy_entities",
      month: "sensor.m_energy",
      total: "sensor.t_energy",
      unit: "kWh",
      readable: 7,
      unknownUnit: undefined, // cannot be converted
      negative: -3,
    },
    {
      col: "cost",
      map: "cost_entities",
      month: "sensor.m_cost",
      total: "sensor.t_cost",
      unit: "SEK",
      readable: 7,
      unknownUnit: 7, // the unit is the currency label, not a conversion
      negative: undefined, // a correction, not a cost
    },
    {
      col: "sauna_time",
      map: "time_entities",
      month: "sensor.m_time",
      total: "sensor.t_time",
      unit: "h",
      readable: 7,
      unknownUnit: undefined,
      negative: -3,
    },
  ];
  const STAT = 11; // the total's statistic for the current month
  const PAST = 22; // the total's statistic for the last month

  // [label, month sensor state (undefined = not configured), its unit, the
  // current month's cell when the total is readable]
  const monthCases = (
    c: ColCase,
  ): Array<
    [string, string | undefined, string | undefined, number | undefined]
  > => [
    ["not set", undefined, undefined, STAT],
    ["readable", "7", c.unit, c.readable],
    ["unavailable", "unavailable", c.unit, undefined],
    ["on an unknown unit", "7", "banana", c.unknownUnit],
    ["negative", "-3", c.unit, c.negative],
  ];

  for (const c of COLS)
    for (const [label, sensorState, sensorUnit, shown] of monthCases(c))
      for (const totalReadable of [true, false])
        it(`${c.col}: the month sensor is ${label} and the total is ${
          totalReadable ? "readable" : "missing"
        }`, () => {
          const hass = makeHass({
            states: {
              ...(sensorState === undefined
                ? {}
                : { [c.month]: [sensorState, sensorUnit] }),
              [c.total]: ["20", c.unit],
            },
          });
          const config = {
            type: "custom:sauna-card",
            [c.map]: {
              ...(sensorState === undefined ? {} : { month: c.month }),
              total: c.total,
            },
          } as SaunaCardConfig;
          const sources = monthSources(hass, null, config);
          const statisticId = sources[c.col]!.statisticId!;
          const res = totalReadable
            ? {
                [statisticId]: [
                  { start: thisMonth, change: STAT },
                  { start: lastMonth, change: PAST },
                ],
              }
            : {};
          const rows = buildMonthRows(res, sources, 12, now, TZ);
          // The current month: only the own sensor when one is set, else the
          // total's statistic (which needs the total to answer).
          expect(rows.find((r) => r.start === thisMonth)?.values[c.col]).toBe(
            label !== "not set" || totalReadable ? shown : undefined,
          );
          // An earlier month is the total's statistic whatever the month
          // sensor says.
          expect(rows.find((r) => r.start === lastMonth)?.values[c.col]).toBe(
            totalReadable ? PAST : undefined,
          );
        });

  it("marks the own month sensor as set even when it cannot be read", () => {
    const hass = makeHass({
      states: {
        "sensor.m_cost": ["unavailable", "SEK"],
        "sensor.m_energy": ["7", "banana"],
        "sensor.t_cost": ["20", "SEK"],
      },
    });
    const sources = monthSources(hass, null, {
      type: "custom:sauna-card",
      cost_entities: { month: "sensor.m_cost", total: "sensor.t_cost" },
      energy_entities: { month: "sensor.m_energy" },
    } as SaunaCardConfig);
    expect(sources.cost!.currentId).toBe("sensor.m_cost");
    expect(sources.cost!.current).toBeUndefined();
    expect(sources.energy.currentId).toBe("sensor.m_energy");
    expect(sources.energy.current).toBeUndefined();
    // No own month sensor, nothing is marked.
    expect(sources.sessions.currentId).toBeUndefined();
    expect(sources.sauna_time.currentId).toBeUndefined();
  });
});

describe("cost per visit follows the cells it is made of", () => {
  const build = (o: {
    monthCost?: string;
    monthSessions?: string;
    statCost?: number;
    statSessions?: number;
  }) => {
    // A month sensor exists only when the case gives one (a state string):
    // a configured sensor that cannot be read is a string too.
    const own = (id: string, v: string | undefined): Record<string, string> =>
      v === undefined ? {} : { month: id };
    const hass = makeHass({
      states: {
        ...(o.monthCost === undefined
          ? {}
          : { "sensor.m_cost": [o.monthCost, "SEK"] }),
        ...(o.monthSessions === undefined
          ? {}
          : { "sensor.m_sessions": [o.monthSessions] }),
        "sensor.t_cost": ["0", "SEK"],
        "sensor.t_sessions": ["0"],
      },
    });
    const config = {
      type: "custom:sauna-card",
      cost_entities: {
        ...own("sensor.m_cost", o.monthCost),
        total: "sensor.t_cost",
      },
      session_entities: {
        ...own("sensor.m_sessions", o.monthSessions),
        total: "sensor.t_sessions",
      },
    } as SaunaCardConfig;
    const sources = monthSources(hass, null, config);
    const res = {
      "sensor.t_cost": [{ start: thisMonth, change: o.statCost }],
      "sensor.t_sessions": [{ start: thisMonth, change: o.statSessions }],
    };
    return buildMonthRows(res, sources, 12, now, TZ)[0]?.values ?? {};
  };

  it("leaves it out when the own month cost sensor has no value", () => {
    const v = build({
      monthCost: "unavailable",
      statCost: 50,
      statSessions: 4,
    });
    expect(v.cost).toBeUndefined(); // never the total's 50
    expect(v.sessions).toBe(4);
    expect(v.cost_per_session).toBeUndefined();
  });

  it("leaves it out when the own month sessions sensor has no value", () => {
    const v = build({
      monthSessions: "unavailable",
      statCost: 50,
      statSessions: 4,
    });
    expect(v.sessions).toBeUndefined();
    expect(v.cost).toBe(50);
    expect(v.cost_per_session).toBeUndefined();
  });

  it("leaves it out for a negative own month cost", () => {
    const v = build({ monthCost: "-8", statSessions: 4 });
    expect(v.cost).toBeUndefined();
    expect(v.cost_per_session).toBeUndefined();
  });

  it("uses the own month values", () => {
    expect(build({ monthCost: "8", monthSessions: "4" })).toMatchObject({
      cost: 8,
      sessions: 4,
      cost_per_session: 2,
    });
  });

  it("mixes the own month cost with the total's sessions, like the tile", () => {
    expect(build({ monthCost: "8", statSessions: 4 })).toMatchObject({
      cost: 8,
      sessions: 4,
      cost_per_session: 2,
    });
  });

  it("is the total's cost over its sessions when no month sensor is set", () => {
    expect(build({ statCost: 50, statSessions: 4 })).toMatchObject({
      cost: 50,
      sessions: 4,
      cost_per_session: 12.5,
    });
  });
});

describe("a cost cell's currency follows its source", () => {
  const configFor = (month?: string): SaunaCardConfig =>
    ({
      type: "custom:sauna-card",
      cost_entities: { ...(month ? { month } : {}), total: "sensor.t_cost" },
      cost_decimals: 0,
    }) as SaunaCardConfig;
  const hassFor = (o: { month?: string; total?: string; ha?: string }): Hass =>
    makeHass({
      states: {
        ...(o.month ? { "sensor.m_cost": ["1", o.month] } : {}),
        ...(o.total ? { "sensor.t_cost": ["1", o.total] } : {}),
      },
      currency: o.ha,
    });

  const CASES: Array<{
    month?: string;
    total?: string;
    ha?: string;
    current?: string;
    past?: string;
  }> = [
    { month: "EUR", total: "SEK", ha: "USD", current: "EUR", past: "SEK" },
    { total: "SEK", ha: "USD", current: "SEK", past: "SEK" },
    { month: "EUR", ha: "USD", current: "EUR", past: "USD" },
    { ha: "USD", current: "USD", past: "USD" },
    {},
  ];

  for (const one of CASES) {
    const label = `month ${one.month ?? "none"}, total ${
      one.total ?? "none"
    }, HA ${one.ha ?? "none"}`;
    it(`${label}: the current month`, () => {
      const o = monthCostOptions(
        hassFor(one),
        configFor(one.month ? "sensor.m_cost" : undefined),
        "en",
        true,
      );
      // The unit shown is the source sensor's, else Home Assistant's.
      expect(o.sensorUnit ?? o.hassCurrency).toBe(one.current);
      expect(o.hassCurrency).toBe(one.ha);
    });
    it(`${label}: an earlier month`, () => {
      const o = monthCostOptions(
        hassFor(one),
        configFor(one.month ? "sensor.m_cost" : undefined),
        "en",
        false,
      );
      expect(o.sensorUnit ?? o.hassCurrency).toBe(one.past);
      expect(o.hassCurrency).toBe(one.ha);
    });
  }

  it("shows the amount, and the visit's share, in the cell's currency", () => {
    const hass = hassFor({ month: "EUR", total: "SEK", ha: "USD" });
    const config = configFor("sensor.m_cost");
    const current = monthCostOptions(hass, config, "en", true);
    expect(
      formatMonthValue("cost", 12, { lang: "en", tr, number, cost: current }),
    ).toBe("€12");
    expect(
      formatMonthValue("cost_per_session", 12, {
        lang: "en",
        tr,
        number,
        cost: current,
      }),
    ).toBe("€12");
    const past = monthCostOptions(hass, config, "en", false);
    expect(
      formatMonthValue("cost", 12, { lang: "en", tr, number, cost: past }),
    ).toBe("SEK\u00a012");
  });

  it("keeps the configured currency above every source", () => {
    const hass = hassFor({ month: "EUR", total: "SEK", ha: "USD" });
    const o = monthCostOptions(
      hass,
      { ...configFor("sensor.m_cost"), cost_currency: "GBP" },
      "en",
      true,
    );
    expect(o.currency).toBe("GBP");
    expect(
      formatMonthValue("cost", 12, { lang: "en", tr, number, cost: o }),
    ).toBe("£12");
  });
});

// ---- the mounted card: the table's current month against the tile ----

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.useRealTimers();
});

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
async function settle(el: { updateComplete: Promise<unknown> }): Promise<void> {
  await flush();
  await el.updateComplete;
}
/** Intl may use a non-breaking space; compare with plain ones. */
const norm = (s: string | null | undefined): string =>
  (s ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const MAP = {
  thermostat: "climate.t",
  power: "switch.p",
  records: "sensor.records",
  energy: "sensor.energy",
  totalBathingHours: "sensor.bathing",
};

// The statistics every source answers with, for the total/records sensors.
const SERIES: Record<string, Array<{ start: number; change: number }>> = {
  "sensor.records": [{ start: thisMonth, change: 4 }],
  "sensor.energy": [{ start: thisMonth, change: 12.5 }],
  "sensor.cost": [{ start: thisMonth, change: 50 }],
  "sensor.bathing": [{ start: thisMonth, change: 5 }],
};

/** Answers both statistics commands from SERIES: the table's one call for
 * every column, and the tiles' one call per figure. */
function statsWS(series = SERIES): {
  callWS: NonNullable<Hass["callWS"]>;
} {
  const mock = vi.fn((msg: HassWsMessage) => {
    if (msg.type === "recorder/statistics_during_period") {
      const out: Record<string, Array<{ start: number; change: number }>> = {};
      for (const id of (msg.statistic_ids as string[] | undefined) ?? []) {
        if (series[id]) out[id] = series[id];
      }
      return Promise.resolve(out);
    }
    if (msg.type === "recorder/statistic_during_period") {
      const id = msg.statistic_id as string;
      const period = (msg.calendar as { period?: string } | undefined)?.period;
      const row = (series[id] ?? []).find((r) => r.start === thisMonth);
      return Promise.resolve(
        period === "month" && row ? { change: row.change } : {},
      );
    }
    return Promise.resolve({});
  });
  return { callWS: mock as unknown as NonNullable<Hass["callWS"]> };
}

const cardHass = (
  monthStates: Record<string, [string, string?]>,
  callWS: Hass["callWS"],
): Hass =>
  makeHass({
    timeZone: TZ,
    currency: "SEK",
    callWS,
    states: {
      "climate.t": ["heat"],
      "switch.p": ["on"],
      "sensor.records": ["42"],
      "sensor.energy": ["100", "kWh"],
      "sensor.bathing": ["5", "h"],
      "sensor.cost": ["50", "SEK"],
      ...monthStates,
    },
  });

type SensorCase =
  | "not set"
  | "empty"
  | "readable"
  | "unavailable"
  | "unknown unit"
  | "negative";

const MONTH_STATES: Record<SensorCase, Record<string, [string, string?]>> = {
  "not set": {},
  empty: {
    "sensor.own_sessions": [""],
    "sensor.own_energy": ["", "kWh"],
    "sensor.own_cost": ["", "SEK"],
    "sensor.own_time": ["", "h"],
  },
  readable: {
    "sensor.own_sessions": ["7"],
    "sensor.own_energy": ["7", "kWh"],
    "sensor.own_cost": ["7", "SEK"],
    "sensor.own_time": ["7", "h"],
  },
  unavailable: {
    "sensor.own_sessions": ["unavailable"],
    "sensor.own_energy": ["unavailable", "kWh"],
    "sensor.own_cost": ["unavailable", "SEK"],
    "sensor.own_time": ["unavailable", "h"],
  },
  "unknown unit": {
    "sensor.own_sessions": ["7", "banana"],
    "sensor.own_energy": ["7", "banana"],
    "sensor.own_cost": ["7", "banana"],
    "sensor.own_time": ["7", "banana"],
  },
  negative: {
    "sensor.own_sessions": ["-3"],
    "sensor.own_energy": ["-3", "kWh"],
    "sensor.own_cost": ["-3", "SEK"],
    "sensor.own_time": ["-3", "h"],
  },
};

const monthField = (c: SensorCase, id: string): { month?: string } =>
  c === "not set" ? {} : c === "empty" ? { month: "" } : { month: id };

const cardConfig = (c: SensorCase): Partial<SaunaCardConfig> => ({
  integration: "manual",
  entity_map: MAP,
  cost_entities: { total: "sensor.cost", ...monthField(c, "sensor.own_cost") },
  session_entities: monthField(c, "sensor.own_sessions"),
  energy_entities: monthField(c, "sensor.own_energy"),
  time_entities: monthField(c, "sensor.own_time"),
  dashboard_tiles: [
    "sessions_month",
    "energy_month",
    "cost_month",
    "time_month",
  ],
  table: true,
  table_columns: ["sessions", "energy", "cost", "sauna_time"],
});

type Col = "sessions" | "energy" | "cost" | "sauna_time";
const TILE_OF: Record<
  Col,
  "sessions_month" | "energy_month" | "cost_month" | "time_month"
> = {
  sessions: "sessions_month",
  energy: "energy_month",
  cost: "cost_month",
  sauna_time: "time_month",
};

// Written by hand from the formatters' definitions: a count rounded, energy
// with one decimal and kWh, a duration in h/min, and the cost with its source
// unit. undefined means no value, so no tile and no cell.
const EXPECTED: Record<SensorCase, Record<Col, string | undefined>> = {
  "not set": {
    sessions: "4",
    energy: "12.5 kWh",
    cost: "SEK 50",
    sauna_time: "5 h",
  },
  empty: {
    sessions: "4",
    energy: "12.5 kWh",
    cost: "SEK 50",
    sauna_time: "5 h",
  },
  readable: {
    sessions: "7",
    energy: "7.0 kWh",
    cost: "SEK 7",
    sauna_time: "7 h",
  },
  unavailable: {
    sessions: undefined,
    energy: undefined,
    cost: undefined,
    sauna_time: undefined,
  },
  "unknown unit": {
    sessions: "7", // a count has no unit
    energy: undefined, // cannot be converted
    cost: "7 banana", // the unit is only a label
    sauna_time: undefined,
  },
  negative: {
    sessions: "-3",
    energy: "-3.0 kWh",
    cost: undefined, // a correction, not a cost
    sauna_time: "-180 min", // under an hour is shown in minutes
  },
};

const COL_OF: Record<string, Col> = Object.fromEntries(
  (["sessions", "energy", "cost", "sauna_time"] as Col[]).map((c) => [
    t(`month_table.${c}`, "en"),
    c,
  ]),
);

/** The current month's row of the table, by column. */
const tableCells = (card: SaunaCard): Record<string, string> => {
  const table = card.shadowRoot?.querySelector("table.month-table");
  if (!table) return {};
  const heads = [...table.querySelectorAll("thead th")].map((th) =>
    norm(th.textContent),
  );
  const row = [...table.querySelectorAll("tbody tr")].find((tr) =>
    tr.querySelector("th .partial"),
  );
  const out: Record<string, string> = {};
  if (!row) return out;
  [...row.querySelectorAll("td")].forEach((td, i) => {
    const key = COL_OF[heads[i + 1]];
    if (key) out[key] = norm(td.textContent);
  });
  return out;
};

/** The rendered tiles by their label. */
const tiles = (card: SaunaCard): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const tile of card.shadowRoot!.querySelectorAll(".tile")) {
    out[norm(tile.querySelector(".k")?.textContent)] = norm(
      tile.querySelector(".v")?.textContent,
    );
  }
  return out;
};

const mountCard = async (
  config: Partial<SaunaCardConfig>,
  hass: Hass,
): Promise<SaunaCard> => {
  const card = new SaunaCard();
  card.setConfig({ type: "custom:sauna-card", ...config });
  document.body.appendChild(card);
  mounted.push(card);
  card.hass = hass;
  for (let i = 0; i < 3; i++) await settle(card);
  return card;
};

describe("the table's current month matches the tile", () => {
  // The card reads the clock; pin it to the month the test's series use.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });

  for (const c of Object.keys(EXPECTED) as SensorCase[])
    it(`${c}`, async () => {
      const card = await mountCard(
        cardConfig(c),
        cardHass(MONTH_STATES[c], statsWS().callWS),
      );
      const cells = tableCells(card);
      const shown = tiles(card);
      for (const col of Object.keys(TILE_OF) as Col[]) {
        const want = EXPECTED[c][col] ?? "";
        // A user list dashes a tile it cannot fill; the table keeps the
        // hand-written value (a column without data stays empty).
        const wantTile = EXPECTED[c][col] ?? "—";
        // Both the tile and the cell against the hand-written text, so the
        // two cannot be wrong in the same way.
        expect(shown[t(`label.${TILE_OF[col]}`, "en")] ?? "").toBe(wantTile);
        expect(cells[col] ?? "").toBe(want);
      }
    });

  it("follows the tile when the month sensor turns unavailable and back", async () => {
    const ws = statsWS();
    const base = cardHass(MONTH_STATES.readable, ws.callWS);
    const card = await mountCard(cardConfig("readable"), base);
    expect(tableCells(card).sessions).toBe("7");

    card.hass = cardHass(MONTH_STATES.unavailable, ws.callWS);
    await settle(card);
    expect(tableCells(card).sessions).toBeUndefined();
    expect(tiles(card)["Sessions this month"]).toBe("—");

    card.hass = cardHass(
      { ...MONTH_STATES.readable, "sensor.own_sessions": ["9"] },
      ws.callWS,
    );
    await settle(card);
    expect(tableCells(card).sessions).toBe("9");
    expect(tiles(card)["Sessions this month"]).toBe("9");
  });

  it("drops the old cell even when the refetch fails", async () => {
    let fail = false;
    const ws = statsWS();
    const callWS = ((msg: HassWsMessage) =>
      fail && String(msg.type).startsWith("recorder/")
        ? Promise.reject(new Error("boom"))
        : ws.callWS(msg)) as Hass["callWS"];
    const base = cardHass(MONTH_STATES.readable, callWS);
    const card = await mountCard(cardConfig("readable"), base);
    expect(tableCells(card).sessions).toBe("7");

    fail = true;
    card.hass = cardHass(MONTH_STATES.unavailable, callWS);
    for (let i = 0; i < 3; i++) await settle(card);
    // Not the old 7, even though the request failed and the statistics kept
    // their last answer.
    expect(tableCells(card).sessions).toBeUndefined();
  });

  it("names the month in Home Assistant's zone, not the display's", async () => {
    // Only Date is faked, so timers still run.
    vi.useFakeTimers({ toFake: ["Date"] });
    // July 1st in Kiritimati (UTC+14) is still June 30th in the runtime's zone
    // (and in UTC): the row starts at July 1st 00:00 there.
    const fakeNow = Date.parse("2026-07-01T05:00:00Z");
    vi.setSystemTime(fakeNow);
    const kiri = monthWindowStart(fakeNow, 1, "Pacific/Kiritimati");
    const hass = cardHass(
      {},
      statsWS({ "sensor.records": [{ start: kiri, change: 2 }] }).callWS,
    );
    hass.config = { ...hass.config, time_zone: "Pacific/Kiritimati" };
    hass.locale = { language: "en", time_zone: "local" };
    const card = await mountCard(cardConfig("not set"), hass);
    const heads = [
      ...card.shadowRoot!.querySelectorAll("table.month-table thead th"),
    ].map((th) => norm(th.textContent));
    expect(heads[0]).toBe("Month");
    expect(
      [...card.shadowRoot!.querySelectorAll("table.month-table tbody th")].map(
        (th) => norm(th.textContent),
      )[0],
    ).toBe("Jul 2026 (so far)");
  });
});

describe("an emptied field is not a source", () => {
  it("reads the total's statistic when the month field is empty", () => {
    const hass = makeHass({
      states: {
        "sensor.m_sessions": ["7"],
        "sensor.t_sessions": ["20"],
      },
    });
    const sources = monthSources(hass, null, {
      type: "custom:sauna-card",
      session_entities: { month: "", total: "sensor.t_sessions" },
    } as SaunaCardConfig);
    expect(sources.sessions.currentId).toBeUndefined();
    expect(sources.sessions.current).toBeUndefined();
    const rows = buildMonthRows(
      { "sensor.t_sessions": [{ start: thisMonth, change: 11 }] },
      sources,
      12,
      now,
      TZ,
    );
    expect(rows[0].values.sessions).toBe(11);
  });

  it("falls back when the total field is empty", () => {
    const hass = makeHass();
    const sources = monthSources(hass, null, {
      type: "custom:sauna-card",
      session_entities: { total: "" },
    } as SaunaCardConfig);
    expect(sources.sessions.statisticId).toBeUndefined();
  });

  it("labels an emptied cost field from the other source", () => {
    const hass = makeHass({
      states: {
        "sensor.m_cost": ["5", "EUR"],
        "sensor.t_cost": ["9", "SEK"],
      },
    });
    const config = {
      type: "custom:sauna-card",
      cost_entities: { month: "", total: "sensor.t_cost" },
    } as SaunaCardConfig;
    expect(monthCostOptions(hass, config, "en", true).sensorUnit).toBe("SEK");
    expect(monthCostOptions(hass, config, "en", false).sensorUnit).toBe("SEK");
    const none = {
      ...config,
      cost_entities: { month: "", total: "" },
    } as SaunaCardConfig;
    expect(monthCostOptions(hass, none, "en", true).sensorUnit).toBeUndefined();
  });
});

describe("a month with data only in hidden columns", () => {
  it("gets no row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const series = {
      "sensor.records": [
        { start: lastMonth, change: 3 },
        { start: thisMonth, change: 4 },
      ],
    };
    const config = {
      ...cardConfig("readable"),
      session_entities: undefined,
      cost_entities: { month: "sensor.own_cost" },
    };
    const months = async (
      table_columns: SaunaCardConfig["table_columns"],
    ): Promise<string[]> => {
      const card = await mountCard(
        { ...config, table_columns },
        cardHass(MONTH_STATES.readable, statsWS(series).callWS),
      );
      return [
        ...card.shadowRoot!.querySelectorAll("table.month-table tbody th"),
      ].map((th) => norm(th.textContent));
    };
    expect(await months(["cost"])).toEqual(["Jun 2026 (so far)"]);
    expect(await months(["cost", "sessions"])).toEqual([
      "Jun 2026 (so far)",
      "May 2026",
    ]);
  });
});
