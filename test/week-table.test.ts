import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildMonthRows,
  MonthTableController,
  monthWindowStart,
  periodWindowStart,
  type MonthSources,
} from "../src/utils/month-table";
import { periodStart } from "../src/utils/statistics";
import { t } from "../src/i18n";
import { SaunaCard } from "../src/sauna-card";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import type { Hass, HassEntityState, SaunaCardConfig } from "../src/types";

// The week view of the statistics table: the same table and sources as the
// month view, with Home Assistant's calendar week as the period.

const TZ = "Europe/Stockholm";
const at = (iso: string): number => Date.parse(iso);

afterEach(() => {
  vi.useRealTimers();
});

describe("the week window", () => {
  it("agrees with the calendar tiles' week start", () => {
    // The week start the card's existing week tiles use, at a month boundary,
    // a year boundary and both sides of a DST shift.
    for (const iso of [
      "2026-06-17T10:00:00Z",
      "2026-01-02T10:00:00Z",
      "2025-12-31T23:30:00Z",
      "2026-03-25T12:00:00Z",
      "2026-03-31T12:00:00Z",
      "2026-10-22T12:00:00Z",
    ]) {
      const now = at(iso);
      expect(periodWindowStart(now, 1, "week", TZ)).toBe(
        periodStart({ calendar: "week" }, now, TZ),
      );
    }
  });

  it("is written by hand at the DST shift", () => {
    // Monday 23 March 2026 is CET (+01:00), Monday 30 March is CEST (+02:00).
    expect(periodWindowStart(at("2026-03-25T12:00:00Z"), 1, "week", TZ)).toBe(
      at("2026-03-22T23:00:00Z"),
    );
    expect(periodWindowStart(at("2026-04-01T10:00:00Z"), 1, "week", TZ)).toBe(
      at("2026-03-29T22:00:00Z"),
    );
    // Three weeks back from 30 March is 9 March, still winter time.
    expect(periodWindowStart(at("2026-04-01T10:00:00Z"), 4, "week", TZ)).toBe(
      at("2026-03-08T23:00:00Z"),
    );
  });

  it("steps whole weeks across a year boundary", () => {
    // The week of 2 January 2026 starts on 29 December 2025.
    expect(periodWindowStart(at("2026-01-02T10:00:00Z"), 1, "week", TZ)).toBe(
      at("2025-12-28T23:00:00Z"),
    );
    expect(periodWindowStart(at("2026-01-02T10:00:00Z"), 4, "week", TZ)).toBe(
      at("2025-12-07T23:00:00Z"),
    );
  });

  it("keeps the month window as it was", () => {
    const now = at("2026-06-17T10:00:00Z");
    // Five months including June is February, at 00:00 CET.
    expect(monthWindowStart(now, 5, TZ)).toBe(at("2026-01-31T23:00:00Z"));
    expect(periodWindowStart(now, 5, "month", TZ)).toBe(
      monthWindowStart(now, 5, TZ),
    );
  });
});

