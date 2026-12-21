import { describe, it, expect, afterEach, vi } from "vitest";
import {
  MonthTableController,
  buildMonthRows,
  periodWindowStart,
  type MonthSources,
} from "../src/utils/month-table";
import { SaunaCard } from "../src/sauna-card";
import type { Hass, HassEntityState, MonthTablePeriod } from "../src/types";

const TZ = "Europe/Stockholm";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 16, 12);
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const sources: MonthSources = {
  sessions: { statisticId: "s.visits" },
  energy: { statisticId: "s.energy" },
  cost: { statisticId: "s.cost" },
  sauna_time: { statisticId: "s.time" },
};

const periods: MonthTablePeriod[] = ["month", "week"];

describe("statistics that begin inside a period (rows)", () => {
  for (const period of periods) {
    const cur = periodWindowStart(NOW, 1, period, TZ);
    const prev = periodWindowStart(NOW, 2, period, TZ);
    const starts: Array<[string, number | undefined, number | undefined]> = [
      ["before the period", cur - 5 * DAY, undefined],
      ["exactly at its start", cur, undefined],
      ["inside it", cur + 3 * DAY, cur + 3 * DAY],
      ["missing", undefined, undefined],
    ];
    for (const [name, first, marked] of starts) {
      it(`${period}: a statistic starting ${name}`, () => {
        const rows = buildMonthRows(
          { "s.visits": [{ start: cur, change: 43 }] },
          sources,
          5,
          NOW,
          TZ,
          period,
          first === undefined ? {} : { "s.visits": first },
        );
        expect(rows[0].values.sessions).toBe(43);
        expect(rows[0].since?.sessions).toBe(marked);
      });
      it(`${period}: an own period sensor is never marked (${name})`, () => {
        const rows = buildMonthRows(
          { "s.visits": [{ start: cur, change: 43 }] },
          {
            ...sources,
            sessions: { statisticId: "s.visits", currentId: "x", current: 3 },
          },
          5,
          NOW,
          TZ,
          period,
          first === undefined ? {} : { "s.visits": first },
        );
        expect(rows[0].values.sessions).toBe(3);
        expect(rows[0].since?.sessions).toBeUndefined();
      });
    }

    it(`${period}: marks the period the data begins in, not later ones`, () => {
      const first = prev + 2 * DAY;
      const rows = buildMonthRows(
        {
          "s.visits": [
            { start: cur, change: 2 },
            { start: prev, change: 40 },
          ],
        },
        sources,
        5,
        NOW,
        TZ,
        period,
        { "s.visits": first },
      );
      expect(rows.map((r) => r.since?.sessions)).toEqual([undefined, first]);
    });

    it(`${period}: columns start at different times in one row`, () => {
      const rows = buildMonthRows(
        {
          "s.visits": [{ start: cur, change: 3 }],
          "s.energy": [{ start: cur, change: 40 }],
          "s.cost": [{ start: cur, change: 60 }],
        },
        sources,
        5,
        NOW,
        TZ,
        period,
        {
          "s.visits": cur + DAY,
          "s.energy": cur - DAY,
          "s.cost": cur + 2 * DAY,
        },
      );
      expect(rows[0].since).toEqual({
        sessions: cur + DAY,
        cost: cur + 2 * DAY,
        cost_per_session: cur + 2 * DAY,
      });
    });

    it(`${period}: cost per session is marked when only visits are`, () => {
      const rows = buildMonthRows(
        {
          "s.visits": [{ start: cur, change: 3 }],
          "s.cost": [{ start: cur, change: 60 }],
        },
        sources,
        5,
        NOW,
        TZ,
        period,
        { "s.visits": cur + DAY, "s.cost": cur },
      );
      expect(rows[0].since?.cost).toBeUndefined();
      expect(rows[0].since?.cost_per_session).toBe(cur + DAY);
    });
  }

  it("reads the period start in Home Assistant's zone", () => {
    // Midnight 1 Dec in Stockholm is 23:00 UTC on 30 Nov.
    const start = Date.UTC(2026, 10, 30, 23);
    const row = (first: number) =>
      buildMonthRows(
        { "s.visits": [{ start, change: 1 }] },
        sources,
        5,
        Date.UTC(2026, 11, 10),
        TZ,
        "month",
        { "s.visits": first },
      )[0];
    expect(row(start).since).toBeUndefined();
    expect(row(start - HOUR).since).toBeUndefined();
    expect(row(start + HOUR).since?.sessions).toBe(start + HOUR);
  });
});

