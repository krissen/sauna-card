import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { BADGE_ITEMS } from "../src/status";
import { t } from "../src/i18n";
import { formatCost } from "../src/utils/costs";
import {
  DEFAULT_MONTH_TABLE_MONTHS,
  MONTH_COLUMNS,
  MonthTableController,
  buildMonthRows,
  formatMonthValue,
  monthSources,
  monthTableColumns,
  monthWindowStart,
  type MonthSources,
} from "../src/utils/month-table";
import { SaunaCard } from "../src/sauna-card";
import { manualAdapter } from "../src/adapters/manual";
import type {
  Hass,
  HassEntityState,
  SaunaCardConfig,
  SaunaState,
} from "../src/types";

const TZ = "Europe/Stockholm";

interface HassOptions {
  callWS?: Hass["callWS"];
  timeZone?: string;
  states?: Record<string, [string, string?]>;
}

function makeHass(o: HassOptions = {}): Hass {
  const all: Record<string, [string, string?]> = {
    "climate.t": ["heat"],
    "switch.p": ["on"],
    "sensor.records": ["10"],
    "sensor.energy": ["100", "kWh"],
    "sensor.bathing": ["5", "h"],
    "sensor.cost": ["50", "SEK"],
    ...(o.states ?? {}),
  };
  const states: Record<string, HassEntityState> = {};
  for (const [id, [state, unit]] of Object.entries(all)) {
    states[id] = {
      entity_id: id,
      state,
      attributes: unit ? { unit_of_measurement: unit } : {},
    };
  }
  return {
    states,
    entities: {},
    devices: {},
    locale: { language: "en" },
    config: {
      ...(o.timeZone ? { time_zone: o.timeZone } : {}),
      currency: "SEK",
    },
    callWS: o.callWS,
  } as unknown as Hass;
}