describe("week rows", () => {
  const sources: MonthSources = {
    sessions: { statisticId: "s.total" },
    energy: {},
    sauna_time: {},
  };
  const WEEK4 = at("2026-03-08T23:00:00Z"); // 9 March, CET
  const WEEK3 = at("2026-03-15T23:00:00Z"); // 16 March
  const WEEK2 = at("2026-03-22T23:00:00Z"); // 23 March
  const WEEK1 = at("2026-03-29T22:00:00Z"); // 30 March, CEST
  const now = at("2026-04-01T10:00:00Z");

  it("merges Home Assistant's local-midnight rows across DST, newest first", () => {
    const rows = buildMonthRows(
      {
        "s.total": [
          { start: "2026-03-23T00:00:00+01:00", change: 1 },
          { start: "2026-03-30T00:00:00+02:00", change: 2 },
        ],
      },
      sources,
      4,
      now,
      TZ,
      "week",
    );
    expect(rows.map((r) => r.start)).toEqual([WEEK1, WEEK2]);
    expect(rows.map((r) => r.values.sessions)).toEqual([2, 1]);
    expect(rows[0].partial).toBe(true);
    expect(rows[1].partial).toBe(false);
  });

  it("keeps a week that spans a year boundary as one row", () => {
    const start = at("2025-12-28T23:00:00Z"); // 29 December 2025
    const jan = at("2026-01-02T10:00:00Z");
    expect(periodStart({ calendar: "month" }, jan, TZ)).not.toBe(start);
    const rows = buildMonthRows(
      { "s.total": [{ start, change: 3 }] },
      sources,
      4,
      jan,
      TZ,
      "week",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      start,
      partial: true,
      values: { sessions: 3 },
    });
  });

  it("leaves out an empty row and limits the window", () => {
    const res = {
      "s.total": [
        { start: WEEK1, change: 1 },
        { start: WEEK2, change: null },
        { start: WEEK3, change: 3 },
        { start: WEEK4, change: 4 },
      ],
    };
    const rows = buildMonthRows(res, sources, 4, now, TZ, "week");
    expect(rows).toHaveLength(3);
    // The current week (30 March) is the newest and marked partial.
    expect(rows[0]).toMatchObject({ start: WEEK1, partial: true });
    expect(buildMonthRows(res, sources, 2, now, TZ, "week")).toHaveLength(2);
  });

  it("follows the own week sensor's source rule in the current week", () => {
    const set = (
      currentId: string | undefined,
      current: number | undefined,
    ): MonthSources => ({
      ...sources,
      sessions: { statisticId: "s.total", currentId, current },
    });
    const res = { "s.total": [{ start: WEEK1, change: 2 }] };
    expect(
      buildMonthRows(res, set(undefined, undefined), 4, now, TZ, "week")[0]
        .values.sessions,
    ).toBe(2);
    expect(
      buildMonthRows(res, set("sensor.month", 7), 4, now, TZ, "week")[0].values
        .sessions,
    ).toBe(7);
    // Set but unreadable: no cell, never the statistic.
    expect(
      buildMonthRows(
        res,
        set("sensor.month", undefined),
        4,
        now,
        TZ,
        "week",
      )[0],
    ).toBeUndefined();
  });
});