describe("looking up where statistics begin", () => {
  const cur = periodWindowStart(Date.now(), 1, "month", TZ);
  const sync = { sessions: { statisticId: "s.visits" } } as MonthSources;

  // The recorder as the lookup sees it: the table call carries `units`, the
  // lookup's month, day and hour calls narrow down to `first`.
  const made = (opts: {
    first: number | undefined;
    tableRows: number[] | ((from: number) => number[]);
    gap?: [number, number];
    failMonth?: () => boolean;
  }) => {
    const calls: Array<Record<string, unknown>> = [];
    const hass = {
      states: {},
      config: { time_zone: TZ },
      callWS: async (m: Record<string, unknown>) => {
        calls.push(m);
        if ("units" in m) {
          return {
            "s.visits": (typeof opts.tableRows === "function"
              ? opts.tableRows(Date.parse(String(m.start_time)))
              : opts.tableRows
            ).map((start) => ({ start, change: 43 })),
          };
        }
        if (m.period === "month" && opts.failMonth?.()) throw new Error("boom");
        if (opts.first === undefined) return {};
        const f = opts.first;
        const start =
          m.period === "month"
            ? f - (f % DAY) - 3 * DAY
            : m.period === "day"
              ? f - (f % DAY)
              : f;
        // Rows only exist from the data's start; a query from later sees the
        // first row of its own range, as the recorder does.
        const from = Date.parse(String(m.start_time));
        let row = Math.max(start, from);
        // A hole in the hourly rows (Home Assistant was down): the first row
        // after it.
        if (opts.gap && row >= opts.gap[0] && row < opts.gap[1]) {
          row = opts.gap[1];
        }
        return { "s.visits": [{ start: row, change: 0 }] };
      },
    } as unknown as Hass;
    return { calls, hass, lookups: () => calls.filter((m) => !("units" in m)) };
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0);
  };
  const first = Math.floor((cur + 9 * DAY) / HOUR) * HOUR + 5 * HOUR;

  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks from the statistic's own first hour and keeps it", async () => {
    vi.useFakeTimers();
    const { hass, lookups } = made({ first, tableRows: [cur] });
    const c = new MonthTableController(() => {});
    c.sync(hass, sync, 5);
    await settle();
    expect(lookups().map((m) => m.period)).toEqual(["month", "day", "hour"]);
    expect(c.rows[0].since?.sessions).toBe(first);
    c.dispose();
  });

  it("does not mark an older statistic after the length changes", async () => {
    vi.useFakeTimers();
    const old = cur - 400 * DAY;
    const w5 = periodWindowStart(Date.now(), 5, "month", TZ);
    const w6 = periodWindowStart(Date.now(), 6, "month", TZ);
    const w7 = periodWindowStart(Date.now(), 7, "month", TZ);
    const { hass, lookups } = made({
      first: old,
      tableRows: (from) => [w7, w6, w5, cur].filter((r) => r >= from),
    });
    const c = new MonthTableController(() => {});
    c.sync(hass, sync, 5);
    await settle();
    expect(c.rows.map((r) => r.since?.sessions)).toEqual([
      undefined,
      undefined,
    ]);
    // A longer window shows older months: still no mark, and no second search.
    const n = lookups().length;
    c.sync(hass, sync, 7);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(c.rows.map((r) => r.start)).toEqual([cur, w5, w6, w7]);
    expect(c.rows.every((r) => r.since === undefined)).toBe(true);
    expect(lookups().length).toBe(n);
    c.dispose();
  });

  it("does not mark an old statistic whose first table row follows a gap", async () => {
    vi.useFakeTimers();
    const { hass } = made({
      first: cur - 200 * DAY,
      tableRows: [cur],
      gap: [cur, cur + 3 * HOUR],
    });
    const c = new MonthTableController(() => {});
    c.sync(hass, sync, 5);
    await settle();
    expect(c.rows[0].values.sessions).toBe(43);
    expect(c.rows[0].since).toBeUndefined();
    c.dispose();
  });

  it("shows the table unmarked when the lookup fails, and asks again", async () => {
    vi.useFakeTimers();
    let fail = true;
    const { hass } = made({ first, tableRows: [cur], failMonth: () => fail });
    const c = new MonthTableController(() => {});
    c.sync(hass, sync, 5);
    await settle();
    expect(c.rows[0].values.sessions).toBe(43);
    expect(c.rows[0].since).toBeUndefined();
    fail = false;
    c.sync(hass, sync, 6);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(c.rows[0].since?.sessions).toBe(first);
    c.dispose();
  });

  it("does not keep a 'no statistics' answer", async () => {
    vi.useFakeTimers();
    const { hass, lookups } = made({ first: undefined, tableRows: [cur] });
    const c = new MonthTableController(() => {});
    c.sync(hass, sync, 5);
    await settle();
    const n = lookups().length;
    c.sync(hass, sync, 6);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(lookups().length).toBeGreaterThan(n);
    expect(c.rows[0].since).toBeUndefined();
    c.dispose();
  });
});

describe("the cell in the card", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("writes the start under the value of the marked cell", async () => {
    const cur = periodWindowStart(Date.now(), 1, "month", TZ);
    const states: Record<string, HassEntityState> = {};
    for (const [id, st, unit] of [
      ["climate.t", "heat", ""],
      ["switch.p", "on", ""],
      ["sensor.records", "10", ""],
    ]) {
      states[id] = {
        entity_id: id,
        state: st,
        attributes: unit ? { unit_of_measurement: unit } : {},
      } as HassEntityState;
    }
    const hass = {
      states,
      entities: {},
      devices: {},
      locale: { language: "en" },
      config: { time_zone: TZ },
      callWS: async (m: Record<string, unknown>) =>
        !("units" in m)
          ? { "sensor.records": [{ start: cur + 9 * DAY - HOUR, change: 0 }] }
          : {
              "sensor.records": [{ start: cur, change: 43 }],
            },
    } as unknown as Hass;
    const card = new SaunaCard();
    card.setConfig({
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: {
        thermostat: "climate.t",
        power: "switch.p",
        records: "sensor.records",
      },
      dashboard_tiles: [],
      table: true,
    });
    document.body.appendChild(card);
    card.hass = hass;
    await card.updateComplete;
    await flush();
    await flush();
    await card.updateComplete;
    const rows = card.shadowRoot!.querySelectorAll("tbody tr");
    const note = rows[0].querySelector("td .since");
    expect(note?.textContent).toMatch(/^since /);
    expect(rows).toHaveLength(1);
    // Cells without a mark carry no note.
    expect(card.shadowRoot!.querySelectorAll(".since")).toHaveLength(1);
  });
});