const MANUAL: SaunaCardConfig = {
  type: "custom:sauna-card",
  integration: "manual",
  entity_map: {
    thermostat: "climate.t",
    power: "switch.p",
    records: "sensor.records",
    energy: "sensor.energy",
    totalBathingHours: "sensor.bathing",
  },
};

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function deferredWS(): {
  callWS: Hass["callWS"];
  resolve: (i: number, value: unknown) => void;
  reject: (i: number, err: unknown) => void;
  calls: () => number;
  lastMessage: () => Record<string, unknown>;
} {
  const pending: Array<{
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
    msg: Record<string, unknown>;
  }> = [];
  const mock = vi.fn((msg: Record<string, unknown>) =>
    // The start-of-statistics lookup (no units) is not one of the table's calls.
    !("units" in msg)
      ? Promise.resolve({})
      : new Promise((resolve, reject) => {
          pending.push({ resolve, reject, msg });
        }),
  );
  return {
    callWS: mock as unknown as Hass["callWS"],
    resolve: (i, value) => pending[i].resolve(value),
    reject: (i, err) => pending[i].reject(err),
    calls: () => pending.length,
    lastMessage: () => pending.at(-1)!.msg,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

const now = new Date(2026, 5, 17, 12).getTime();

describe("monthSources", () => {
  it("takes the same sources as the tiles (manual mapping)", () => {
    const hass = makeHass();
    const state = manualAdapter.readState(hass, MANUAL)!;
    const sources = monthSources(hass, state, {
      ...MANUAL,
      cost_entities: { total: "sensor.cost", month: "sensor.cost_month" },
    });
    expect(sources.sessions.statisticId).toBe("sensor.records");
    expect(sources.energy.statisticId).toBe("sensor.energy");
    expect(sources.energy.units).toEqual({ energy: "kWh" });
    expect(sources.sauna_time.statisticId).toBe("sensor.bathing");
    expect(sources.sauna_time.units).toEqual({ duration: "h" });
    expect(sources.cost?.statisticId).toBe("sensor.cost");
  });

  it("takes the Harvia adapter's entities", () => {
    const state = {
      integration: "harvia_sauna",
      deviceId: "d",
      serviceDeviceId: "d",
      available: true,
      status: "off",
      entities: {
        records: "sensor.records",
        energy: "sensor.energy",
        totalBathingHours: "sensor.bathing",
      },
    } as unknown as SaunaState;
    const sources = monthSources(makeHass(), state, {
      type: "custom:sauna-card",
    });
    expect(sources.sessions.statisticId).toBe("sensor.records");
    expect(sources.energy.statisticId).toBe("sensor.energy");
    expect(sources.sauna_time.statisticId).toBe("sensor.bathing");
  });

  it("lets an own total win and an own month sensor be the current value", () => {
    const hass = makeHass({
      states: {
        "sensor.own_total": ["20"],
        "sensor.own_month": ["3"],
        "sensor.own_energy": ["50", "kWh"],
      },
    });
    const state = manualAdapter.readState(hass, MANUAL)!;
    const sources = monthSources(hass, state, {
      ...MANUAL,
      session_entities: {
        total: "sensor.own_total",
        month: "sensor.own_month",
      },
      energy_entities: { month: "sensor.own_energy" },
    });
    expect(sources.sessions.statisticId).toBe("sensor.own_total");
    expect(sources.sessions.current).toBe(3);
    expect(sources.sessions.token).toBe("20");
    expect(sources.energy.statisticId).toBe("sensor.energy");
    expect(sources.energy.current).toBe(50); // own month sensor, in kWh
  });
});

describe("buildMonthRows", () => {
  const sources: MonthSources = {
    sessions: { statisticId: "s.total" },
    energy: { statisticId: "s.energy", units: { energy: "kWh" } },
    cost: { statisticId: "s.cost" },
    sauna_time: { statisticId: "s.time" },
  };
  const thisMonth = monthWindowStart(now, 1, TZ);
  const lastMonth = monthWindowStart(now, 2, TZ);
  const res = {
    "s.total": [
      { start: thisMonth, change: 4 },
      { start: lastMonth, change: 0 },
    ],
    "s.energy": [{ start: thisMonth, change: 12.5 }],
    "s.cost": [
      { start: thisMonth, change: 50 },
      { start: lastMonth, change: -5 }, // a correction
    ],
    "s.time": [],
  };

  it("merges the series into rows, newest first, current month partial", () => {
    const rows = buildMonthRows(res, sources, 12, now, TZ);
    expect(rows.map((r) => r.start)).toEqual([thisMonth, lastMonth]);
    expect(rows[0].partial).toBe(true);
    expect(rows[1].partial).toBe(false);
    expect(rows[0].values).toEqual({
      sessions: 4,
      energy: 12.5,
      cost: 50,
      cost_per_session: 12.5,
    });
    // A real zero is kept, the negative cost is left out, and the empty
    // sauna-time column never appears.
    expect(rows[1].values).toEqual({ sessions: 0 });
  });

  it("keeps a missing cell absent and drops a month with no values", () => {
    const rows = buildMonthRows(
      { "s.total": [{ start: thisMonth, change: 2 }] },
      sources,
      12,
      now,
      TZ,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].values.energy).toBeUndefined();
    expect(rows[0].values.cost_per_session).toBeUndefined();
  });

  it("needs both numbers for cost per visit, and visits above zero", () => {
    const rows = buildMonthRows(
      {
        "s.total": [{ start: thisMonth, change: 0 }],
        "s.cost": [{ start: thisMonth, change: 50 }],
      },
      sources,
      12,
      now,
      TZ,
    );
    expect(rows[0].values.cost_per_session).toBeUndefined();
  });

  it("limits the window and returns nothing when every row is empty", () => {
    expect(buildMonthRows(res, sources, 1, now, TZ)).toHaveLength(1);
    expect(buildMonthRows({}, sources, 12, now, TZ)).toEqual([]);
  });

  it("reads the month in Home Assistant's zone, not the browser's", () => {
    // 2026-06-30T23:30Z is July in Stockholm but still June in Los Angeles.
    const at = Date.parse("2026-06-30T23:30:00Z");
    expect(monthWindowStart(at, 1, "America/Los_Angeles")).not.toBe(
      monthWindowStart(at, 1, "Europe/Stockholm"),
    );
    for (const zone of ["America/Los_Angeles", "Europe/Stockholm"]) {
      const start = monthWindowStart(at, 1, zone);
      const rows = buildMonthRows(
        { "s.total": [{ start, change: 1 }] },
        sources,
        12,
        at,
        zone,
      );
      expect(rows[0].partial).toBe(true);
    }
  });
});

describe("MonthTableController", () => {
  const sources: MonthSources = {
    sessions: { statisticId: "s.total" },
    energy: { statisticId: "s.energy", units: { energy: "kWh" } },
    cost: { statisticId: "s.cost" },
    sauna_time: { statisticId: "s.time", units: { duration: "h" } },
  };

  it("asks once for every column", async () => {
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    c.sync(makeHass({ callWS: ws.callWS }), sources, 12);
    expect(ws.calls()).toBe(1);
    expect(ws.lastMessage()).toMatchObject({
      type: "recorder/statistics_during_period",
      period: "month",
      types: ["change"],
      units: { energy: "kWh", duration: "h" },
    });
    expect(ws.lastMessage().statistic_ids).toEqual([
      "s.cost",
      "s.energy",
      "s.time",
      "s.total",
    ]);
    const thisMonth = monthWindowStart(Date.now(), 1);
    ws.resolve(0, { "s.total": [{ start: thisMonth, change: 2 }] });
    await flush();
    expect(c.rows).toHaveLength(1);
    c.dispose();
  });

  it("makes no call at all when the table is off", () => {
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    c.sync(makeHass({ callWS: ws.callWS }), undefined, 12);
    expect(ws.calls()).toBe(0);
    c.dispose();
  });

  it("drops a late answer from the previous source", async () => {
    vi.useFakeTimers();
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    const hass = makeHass({ callWS: ws.callWS });
    c.sync(hass, sources, 12);
    // The total moves: a new answer is wanted, the old request is still out.
    const moved = {
      ...sources,
      sessions: { statisticId: "s.total", token: "2" },
    };
    c.sync(hass, moved, 12);
    expect(ws.calls()).toBe(1);
    const thisMonth = monthWindowStart(Date.now(), 1);
    ws.resolve(0, { "s.total": [{ start: thisMonth, change: 99 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.rows).toEqual([]); // the old answer is not trusted
    // The replacement request waits out the request throttle.
    await vi.advanceTimersByTimeAsync(10_000);
    ws.resolve(1, { "s.total": [{ start: thisMonth, change: 2 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.rows[0].values.sessions).toBe(2);
    c.dispose();
  });

  it("keeps no rows when the call is rejected", async () => {
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    c.sync(makeHass({ callWS: ws.callWS }), sources, 12);
    ws.reject(0, new Error("boom"));
    await flush();
    expect(c.rows).toEqual([]);
    c.dispose();
  });

  it("refetches at a month shift with no hass update", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 30, 23, 59, 30));
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    const hass = makeHass({ callWS: ws.callWS });
    c.sync(hass, sources, 12);
    const thisMonth = monthWindowStart(Date.now(), 1);
    ws.resolve(0, { "s.total": [{ start: thisMonth, change: 2 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.rows).toHaveLength(1);

    // Cross into July with no input: the refresh notices the new period.
    vi.setSystemTime(new Date(2026, 6, 1, 0, 4, 30));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(c.rows).toEqual([]); // the June rows are gone before the answer
    expect(ws.calls()).toBe(2);
    const july = monthWindowStart(Date.now(), 1);
    ws.resolve(1, { "s.total": [{ start: july, change: 3 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.rows[0].start).toBe(july);
    expect(c.rows[0].partial).toBe(true);
    c.dispose();
  });
});

describe("the month table in the card", () => {
  const mountCard = async (
    config: Partial<SaunaCardConfig>,
    hass: Hass,
  ): Promise<SaunaCard> => {
    const card = new SaunaCard();
    card.setConfig({ type: "custom:sauna-card", ...config });
    document.body.appendChild(card);
    card.hass = hass;
    await card.updateComplete;
    return card;
  };

  it("renders a real table with caption, headers and a partial month", async () => {
    const ws = deferredWS();
    const hass = makeHass({
      callWS: ws.callWS as Hass["callWS"],
      timeZone: "America/New_York",
    });
    // The graph's history request answers at once; the statistics stay pending.
    const card = await mountCard(
      {
        integration: "manual",
        entity_map: MANUAL.entity_map,
        cost_entities: { total: "sensor.cost" },
        dashboard_tiles: [],
        table: true,
      },
      hass,
    );
    const thisMonth = monthWindowStart(Date.now(), 1, "America/New_York");
    const lastMonth = monthWindowStart(Date.now(), 2, "America/New_York");
    ws.resolve(0, {
      "sensor.records": [
        { start: thisMonth, change: 4 },
        { start: lastMonth, change: 2 },
      ],
      "sensor.cost": [{ start: thisMonth, change: 50 }],
    });
    await flush();
    await card.updateComplete;
    const table = card.shadowRoot!.querySelector("table.month-table")!;
    expect(table).toBeTruthy();
    expect(table.querySelector("caption")!.textContent).toContain(
      "Month by month",
    );
    expect(
      [...table.querySelectorAll("thead th")].map((th) =>
        th.textContent!.trim(),
      ),
    ).toEqual(["Month", "Sessions", "Cost"]);
    const rows = table.querySelectorAll("tbody tr");
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector("th .partial")).toBeTruthy();
    expect(rows[1].querySelector("th .partial")).toBeNull();
    // Explicit roles survive the narrow layout's display: block.
    expect(table.getAttribute("role")).toBe("table");
    expect(table.querySelector("thead")!.getAttribute("role")).toBe("rowgroup");
    expect(table.querySelector("thead th")!.getAttribute("role")).toBe(
      "columnheader",
    );
    expect(rows[0].getAttribute("role")).toBe("row");
    expect(rows[0].querySelector("th")!.getAttribute("role")).toBe("rowheader");
    expect(rows[0].querySelector("td")!.getAttribute("role")).toBe("cell");
    // An empty cell carries no label, so the narrow layout never prints
    // "Cost: " without a value.
    expect(rows[0].querySelectorAll("td")[1].getAttribute("data-label")).toBe(
      "Cost",
    );
    const emptyCost = rows[1].querySelectorAll("td")[1];
    expect(emptyCost.hasAttribute("data-label")).toBe(false);
    expect(emptyCost.textContent!.trim()).toBe("");
    document.body.removeChild(card);
  });

  it("makes no statistics call when the table is off", async () => {
    const ws = deferredWS();
    const card = await mountCard(
      {
        integration: "manual",
        entity_map: MANUAL.entity_map,
        dashboard_tiles: [],
      },
      makeHass({ callWS: ws.callWS as Hass["callWS"] }),
    );
    expect(ws.calls()).toBe(0);
    expect(card.shadowRoot!.querySelector(".month-table")).toBeNull();
    document.body.removeChild(card);
  });

  it("treats an empty column list as the default, not an empty table", () => {
    expect(monthTableColumns({})).toEqual(["sessions", "energy", "cost"]);
    expect(monthTableColumns({ table_columns: [] })).toEqual([
      "sessions",
      "energy",
      "cost",
    ]);
    expect(monthTableColumns({ table_columns: ["cost"] })).toEqual(["cost"]);
  });

  it("shows five months by default", () => {
    expect(DEFAULT_MONTH_TABLE_MONTHS).toBe(5);
  });

  it("offers the columns in the natural order", () => {
    expect(MONTH_COLUMNS).toEqual([
      "sessions",
      "energy",
      "cost",
      "cost_per_session",
      "sauna_time",
    ]);
  });
});

describe("month cells match the tiles", () => {
  const tr = (key: string, vars?: Record<string, string | number>): string =>
    t(key, "en", vars);
  const cost = {
    lang: "en",
    number: { locale: "en" },
    currency: "SEK",
    decimals: 0,
  };
  const base = {
    integration: "",
    // The card folds this in; English here so the comparisons are stable.
    numberDisplay: { locale: "en" },
    deviceId: "",
    serviceDeviceId: "",
    available: true,
    status: "off",
    entities: {},
  } as unknown as SaunaState;
  const VALUES = [0, 12.34, 1.999, 123456.789];
  const withUnit = (v: { text: string; unit?: string }): string =>
    `${v.text}${v.unit ? ` ${v.unit}` : ""}`;

  it.each(VALUES)("sessions %s matches sessions_month", (v) => {
    const tile = BADGE_ITEMS.sessions_month.value(
      { ...base, sessionStats: { month: v } },
      tr,
    )!;
    expect(
      formatMonthValue("sessions", v, {
        lang: "en",
        tr,
        number: { locale: "en" },
        cost,
      }),
    ).toBe(withUnit(tile));
  });

  it.each(VALUES)("energy %s matches energy_month", (v) => {
    const tile = BADGE_ITEMS.energy_month.value(
      { ...base, energyStats: { month: v } },
      tr,
    )!;
    expect(
      formatMonthValue("energy", v, {
        lang: "en",
        tr,
        number: { locale: "en" },
        cost,
      }),
    ).toBe(withUnit(tile));
  });

  it.each(VALUES)("sauna time %s matches time_month", (v) => {
    const tile = BADGE_ITEMS.time_month.value(
      { ...base, timeStats: { month: v } },
      tr,
    )!;
    expect(
      formatMonthValue("sauna_time", v, {
        lang: "en",
        tr,
        number: { locale: "en" },
        cost,
      }),
    ).toBe(withUnit(tile));
  });

  it.each(VALUES)("cost %s matches cost_month", (v) => {
    const shown = formatCost(v, cost);
    const tile = BADGE_ITEMS.cost_month.value(
      { ...base, costs: { month: shown } },
      tr,
    )!;
    expect(
      formatMonthValue("cost", v, {
        lang: "en",
        tr,
        number: { locale: "en" },
        cost,
      }),
    ).toBe(withUnit(tile));
    expect(
      formatMonthValue("cost_per_session", v, {
        lang: "en",
        tr,
        number: { locale: "en" },
        cost,
      }),
    ).toBe(shown.text);
  });

  it("writes the cells in the number format it is given", () => {
    // Not the runtime's: the display passed in decides mark and grouping.
    const opts = { lang: "en", tr, number: { locale: "en" }, cost };
    expect(formatMonthValue("sessions", 123456.789, opts)).toBe("123,457");
    expect(formatMonthValue("energy", 12.34, opts)).toBe("12.3 kWh");
  });

  it("never renders 60 minutes inside an hour", () => {
    expect(
      formatMonthValue("sauna_time", 1.999, {
        lang: "en",
        tr,
        number: { locale: "en" },
        cost,
      }),
    ).toBe("2 h");
  });

  it("leaves out a negative own month cost sensor, like the tile", () => {
    const rows = buildMonthRows(
      {},
      {
        sessions: {},
        energy: {},
        cost: { statisticId: "s.cost", current: -5 },
        sauna_time: {},
      },
      12,
      now,
      TZ,
    );
    expect(rows.some((r) => r.values.cost !== undefined)).toBe(false);
  });
});

describe("month table layout decision", () => {
  const mountWithTable = async (): Promise<SaunaCard> => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: MANUAL.entity_map,
      cost_entities: { month: "sensor.cost" },
      dashboard_tiles: [],
      table: true,
    });
    document.body.appendChild(card);
    // The tracker needs a callWS to fire; with only a current sensor the
    // fetch builds the rows without calling it.
    card.hass = makeHass({ callWS: vi.fn() as unknown as Hass["callWS"] });
    await card.updateComplete;
    // The controller's fetch resolves a microtask later, then re-renders.
    await flush();
    await card.updateComplete;
    return card;
  };

  it("uses the table when it fits and the month list when it does not", async () => {
    const card = await mountWithTable();
    const wrap = card.shadowRoot!.querySelector(".month-wrap") as HTMLElement;
    const table = wrap.querySelector("table")!;
    Object.defineProperty(wrap, "clientWidth", {
      value: 300,
      configurable: true,
    });
    Object.defineProperty(table, "scrollWidth", {
      value: 400,
      configurable: true,
    });
    const measure = () =>
      (card as unknown as { _measureMonthTable(): void })._measureMonthTable();
    measure();
    await card.updateComplete;
    expect(
      card
        .shadowRoot!.querySelector(".month-wrap")!
        .classList.contains("narrow"),
    ).toBe(true);
    // Measuring again at the same widths keeps the same answer (no flip-flop).
    measure();
    measure();
    await card.updateComplete;
    expect(
      card
        .shadowRoot!.querySelector(".month-wrap")!
        .classList.contains("narrow"),
    ).toBe(true);
    // Wider than the table needs: back to the table.
    Object.defineProperty(wrap, "clientWidth", {
      value: 500,
      configurable: true,
    });
    measure();
    await card.updateComplete;
    expect(
      card
        .shadowRoot!.querySelector(".month-wrap")!
        .classList.contains("narrow"),
    ).toBe(false);
    document.body.removeChild(card);
  });

  it("disconnects its ResizeObserver when the card is removed", async () => {
    const instances: Array<{ disconnected: boolean; observed: unknown[] }> = [];
    class FakeRO {
      disconnected = false;
      observed: unknown[] = [];
      private _cb: () => void;
      constructor(cb: () => void) {
        this._cb = cb;
        instances.push(this);
      }
      observe(el: unknown): void {
        this.observed.push(el);
      }
      disconnect(): void {
        this.disconnected = true;
      }
      fire(): void {
        this._cb();
      }
    }
    vi.stubGlobal("ResizeObserver", FakeRO);
    try {
      const card = await mountWithTable();
      expect(instances.length).toBe(1);
      expect(instances[0].observed.length).toBe(1);
      card.remove();
      expect(instances[0].disconnected).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects invalid month table options", () => {
    const card = new SaunaCard();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", table: "yes" }),
    ).toThrow();
    for (const months of [0, 37, 1.5, "x"]) {
      expect(() =>
        card.setConfig({
          type: "custom:sauna-card",
          table_length: months,
        }),
      ).toThrow();
    }
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        table_columns: ["nope"],
      }),
    ).toThrow();
    expect(() =>
      card.setConfig({ type: "custom:sauna-card", table_columns: "x" }),
    ).toThrow();
    expect(() =>
      card.setConfig({
        type: "custom:sauna-card",
        table: true,
        table_length: 5,
        table_columns: ["cost"],
      }),
    ).not.toThrow();
  });
});

describe("month table observer follows the element", () => {
  class FakeRO {
    static instances: FakeRO[] = [];
    disconnected = false;
    observed: Element[] = [];
    private _cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this._cb = cb;
      FakeRO.instances.push(this);
    }
    observe(el: Element): void {
      this.observed.push(el);
    }
    disconnect(): void {
      this.disconnected = true;
    }
    fire(width: number): void {
      this._cb(
        [{ contentRect: { width } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    static get active(): number {
      return FakeRO.instances.filter((i) => !i.disconnected).length;
    }
    static get current(): FakeRO {
      return FakeRO.instances.filter((i) => !i.disconnected).at(-1)!;
    }
  }

  const CONFIG: SaunaCardConfig = {
    type: "custom:sauna-card",
    integration: "manual",
    entity_map: MANUAL.entity_map,
    cost_entities: { month: "sensor.cost" },
    dashboard_tiles: [],
    table: true,
  };

  const mount = async (hass = makeHass()): Promise<SaunaCard> => {
    const card = new SaunaCard();
    card.setConfig(CONFIG);
    document.body.appendChild(card);
    card.hass = { ...hass, callWS: vi.fn() as unknown as Hass["callWS"] };
    await card.updateComplete;
    await flush();
    await card.updateComplete;
    return card;
  };

  const widths = (
    card: SaunaCard,
    container: number,
    content: number,
  ): void => {
    const wrap = card.shadowRoot!.querySelector(".month-wrap") as HTMLElement;
    Object.defineProperty(wrap, "clientWidth", {
      value: container,
      configurable: true,
    });
    Object.defineProperty(wrap.querySelector("table")!, "scrollWidth", {
      value: content,
      configurable: true,
    });
  };

  const narrow = async (card: SaunaCard): Promise<boolean> => {
    widths(card, 300, 400);
    FakeRO.current.fire(300);
    await card.updateComplete;
    return card
      .shadowRoot!.querySelector(".month-wrap")!
      .classList.contains("narrow");
  };

  const widenAndCheck = async (card: SaunaCard): Promise<boolean> => {
    widths(card, 500, 400);
    FakeRO.current.fire(500);
    await card.updateComplete;
    return card
      .shadowRoot!.querySelector(".month-wrap")!
      .classList.contains("narrow");
  };

  beforeEach(() => {
    FakeRO.instances = [];
    vi.stubGlobal("ResizeObserver", FakeRO);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows the table when table is turned off and on", async () => {
    const card = await mount();
    expect(FakeRO.active).toBe(1);
    expect(await narrow(card)).toBe(true);
    card.setConfig({ ...CONFIG, table: false });
    await card.updateComplete;
    expect(FakeRO.active).toBe(0);
    card.setConfig(CONFIG);
    await card.updateComplete;
    await flush();
    await card.updateComplete;
    expect(FakeRO.active).toBe(1);
    expect(await narrow(card)).toBe(true);
    expect(await widenAndCheck(card)).toBe(false);
  });

  it("follows the table across a layout switch", async () => {
    const card = await mount();
    card.setConfig({ ...CONFIG, layout: "compact" });
    await card.updateComplete;
    expect(FakeRO.active).toBe(0);
    card.setConfig(CONFIG);
    await card.updateComplete;
    await flush();
    await card.updateComplete;
    expect(FakeRO.active).toBe(1);
    expect(await narrow(card)).toBe(true);
    expect(await widenAndCheck(card)).toBe(false);
  });

  it("follows the table across a disconnect and reconnect", async () => {
    const card = await mount();
    card.remove();
    expect(FakeRO.active).toBe(0);
    document.body.appendChild(card);
    await card.updateComplete;
    await flush();
    await card.updateComplete;
    expect(FakeRO.active).toBe(1);
    expect(await narrow(card)).toBe(true);
    expect(await widenAndCheck(card)).toBe(false);
  });

  it("follows the table when the rows go empty and come back", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 17, 12));
    const ws = deferredWS();
    const card = new SaunaCard();
    card.setConfig({ ...CONFIG, cost_entities: { total: "sensor.cost" } });
    document.body.appendChild(card);
    card.hass = makeHass({ callWS: ws.callWS as Hass["callWS"] });
    await card.updateComplete;
    const thisMonth = monthWindowStart(Date.now(), 1);
    ws.resolve(0, { "sensor.cost": [{ start: thisMonth, change: 5 }] });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(FakeRO.active).toBe(1);
    expect(await narrow(card)).toBe(true);

    // The next answer has no row: the table disappears and the observer goes.
    card.hass = {
      ...card.hass!,
      states: {
        ...card.hass!.states,
        "sensor.cost": { ...card.hass!.states["sensor.cost"], state: "150" },
      },
    };
    await card.updateComplete;
    await vi.advanceTimersByTimeAsync(10_000); // request throttle
    ws.resolve(1, { "sensor.cost": [] });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector(".month-wrap")).toBeNull();
    expect(FakeRO.active).toBe(0);

    // A row again: a new element, observed, and measuring works.
    card.hass = {
      ...card.hass!,
      states: {
        ...card.hass!.states,
        "sensor.cost": { ...card.hass!.states["sensor.cost"], state: "200" },
      },
    };
    await card.updateComplete;
    await vi.advanceTimersByTimeAsync(10_000);
    ws.resolve(2, { "sensor.cost": [{ start: thisMonth, change: 6 }] });
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
    expect(FakeRO.active).toBe(1);
    expect(await narrow(card)).toBe(true);
    expect(await widenAndCheck(card)).toBe(false);
  });

  it.each(["cost_decimals", "cost_currency", "show_cost_currency", "currency"])(
    "re-measures when %s changes the shown text",
    async (setting) => {
      const card = await mount();
      expect(await narrow(card)).toBe(true);
      widths(card, 500, 400); // would fit
      if (setting === "currency") {
        // The own sensor has a unit, so make it unitless to see the HA currency.
        const cost = card.hass!.states["sensor.cost"];
        card.hass = {
          ...card.hass!,
          config: { ...card.hass!.config, currency: "EUR" },
          states: {
            ...card.hass!.states,
            "sensor.cost": { ...cost, attributes: {} },
          },
        };
      } else {
        card.setConfig({
          ...CONFIG,
          [setting]:
            setting === "cost_decimals"
              ? 2
              : setting === "show_cost_currency"
                ? false
                : "mynt",
        });
      }
      await card.updateComplete;
      expect(
        card
          .shadowRoot!.querySelector(".month-wrap")!
          .classList.contains("narrow"),
      ).toBe(false);
    },
  );
});