describe("the week controller", () => {
  const sources: MonthSources = {
    sessions: { statisticId: "s.total" },
    energy: {},
    sauna_time: {},
  };

  const deferredWS = (): {
    callWS: NonNullable<Hass["callWS"]>;
    resolve: (i: number, value: unknown) => void;
    calls: () => number;
    lastMessage: () => Record<string, unknown>;
  } => {
    const pending: Array<{
      resolve: (v: unknown) => void;
      msg: Record<string, unknown>;
    }> = [];
    const mock = vi.fn((msg: Record<string, unknown>) =>
      // The start-of-statistics lookup (no units) is not one of the table's calls.
      !("units" in msg)
        ? Promise.resolve({})
        : new Promise((resolve) => pending.push({ resolve, msg })),
    );
    return {
      callWS: mock as unknown as NonNullable<Hass["callWS"]>,
      resolve: (i, value) => pending[i].resolve(value),
      calls: () => pending.length,
      lastMessage: () => pending.at(-1)!.msg,
    };
  };
  const hass = (callWS: Hass["callWS"], timeZone = TZ): Hass =>
    ({
      states: {},
      entities: {},
      devices: {},
      locale: { language: "en" },
      config: { time_zone: timeZone },
      callWS,
    }) as unknown as Hass;
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it("asks the recorder for weeks from the window start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    c.sync(hass(ws.callWS), sources, 4, "week");
    expect(ws.lastMessage()).toMatchObject({
      type: "recorder/statistics_during_period",
      period: "week",
      // 25 May 2026, CEST: four weeks including this one.
      start_time: "2026-05-24T22:00:00.000Z",
      statistic_ids: ["s.total"],
    });
    c.dispose();
  });

  it("refetches when the period changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    c.sync(hass(ws.callWS), sources, 4, "month");
    ws.resolve(0, {
      "s.total": [{ start: monthWindowStart(Date.now(), 1, TZ), change: 2 }],
    });
    await flush();
    expect(c.rows).toHaveLength(1);
    c.sync(hass(ws.callWS), sources, 4, "week");
    expect(ws.calls()).toBe(2);
    c.dispose();
  });

  it("refetches at a week shift with no hass update", async () => {
    vi.useFakeTimers();
    // Sunday 21 June 2026, 23:59:30 in Stockholm (explicit, so the process's
    // own zone cannot move the instant to another day).
    vi.setSystemTime(at("2026-06-21T21:59:30Z"));
    const ws = deferredWS();
    const c = new MonthTableController(() => {});
    c.sync(hass(ws.callWS), sources, 4, "week");
    const start = periodWindowStart(Date.now(), 1, "week", TZ);
    ws.resolve(0, { "s.total": [{ start, change: 2 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.rows).toHaveLength(1);

    // Monday begins a new week with no input: the old week's rows go before
    // the new answer.
    // Monday 22 June, 00:04:30 in Stockholm.
    vi.setSystemTime(at("2026-06-21T22:04:30Z"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(c.rows).toEqual([]);
    expect(ws.calls()).toBe(2);
    const monday = periodWindowStart(Date.now(), 1, "week", TZ);
    ws.resolve(1, { "s.total": [{ start: monday, change: 3 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.rows[0]).toMatchObject({ start: monday, partial: true });
    c.dispose();
  });
});

describe("the week table in the card", () => {
  const mounted: HTMLElement[] = [];
  afterEach(() => {
    for (const el of mounted.splice(0)) el.remove();
    vi.useRealTimers();
  });
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  const makeHass = (
    callWS: Hass["callWS"],
    extra: Record<string, [string, string?]> = {},
  ): Hass => {
    const states: Record<string, HassEntityState> = {};
    for (const [id, state, unit] of [
      ["climate.t", "heat", undefined],
      ["switch.p", "on", undefined],
      ["sensor.records", "42", undefined],
      ["sensor.energy", "100", "kWh"],
      ["sensor.bathing", "5", "h"],
      ["sensor.cost", "50", "USD"],
      ...Object.entries(extra).map(
        ([id, [state, unit]]) => [id, state, unit] as const,
      ),
    ] as const) {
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
      config: { time_zone: TZ, currency: "SEK" },
      callWS,
    } as unknown as Hass;
  };

  const deferredWS = () => {
    const pending: Array<{
      resolve: (v: unknown) => void;
      msg: Record<string, unknown>;
    }> = [];
    const mock = vi.fn((msg: Record<string, unknown>) =>
      // The start-of-statistics lookup (no units) is not one of the table's calls.
      !("units" in msg)
        ? Promise.resolve({})
        : new Promise((resolve) => pending.push({ resolve, msg })),
    );
    return {
      callWS: mock as unknown as Hass["callWS"],
      resolve: (i: number, value: unknown) => pending[i].resolve(value),
      calls: () => pending.length,
      message: (i: number) => pending[i].msg,
    };
  };

  const mount = async (
    config: Partial<SaunaCardConfig>,
    callWS: Hass["callWS"],
    extraStates: Record<string, [string, string?]> = {},
  ): Promise<SaunaCard> => {
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: {
        thermostat: "climate.t",
        power: "switch.p",
        records: "sensor.records",
        energy: "sensor.energy",
        totalBathingHours: "sensor.bathing",
      },
      dashboard_tiles: [],
      table: true,
      ...config,
    });
    document.body.appendChild(card);
    mounted.push(card);
    card.hass = makeHass(callWS, extraStates);
    await flush();
    await card.updateComplete;
    return card;
  };

  const labels = (card: SaunaCard): string[] =>
    [...card.shadowRoot!.querySelectorAll("table.month-table tbody th")].map(
      (th) => th.textContent?.replace(/\s+/g, " ").trim() ?? "",
    );

  /** The current period's row by column key. */
  const cells = (card: SaunaCard): Record<string, string> => {
    const table = card.shadowRoot!.querySelector("table.month-table")!;
    const heads = [...table.querySelectorAll("thead th")].map(
      (th) => th.textContent?.trim() ?? "",
    );
    const row = [...table.querySelectorAll("tbody tr")].find((tr) =>
      tr.querySelector("th .partial"),
    );
    const out: Record<string, string> = {};
    [...(row?.querySelectorAll("td") ?? [])].forEach((td, i) => {
      const col = heads
        .map((h, j) => ({ h, j }))
        .find(({ h, j }) => j === i + 1 && h)?.h;
      if (col) out[col] = td.textContent?.replace(/\s+/g, " ").trim() ?? "";
    });
    return out;
  };

  /** Rendered tiles by their label. */
  const tiles = (card: SaunaCard): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const tile of card.shadowRoot!.querySelectorAll(".tile")) {
      out[tile.querySelector(".k")?.textContent?.trim() ?? ""] =
        tile.querySelector(".v")?.textContent?.replace(/\s+/g, " ").trim() ??
        "";
    }
    return out;
  };

  /** Answer every pending statistics request with the same series map. */
  const resolveStats = (
    ws: ReturnType<typeof deferredWS>,
    map: Record<string, unknown>,
  ): void => {
    for (let i = 0; i < ws.calls(); i++) {
      if (String(ws.message(i).type).includes("statistics_during_period"))
        ws.resolve(i, map);
    }
  };
  const settleCard = async (card: SaunaCard): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      await flush();
      await card.updateComplete;
    }
  };

  // Both period sensors set, with different values and cost currencies.
  const OWN_STATES: Record<string, [string, string?]> = {
    "sensor.w_sessions": ["7"],
    "sensor.m_sessions": ["3"],
    "sensor.w_energy": ["7", "kWh"],
    "sensor.m_energy": ["3", "kWh"],
    "sensor.w_cost": ["7", "EUR"],
    "sensor.m_cost": ["3", "SEK"],
    "sensor.w_time": ["7", "h"],
    "sensor.m_time": ["3", "h"],
  };
  const OWN_ENTITIES: Partial<SaunaCardConfig> = {
    session_entities: {
      week: "sensor.w_sessions",
      month: "sensor.m_sessions",
    },
    energy_entities: { week: "sensor.w_energy", month: "sensor.m_energy" },
    cost_entities: {
      week: "sensor.w_cost",
      month: "sensor.m_cost",
      total: "sensor.cost",
    },
    time_entities: { week: "sensor.w_time", month: "sensor.m_time" },
  };
  const ALL_COLUMNS: SaunaCardConfig["table_columns"] = [
    "sessions",
    "energy",
    "cost",
    "sauna_time",
  ];
  const TOTALS = {
    "sensor.records": [{ start: at("2026-06-14T22:00:00Z"), change: 4 }],
    "sensor.energy": [{ start: at("2026-06-14T22:00:00Z"), change: 12.5 }],
    "sensor.cost": [{ start: at("2026-06-14T22:00:00Z"), change: 50 }],
    "sensor.bathing": [{ start: at("2026-06-14T22:00:00Z"), change: 5 }],
  };

  it("takes the week sensor for the current week, not the month sensor", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const card = await mount(
      {
        table_period: "week",
        table_columns: ALL_COLUMNS,
        dashboard_tiles: [
          "sessions_week",
          "energy_week",
          "cost_week",
          "time_week",
        ],
        ...OWN_ENTITIES,
      },
      ws.callWS,
      OWN_STATES,
    );
    resolveStats(ws, TOTALS);
    await settleCard(card);
    // Hand-written: the week sensors, with the week cost's own currency.
    expect(cells(card)).toMatchObject({
      Sessions: "7",
      Energy: "7.0 kWh",
      Cost: "€7",
      "Sauna time": "7 h",
    });
    const shown = tiles(card);
    expect(shown[t("label.sessions_week", "en")]).toBe("7");
    expect(shown[t("label.cost_week", "en")]).toBe("€7");
  });

  it("does not put a month-only sensor in the current week", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const card = await mount(
      {
        table_period: "week",
        table_columns: ALL_COLUMNS,
        session_entities: { month: "sensor.m_sessions" },
        energy_entities: { month: "sensor.m_energy" },
        cost_entities: { month: "sensor.m_cost", total: "sensor.cost" },
        time_entities: { month: "sensor.m_time" },
      },
      ws.callWS,
      OWN_STATES,
    );
    resolveStats(ws, TOTALS);
    await settleCard(card);
    // Hand-written: the total's statistics, with the total cost in USD.
    expect(cells(card)).toMatchObject({
      Sessions: "4",
      Energy: "12.5 kWh",
      Cost: "$50",
      "Sauna time": "5 h",
    });
  });

  it("takes the month sensor in the month view", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const card = await mount(
      {
        table_columns: ALL_COLUMNS,
        dashboard_tiles: [
          "sessions_month",
          "energy_month",
          "cost_month",
          "time_month",
        ],
        ...OWN_ENTITIES,
      },
      ws.callWS,
      OWN_STATES,
    );
    resolveStats(ws, TOTALS);
    await settleCard(card);
    expect(cells(card)).toMatchObject({
      Sessions: "3",
      Energy: "3.0 kWh",
      Cost: "SEK 3",
      "Sauna time": "3 h",
    });
    expect(tiles(card)[t("label.cost_month", "en")]).toBe("SEK 3");
  });

  // Five weeks of visits, the newest this week.
  const WEEKS = [
    "2026-06-14T22:00:00Z",
    "2026-06-07T22:00:00Z",
    "2026-05-31T22:00:00Z",
    "2026-05-24T22:00:00Z",
    "2026-05-17T22:00:00Z",
  ].map((iso, i) => ({ start: at(iso), change: 5 - i }));

  it("shows four weeks by default, newest first, the current one partial", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const card = await mount({ table_period: "week" }, ws.callWS);
    ws.resolve(0, { "sensor.records": WEEKS });
    await flush();
    await card.updateComplete;
    const table = card.shadowRoot!.querySelector("table.month-table")!;
    expect(table.querySelector("caption")!.textContent).toContain(
      "Week by week",
    );
    expect(
      [...table.querySelectorAll("thead th")].map((th) =>
        th.textContent!.trim(),
      ),
    ).toEqual(["Week", "Sessions"]);
    expect(labels(card)).toEqual([
      "Jun 15, 2026 (so far)",
      "Jun 8, 2026",
      "Jun 1, 2026",
      "May 25, 2026",
    ]);
  });

  it("shows the configured number of weeks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const card = await mount(
      { table_period: "week", table_length: 2 },
      ws.callWS,
    );
    ws.resolve(0, { "sensor.records": WEEKS });
    await flush();
    await card.updateComplete;
    expect(labels(card)).toEqual(["Jun 15, 2026 (so far)", "Jun 8, 2026"]);
  });

  it("keeps the month view the default", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-06-17T10:00:00Z"));
    const ws = deferredWS();
    const card = await mount({}, ws.callWS);
    ws.resolve(0, {
      "sensor.records": [
        { start: at("2026-05-31T22:00:00Z"), change: 2 },
        { start: at("2026-04-30T22:00:00Z"), change: 1 },
      ],
    });
    await flush();
    await card.updateComplete;
    const table = card.shadowRoot!.querySelector("table.month-table")!;
    expect(table.querySelector("caption")!.textContent).toContain(
      "Month by month",
    );
    expect([...table.querySelectorAll("thead th")][0].textContent!.trim()).toBe(
      "Month",
    );
    expect(labels(card)).toEqual(["Jun 2026 (so far)", "May 2026"]);
  });
});

