import { describe, it, expect, vi } from "vitest";
import {
  COST_KEYS,
  COST_PERIODS,
  CostsController,
  costEntityKey,
  formatCost,
  isCostKey,
  numericEntityState,
  withCosts,
} from "../../src/utils/costs";
import type { CostPeriodKey } from "../../src/utils/costs";
import { entityUnit } from "../../src/utils/units";
import type { Hass, SaunaState } from "../../src/types";
import { NUMERIC_CASES } from "../numeric-cases";

interface SensorSpec {
  state: string;
  unit?: string;
}

function makeHass(
  opts: {
    sensors?: Record<string, SensorSpec>;
    callWS?: Hass["callWS"];
    currency?: string;
  } = {},
): Hass {
  const states: Record<string, unknown> = {};
  for (const [id, spec] of Object.entries(opts.sensors ?? {})) {
    states[id] = {
      entity_id: id,
      state: spec.state,
      attributes: spec.unit ? { unit_of_measurement: spec.unit } : {},
    };
  }
  return {
    states,
    config: opts.currency ? { currency: opts.currency } : {},
    callWS: opts.callWS,
  } as unknown as Hass;
}

/** Let the promise chain of a fetch settle (real timers only). */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A callWS whose answers the test resolves, in any order. */
function deferredWS(): {
  callWS: Hass["callWS"];
  resolve: (i: number, value: unknown) => void;
  reject: (i: number, err: unknown) => void;
  calls: () => number;
  lastMessage: () => Record<string, unknown>;
  mock: ReturnType<typeof vi.fn>;
} {
  const pending: Array<{
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
    msg: Record<string, unknown>;
  }> = [];
  const mock = vi.fn(
    (msg: Record<string, unknown>) =>
      new Promise((resolve, reject) => {
        pending.push({ resolve, reject, msg });
      }),
  );
  return {
    callWS: mock as unknown as Hass["callWS"],
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
    calls: () => pending.length,
    lastMessage: () => pending.at(-1)!.msg,
    mock,
  };
}

/** Intl may use a non-breaking space before the unit; compare with plain ones. */
const norm = (s: string): string => s.replace(/\u00a0/g, " ");

describe("formatCost", () => {
  it("uses the locale's currency notation for an ISO code", () => {
    expect(
      norm(
        formatCost(25.5, {
          lang: "sv",
          number: { locale: "sv" },
          sensorUnit: "SEK",
        }).text,
      ),
    ).toBe("26 kr");
    expect(
      norm(
        formatCost(25.5, {
          lang: "en",
          number: { locale: "en" },
          currency: "USD",
        }).text,
      ),
    ).toBe("$26");
    expect(
      norm(
        formatCost(25.5, {
          lang: "de",
          number: { locale: "de" },
          currency: "EUR",
        }).text,
      ),
    ).toBe("26 €");
  });

  it("auto follows the sensor unit, then Home Assistant's currency", () => {
    expect(
      norm(
        formatCost(25.5, {
          lang: "sv",
          number: { locale: "sv" },
          currency: "auto",
          sensorUnit: "SEK",
        }).text,
      ),
    ).toBe("26 kr");
    expect(
      norm(
        formatCost(25.5, {
          lang: "en",
          number: { locale: "en" },
          hassCurrency: "EUR",
        }).text,
      ),
    ).toBe("€26");
  });

  it("puts free text after the number", () => {
    expect(
      formatCost(25.5, {
        lang: "sv",
        number: { locale: "sv" },
        currency: "mynt",
      }).text,
    ).toBe("26 mynt");
  });

  it("never throws on an invalid code", () => {
    expect(
      formatCost(25.5, {
        lang: "sv",
        number: { locale: "sv" },
        currency: "kronor",
      }).text,
    ).toBe("26 kronor");
    expect(() =>
      formatCost(1, { lang: "sv", number: { locale: "sv" }, currency: "€€" }),
    ).not.toThrow();
  });

  it("hides the currency on request", () => {
    expect(
      formatCost(25.5, {
        lang: "sv",
        number: { locale: "sv" },
        currency: "SEK",
        showCurrency: false,
      }).text,
    ).toBe("26");
  });

  it("honours the decimal count", () => {
    expect(
      norm(
        formatCost(25.5, {
          lang: "sv",
          number: { locale: "sv" },
          currency: "SEK",
          decimals: 2,
        }).text,
      ),
    ).toBe("25,50 kr");
  });

  it("shows a real zero", () => {
    expect(
      norm(
        formatCost(0, { lang: "sv", number: { locale: "sv" }, currency: "SEK" })
          .text,
      ),
    ).toBe("0 kr");
  });
});

