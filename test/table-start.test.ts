import { describe, it, expect, afterEach } from "vitest";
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
  const made = (hourly: (m: Record<string, unknown>) => unknown) => {
    const calls: Array<Record<string, unknown>> = [];
    const hass = {
      states: {},
      config: { time_zone: TZ },
      callWS: async (m: Record<string, unknown>) => {
        calls.push(m);
        if (m.period === "hour") return hourly(m);
        return { "s.visits": [{ start: cur, change: 43 }] };
      },
    } as unknown as Hass;
    return { calls, hass };
  };

  it("asks once, with hourly rows, and keeps the answer", async () => {
    const { calls, hass } = made(() => ({
      "s.visits": [{ start: cur + 9 * DAY, change: 0 }],
    }));
    const c = new MonthTableController(() => {});
    c.sync(hass, { sessions: { statisticId: "s.visits" } } as MonthSources, 5);
    await flush();
    await flush();
    expect(calls.filter((m) => m.period === "hour")).toHaveLength(1);
    expect(calls.find((m) => m.period === "hour")).toMatchObject({
      statistic_ids: ["s.visits"],
      types: ["change"],
    });
    expect(c.rows[0].since?.sessions).toBe(cur + 9 * DAY);
    c.dispose();
  });

  it("shows the table unmarked when the lookup fails, and asks again later", async () => {
    let fail = true;
    const { calls, hass } = made(() => {
      if (fail) throw new Error("boom");
      return { "s.visits": [{ start: cur + DAY, change: 0 }] };
    });
    const c = new MonthTableController(() => {});
    c.sync(hass, { sessions: { statisticId: "s.visits" } } as MonthSources, 5);
    await flush();
    await flush();
    expect(c.rows[0].values.sessions).toBe(43);
    expect(c.rows[0].since).toBeUndefined();
    fail = false;
    // A second answer (a new window) asks again.
    c.sync(hass, { sessions: { statisticId: "s.visits" } } as MonthSources, 6);
    await flush();
    await flush();
    expect(calls.filter((m) => m.period === "hour").length).toBeGreaterThan(0);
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
        m.period === "hour"
          ? { "sensor.records": [{ start: cur + 9 * DAY, change: 0 }] }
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