describe("the editor's week options", () => {
  const names = (cfg: Partial<SaunaCardConfig>): string[] => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", ...cfg });
    return (editor as unknown as { _schema(): Array<{ name: string }> })
      ._schema()
      .map((s) => s.name);
  };

  it("offers the period and one length field, whatever the period", () => {
    for (const cfg of [
      {},
      { table_period: "month" as const },
      { table_period: "week" as const },
    ]) {
      const n = names({ table: true, ...cfg });
      expect(n).toContain("table_period");
      expect(n).toContain("table_length");
      expect(n).toContain("table_columns");
    }
    expect(names({})).not.toContain("table_length");
  });

  it("limits the length field to the period's range", () => {
    const max = (cfg: Partial<SaunaCardConfig>): number | undefined => {
      const editor = new SaunaCardEditor();
      editor.setConfig({ type: "custom:sauna-card", table: true, ...cfg });
      return (
        editor as unknown as {
          _schema(): Array<{
            name: string;
            selector?: { number?: { max?: number } };
          }>;
        }
      )
        ._schema()
        .find((s) => s.name === "table_length")?.selector?.number?.max;
    };
    expect(max({})).toBe(36);
    expect(max({ table_period: "week" })).toBe(52);
  });

  it("does not bake a default length in, and keeps a chosen one", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", table: true });
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>): void =>
      (
        editor as unknown as { _valueChanged(e: CustomEvent): void }
      )._valueChanged(new CustomEvent("value-changed", { detail: { value } }));
    // The period's default is not saved: 5 months, 4 weeks.
    change({ type: "custom:sauna-card", table_length: 5 });
    expect("table_length" in emitted.at(-1)!).toBe(false);
    change({
      type: "custom:sauna-card",
      table_period: "week",
      table_length: 4,
    });
    expect(emitted.at(-1)!.table_period).toBe("week");
    expect("table_length" in emitted.at(-1)!).toBe(false);
    // An explicit length is kept in both periods.
    change({ type: "custom:sauna-card", table_length: 8 });
    expect(emitted.at(-1)!.table_length).toBe(8);
    change({
      type: "custom:sauna-card",
      table_period: "week",
      table_length: 6,
    });
    expect(emitted.at(-1)!.table_length).toBe(6);
  });

  it("drops a length the new period cannot hold, and keeps a valid one", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      table: true,
      table_period: "week",
      table_length: 40,
    });
    const emitted: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      emitted.push((e as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>): void =>
      (
        editor as unknown as { _valueChanged(e: CustomEvent): void }
      )._valueChanged(new CustomEvent("value-changed", { detail: { value } }));
    // 40 weeks is out of the month range: dropped, the month default applies.
    change({
      type: "custom:sauna-card",
      table_period: "month",
      table_length: 40,
    });
    expect(emitted.at(-1)!.table_period).toBeUndefined(); // month, the default
    expect(emitted.at(-1)!.table_length).toBeUndefined();
    // 3 is valid in both: it follows the switch.
    editor.setConfig({
      type: "custom:sauna-card",
      table: true,
      table_period: "week",
      table_length: 3,
    });
    change({
      type: "custom:sauna-card",
      table_period: "month",
      table_length: 3,
    });
    expect(emitted.at(-1)!.table_length).toBe(3);
  });

  it("rejects a bad period or a length out of the period's range", () => {
    const card = new SaunaCard();
    for (const bad of [
      { table_period: "year" },
      { table_length: 0 },
      { table_length: 37 }, // the month range
      { table_length: 53 },
      { table_length: 1.5 },
      { table_length: "4" },
      { table_period: "month", table_length: 37 },
    ]) {
      expect(() =>
        card.setConfig({ type: "custom:sauna-card", ...bad }),
      ).toThrow();
    }
    for (const good of [
      { table_period: "week", table_length: 52 },
      { table_period: "week", table_length: 37 },
      { table_period: "month", table_length: 36 },
    ]) {
      expect(() =>
        card.setConfig({ type: "custom:sauna-card", ...good }),
      ).not.toThrow();
    }
  });
});