describe("numericEntityState / entityUnit", () => {
  const hass = makeHass({
    sensors: {
      "sensor.value": { state: "12.5", unit: "SEK" },
      "sensor.zero": { state: "0" },
      "sensor.unavailable": { state: "unavailable" },
      "sensor.unknown": { state: "unknown" },
      "sensor.text": { state: "abc" },
    },
  });

  it.each(NUMERIC_CASES)(
    "reads entity state $input as $expected",
    ({ input, expected }) => {
      expect(
        numericEntityState(
          makeHass({ sensors: { "sensor.x": { state: input } } }),
          "sensor.x",
        ),
      ).toBe(expected);
    },
  );

  it("reads a number and a real zero", () => {
    expect(numericEntityState(hass, "sensor.value")).toBe(12.5);
    expect(numericEntityState(hass, "sensor.zero")).toBe(0);
    expect(entityUnit(hass, "sensor.value")).toBe("SEK");
  });

  it("treats missing, unavailable, unknown and non-numeric as no value", () => {
    for (const id of [
      "sensor.unavailable",
      "sensor.unknown",
      "sensor.text",
      "sensor.missing",
    ]) {
      expect(numericEntityState(hass, id)).toBeUndefined();
    }
    expect(numericEntityState(hass, undefined)).toBeUndefined();
    expect(numericEntityState(undefined, "sensor.value")).toBeUndefined();
  });
});

describe("isCostKey", () => {
  it("accepts catalog keys and rejects prototype props", () => {
    expect(isCostKey("month")).toBe(true);
    expect(isCostKey("start")).toBe(true);
    expect(isCostKey("toString")).toBe(false);
    expect(isCostKey(undefined)).toBe(false);
  });
});

describe("withCosts", () => {
  it("folds the cost displays and their entities into the state", () => {
    const s = {
      entities: { thermostat: "climate.t" },
    } as unknown as SaunaState;
    const merged = withCosts(s, {
      costs: { month: { text: "13 kr" } },
      entities: { costMonth: "sensor.total" },
    });
    expect(norm(merged.costs?.month?.text ?? "")).toBe("13 kr");
    expect(merged.entities).toEqual({
      thermostat: "climate.t",
      costMonth: "sensor.total",
    });
  });
});

