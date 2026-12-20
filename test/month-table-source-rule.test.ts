import { describe, it, expect } from "vitest";
import { t } from "../src/i18n";
import {
  buildMonthRows,
  formatMonthValue,
  monthCostOptions,
  monthSources,
  monthWindowStart,
} from "../src/utils/month-table";
import type { Hass, HassEntityState, SaunaCardConfig } from "../src/types";

// The current month's cell follows the same source rule as the tile: an own
// month sensor, once configured, is the only source for that cell, and the
// currency of a cost cell is the unit of the entity the amount came from.

const TZ = "Europe/Stockholm";
const now = new Date(2026, 5, 17, 12).getTime();
const thisMonth = monthWindowStart(now, 1, TZ);
const lastMonth = monthWindowStart(now, 2, TZ);
const tr = (key: string, vars?: Record<string, string | number>): string =>
  t(key, "en", vars);

function makeHass(
  o: { states?: Record<string, [string, string?]>; currency?: string } = {},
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
    config: o.currency === undefined ? {} : { currency: o.currency },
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
      formatMonthValue("cost", 12, { lang: "en", tr, cost: current }),
    ).toBe("€12");
    expect(
      formatMonthValue("cost_per_session", 12, {
        lang: "en",
        tr,
        cost: current,
      }),
    ).toBe("€12");
    const past = monthCostOptions(hass, config, "en", false);
    expect(formatMonthValue("cost", 12, { lang: "en", tr, cost: past })).toBe(
      "SEK\u00a012",
    );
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
    expect(formatMonthValue("cost", 12, { lang: "en", tr, cost: o })).toBe(
      "£12",
    );
  });
});