describe("the table length across a period switch", () => {
  const made: SaunaCardEditor[] = [];
  afterEach(() => {
    for (const el of made.splice(0)) el.remove();
  });

  /** The value ha-form is given by render(): the full form data it sends back
   * unchanged when the user edits one field. */
  const formData = async (
    editor: SaunaCardEditor,
  ): Promise<Record<string, unknown>> => {
    if (!editor.isConnected) {
      document.body.appendChild(editor);
      made.push(editor);
    }
    editor.hass ??= {
      states: {},
      locale: { language: "en" },
    } as unknown as Hass;
    await editor.updateComplete;
    const form = editor.shadowRoot!.querySelector("ha-form") as
      | (HTMLElement & { data: Record<string, unknown> })
      | null;
    return { ...form!.data };
  };

  const emitted = (editor: SaunaCardEditor): SaunaCardConfig[] => {
    const out: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      out.push((e as CustomEvent).detail.config),
    );
    return out;
  };

  const change = (
    editor: SaunaCardEditor,
    value: Record<string, unknown>,
  ): void =>
    (
      editor as unknown as { _valueChanged(e: CustomEvent): void }
    )._valueChanged(new CustomEvent("value-changed", { detail: { value } }));

  it("saves no length when the shown default is carried across a switch", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card", table: true });
    const out = emitted(editor);
    const data = await formData(editor);
    // The form shows the month default; the user only switches the period.
    expect(data.table_period).toBe("month");
    expect(data.table_length).toBe(5);
    change(editor, { ...data, table_period: "week" });
    expect(out.at(-1)!.table_period).toBe("week");
    expect(out.at(-1)!.table_length).toBeUndefined();

    // And back from the week view, whose form shows 4.
    editor.setConfig(out.at(-1)!);
    const next = await formData(editor);
    expect(next.table_period).toBe("week");
    expect(next.table_length).toBe(4);
    change(editor, { ...next, table_period: "month" });
    expect(out.at(-1)!.table_length).toBeUndefined();
  });

  it("lets an explicit length follow two switches", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      table: true,
      table_period: "week",
      table_length: 3,
    });
    const out = emitted(editor);
    const data = await formData(editor);
    expect(data.table_length).toBe(3);
    change(editor, { ...data, table_period: "month" });
    expect(out.at(-1)!.table_length).toBe(3);

    editor.setConfig(out.at(-1)!);
    const next = await formData(editor);
    expect(next.table_period).toBe("month");
    change(editor, { ...next, table_period: "week" });
    expect(out.at(-1)!.table_length).toBe(3);
  });

  it("keeps an explicit value that equals the new period's default", async () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      table: true,
      table_period: "month",
      table_length: 4, // explicit months, not the month default
    });
    const out = emitted(editor);
    const data = await formData(editor);
    change(editor, { ...data, table_period: "week" });
    // 4 is the week default, but it was chosen: it follows.
    expect(out.at(-1)!.table_length).toBe(4);
  });

  it("clears 40 weeks on a switch to month from a period-only event", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      table: true,
      table_period: "week",
      table_length: 40,
    });
    const out = emitted(editor);
    change(editor, { type: "custom:sauna-card", table_period: "month" });
    expect(out.at(-1)!.table_length).toBeUndefined();
  });
});

describe("a partial period event keeps the chosen length", () => {
  it("keeps 5 weeks across months and back", () => {
    const editor = new SaunaCardEditor();
    editor.setConfig({
      type: "custom:sauna-card",
      table: true,
      table_period: "week",
      table_length: 5, // explicit, and the month default
    });
    const out: SaunaCardConfig[] = [];
    editor.addEventListener("config-changed", (e) =>
      out.push((e as CustomEvent).detail.config),
    );
    const change = (value: Record<string, unknown>): void =>
      (
        editor as unknown as { _valueChanged(e: CustomEvent): void }
      )._valueChanged(new CustomEvent("value-changed", { detail: { value } }));
    // Only the period key, as a partly rendered form can send.
    change({ type: "custom:sauna-card", table_period: "month" });
    expect(out.at(-1)!.table_length).toBe(5);
    editor.setConfig(out.at(-1)!);
    change({ type: "custom:sauna-card", table_period: "week" });
    expect(out.at(-1)!.table_length).toBe(5);
  });
});