describe("CostsController", () => {
  const total = "sensor.sauna_cost_total";
  const month = "sensor.sauna_cost_month";
  const totalHass = (callWS?: Hass["callWS"]): Hass =>
    makeHass({ sensors: { [total]: { state: "100", unit: "SEK" } }, callWS });

  it("shows start and total from their sensors, with more-info entities", () => {
    const c = new CostsController(() => {});
    const hass = makeHass({
      sensors: {
        [total]: { state: "100", unit: "SEK" },
        "sensor.start": { state: "25", unit: "SEK" },
      },
    });
    c.sync(
      hass,
      { entities: { total, start: "sensor.start" } },
      new Set(["start", "total"]),
      "sv",
    );
    expect(norm(c.snapshot.costs.total?.text ?? "")).toBe("100 kr");
    expect(norm(c.snapshot.costs.start?.text ?? "")).toBe("25 kr");
    expect(c.snapshot.entities[costEntityKey("start")]).toBe("sensor.start");
    expect(c.snapshot.entities[costEntityKey("total")]).toBe(total);
    c.dispose();
  });

  it("does not look up a figure that is not visible", () => {
    const c = new CostsController(() => {});
    const hass = makeHass({
      sensors: {
        [total]: { state: "100", unit: "SEK" },
        "sensor.start": { state: "25", unit: "SEK" },
      },
    });
    c.sync(
      hass,
      { entities: { total, start: "sensor.start" } },
      new Set(),
      "sv",
    );
    expect(c.snapshot).toEqual({ costs: {}, entities: {} });
    c.dispose();
  });

  it.each(COST_KEYS.filter((k) => k !== "start" && k !== "total"))(
    "shows a hidden period only when visible: %s",
    async (key) => {
      const ws = deferredWS();
      const c = new CostsController(() => {});
      c.sync(totalHass(ws.callWS), { entities: { total } }, new Set(), "sv");
      expect(ws.calls()).toBe(0); // not shown → not fetched
      c.sync(
        totalHass(ws.callWS),
        { entities: { total } },
        new Set([key]),
        "sv",
      );
      expect(ws.calls()).toBe(1);
      ws.resolve(0, { change: 2 });
      await flush();
      expect(norm(c.snapshot.costs[key]?.text ?? "")).toBe("2 kr");
      c.dispose();
    },
  );

  it.each(Object.entries(COST_PERIODS))(
    "asks statistics for %s over its period",
    (key, period) => {
      const ws = deferredWS();
      const c = new CostsController(() => {});
      c.sync(
        totalHass(ws.callWS),
        { entities: { total } },
        new Set([key as CostPeriodKey]),
        "sv",
      );
      const msg = ws.lastMessage();
      expect(msg).toMatchObject({
        type: "recorder/statistic_during_period",
        statistic_id: total,
        types: ["change"],
      });
      if ("calendar" in period) {
        expect(msg.calendar).toEqual({ period: period.calendar });
      } else if ("days" in period) {
        expect(msg.rolling_window).toEqual({ duration: { days: period.days } });
      }
      c.dispose();
    },
  );

  it("shows a real zero from statistics", async () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(
      totalHass(ws.callWS),
      { entities: { total } },
      new Set(["month"]),
      "sv",
    );
    ws.resolve(0, { change: 0 });
    await flush();
    expect(norm(c.snapshot.costs.month?.text ?? "")).toBe("0 kr");
    c.dispose();
  });

  it("shows an own period sensor instead of statistics", () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(
      makeHass({
        sensors: {
          [total]: { state: "100", unit: "SEK" },
          [month]: { state: "12", unit: "SEK" },
        },
        callWS: ws.callWS,
      }),
      { entities: { total, month } },
      new Set(["month"]),
      "sv",
    );
    expect(ws.calls()).toBe(0);
    expect(norm(c.snapshot.costs.month?.text ?? "")).toBe("12 kr");
    expect(c.snapshot.entities[costEntityKey("month")]).toBe(month);
    c.dispose();
  });

  it("shows a real zero from an own sensor", () => {
    const c = new CostsController(() => {});
    c.sync(
      makeHass({ sensors: { [month]: { state: "0", unit: "SEK" } } }),
      { entities: { month } },
      new Set(["month"]),
      "sv",
    );
    expect(norm(c.snapshot.costs.month?.text ?? "")).toBe("0 kr");
    c.dispose();
  });

  it("omits an unavailable own sensor instead of falling back", () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(
      makeHass({
        sensors: {
          [total]: { state: "100", unit: "SEK" },
          [month]: { state: "unavailable" },
        },
        callWS: ws.callWS,
      }),
      { entities: { total, month } },
      new Set(["month"]),
      "sv",
    );
    expect(ws.calls()).toBe(0); // the chosen sensor is the source
    expect(c.snapshot.costs.month).toBeUndefined();
    c.dispose();
  });

  it("shows nothing without a source", () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(makeHass({ callWS: ws.callWS }), {}, new Set(["month"]), "sv");
    expect(ws.calls()).toBe(0);
    expect(c.snapshot.costs).toEqual({});
    expect(c.snapshot.entities).toEqual({});
    c.dispose();
  });

  it("shows nothing when the total is unavailable", () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(
      makeHass({
        sensors: { [total]: { state: "unavailable" } },
        callWS: ws.callWS,
      }),
      { entities: { total } },
      new Set(["month"]),
      "sv",
    );
    expect(ws.calls()).toBe(0);
    expect(c.snapshot.costs.month).toBeUndefined();
    c.dispose();
  });

  it("omits a negative amount from an own sensor", () => {
    const c = new CostsController(() => {});
    c.sync(
      makeHass({ sensors: { [month]: { state: "-5", unit: "SEK" } } }),
      { entities: { month } },
      new Set(["month"]),
      "sv",
    );
    expect(c.snapshot.costs.month).toBeUndefined();
    c.dispose();
  });

  it("omits a negative change from statistics", async () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(
      totalHass(ws.callWS),
      { entities: { total } },
      new Set(["month"]),
      "sv",
    );
    ws.resolve(0, { change: -5 });
    await flush();
    expect(c.snapshot.costs.month).toBeUndefined();
    c.dispose();
  });

  it("keeps nothing when the statistics call fails", async () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    c.sync(
      totalHass(ws.callWS),
      { entities: { total } },
      new Set(["month"]),
      "sv",
    );
    ws.reject(0, new Error("boom"));
    await flush();
    expect(c.snapshot.costs.month).toBeUndefined();
    c.dispose();
  });

  it("ignores a late answer for an older total", async () => {
    const ws = deferredWS();
    const c = new CostsController(() => {});
    const now = 1_000_000;
    c.sync(
      totalHass(ws.callWS),
      { entities: { total } },
      new Set(["month"]),
      "sv",
      now,
    );
    const moved = makeHass({
      sensors: { [total]: { state: "120", unit: "SEK" } },
      callWS: ws.callWS,
    });
    c.sync(
      moved,
      { entities: { total } },
      new Set(["month"]),
      "sv",
      now + 20_000,
    );
    expect(ws.calls()).toBe(1); // waits while the first is out
    ws.resolve(0, { change: 5 }); // the old total's answer arrives late
    await flush();
    expect(c.snapshot.costs.month).toBeUndefined();
    ws.resolve(1, { change: 20 });
    await flush();
    expect(norm(c.snapshot.costs.month?.text ?? "")).toBe("20 kr");
    c.dispose();
  });

  it("formats with the configured currency, decimals and visibility", () => {
    const c = new CostsController(() => {});
    const hass = makeHass({
      sensors: { [month]: { state: "12.5", unit: "SEK" } },
    });
    const opts = (
      currency?: string,
      showCurrency?: boolean,
      decimals?: number,
    ) => ({
      entities: { month },
      currency,
      showCurrency,
      decimals,
    });
    c.sync(hass, opts(undefined, undefined, 2), new Set(["month"]), "sv");
    expect(norm(c.snapshot.costs.month!.text)).toBe("12,50 kr");
    c.sync(hass, opts("USD"), new Set(["month"]), "sv");
    expect(norm(c.snapshot.costs.month!.text)).toBe("13 US$");
    c.sync(hass, opts("mynt"), new Set(["month"]), "sv");
    expect(c.snapshot.costs.month!.text).toBe("13 mynt");
    c.sync(hass, opts("kronor"), new Set(["month"]), "sv");
    expect(c.snapshot.costs.month!.text).toBe("13 kronor");
    c.sync(hass, opts(undefined, false), new Set(["month"]), "sv");
    expect(c.snapshot.costs.month!.text).toBe("13");
    c.dispose();
  });
});
