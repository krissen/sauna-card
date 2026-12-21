// Month-by-month (or week-by-week) table for the card: one recorder call for
// every column, with the same sources as the tiles for the same figure (own
// sensors, own totals, the integration's counters, the cost sensors). The rows
// feed a real table.
//
// The fetch runs through StatisticTracker: its identity (Home Assistant's
// calendar period), de-duplication, retry, refresh, stale-answer and reconnect
// rules are the ones every other statistics read uses.

import type {
  CostEntities,
  Hass,
  MonthTableColumn,
  MonthTablePeriod,
  SaunaCardConfig,
  SaunaState,
  NumberDisplay,
} from "../types";
import { StatisticTracker, periodStart, type FetchOutcome } from "./statistics";
import {
  formatCost,
  numericEntityState,
  type CostFormatOptions,
} from "./costs";
import { entityUnit, toKWh, toHours } from "./units";
import {
  formatDuration,
  formatEnergy,
  formatSessions,
  type TFn,
} from "../status";
import { zonedParts, zonedTimeToUtc } from "./time-zone";
import { numberDisplay } from "./number-format";

/** A column of the month table, in the natural order. */
export type MonthColumnKey = MonthTableColumn;

/** Months the table shows when the card does not say (the card allows 1-36). */
export const DEFAULT_MONTH_TABLE_MONTHS = 5;

/** Weeks the table shows when the card does not say (1-52, this week included). */
export const DEFAULT_MONTH_TABLE_WEEKS = 4;

/** Columns shown when the card does not say; an empty list means these too. */
export const DEFAULT_MONTH_TABLE_COLUMNS: readonly MonthColumnKey[] = [
  "sessions",
  "energy",
  "cost",
];

export const MONTH_COLUMNS: readonly MonthColumnKey[] = [
  "sessions",
  "energy",
  "cost",
  "cost_per_session",
  "sauna_time",
];

/** One period's row: its start (HA zone), whether it is the current, partial
 * period, and the values that exist. */
export interface MonthRow {
  start: number;
  partial: boolean;
  values: Partial<Record<MonthColumnKey, number>>;
  /** Columns whose statistics begin inside this period: when, in ms. The value
   * stays; the period is not a whole, comparable one for that column. */
  since?: Partial<Record<MonthColumnKey, number>>;
}

/** Where one column's series comes from. */
export interface MonthSource {
  /** Statistic to read for past months (the total the tiles use). */
  statisticId?: string;
  /** Display units to request, keyed by unit class. */
  units?: Record<string, string>;
  /** The own period sensor's entity id when one is configured: it is then the
   * only source for the current month, even when it has no usable value. */
  currentId?: string;
  /** The current month read directly, like the tile's own period sensor. */
  current?: number;
  /** Identity of the source's live value, so a moved total refetches. */
  token?: string;
}

export interface MonthSources {
  sessions: MonthSource;
  energy: MonthSource;
  cost?: MonthSource;
  sauna_time: MonthSource;
}

const tokenOf = (hass: Hass | undefined, id?: string): string | undefined => {
  const v = numericEntityState(hass, id);
  return v === undefined ? undefined : String(v);
};

/**
 * The column sources, resolved like the tiles: an own sensor for the current
 * period (the month or the week the table shows) reads directly, an own total
 * is the statistic, otherwise the integration's sensor.
 */
export function monthSources(
  hass: Hass | undefined,
  state: SaunaState | null,
  config: SaunaCardConfig,
  period: MonthTablePeriod = "month",
): MonthSources {
  const direct = (
    id: string | undefined,
    convert?: (v: number, id: string) => number | undefined,
  ): number | undefined => {
    const v = numericEntityState(hass, id);
    if (v === undefined || !id) return undefined;
    return convert ? convert(v, id) : v;
  };
  const family = (
    own: Record<string, string | undefined> | undefined,
    fallbackId: string | undefined,
    units?: Record<string, string>,
    convert?: (v: number, id: string) => number | undefined,
  ): MonthSource => {
    // An emptied field is not set, as in periodFigure (a falsy id).
    const current = own?.[period] || undefined;
    const total = own?.total || undefined;
    const statisticId = total ?? fallbackId;
    return {
      statisticId,
      units,
      token: tokenOf(hass, statisticId),
      currentId: current,
      current: direct(current, convert),
    };
  };
  const cost: CostEntities | undefined = config.cost_entities;
  const costCurrent = cost?.[period] || undefined;
  const costTotal = cost?.total || undefined;
  return {
    sessions: family(config.session_entities, state?.entities.records),
    energy: family(
      config.energy_entities,
      state?.entities.energy,
      { energy: "kWh" },
      (v, id) => toKWh(v, entityUnit(hass, id)),
    ),
    // Unlike the cost tile, an unreadable total does not empty the table: the
    // months are already in the statistics.
    cost: {
      statisticId: costTotal,
      token: tokenOf(hass, costTotal),
      currentId: costCurrent,
      current: direct(costCurrent),
    },
    sauna_time: family(
      config.time_entities,
      state?.entities.totalBathingHours,
      { duration: "h" },
      (v, id) => toHours(v, entityUnit(hass, id)),
    ),
  };
}

/** One row of a recorder series answer (start in ms in the WS response). */
export interface MonthSeriesRow {
  start?: number | string;
  change?: number | null;
}

const rowStart = (row: MonthSeriesRow): number | undefined => {
  if (typeof row.start === "number") return row.start;
  return typeof row.start === "string" ? Date.parse(row.start) : undefined;
};

/**
 * Merge the series of every column into period rows, newest first:
 *
 * - a missing value is an absent cell, a real 0 is kept;
 * - a column with no value anywhere simply never appears in a row;
 * - a period with no value gets no row;
 * - the current period (HA zone: this month or this week) is marked partial;
 * - a negative cost change is a correction and is left out, as in the cost
 *   tiles;
 * - cost per visit needs both numbers and visits above 0;
 * - `firsts` (statistic id to the hour its statistics begin) marks a cell whose
 *   statistics begin after the period's start, so a starting value is not read
 *   as a whole period's use. Own period sensors are read directly and never
 *   marked; cost per visit takes the later of its two marks.
 */
export function buildMonthRows(
  res: Record<string, MonthSeriesRow[] | undefined>,
  sources: MonthSources,
  count: number,
  now: number,
  timeZone?: string,
  period: MonthTablePeriod = "month",
  firsts: Record<string, number> = {},
): MonthRow[] {
  const currentStart = periodStart({ calendar: period }, now, timeZone);
  const byStart = new Map<number, MonthRow>();
  const rowFor = (start: number): MonthRow => {
    let row = byStart.get(start);
    if (!row) {
      row = {
        start,
        partial: currentStart !== undefined && start === currentStart,
        values: {},
      };
      byStart.set(start, row);
    }
    return row;
  };

  const columns: Array<[MonthColumnKey, MonthSource | undefined]> = [
    ["sessions", sources.sessions],
    ["energy", sources.energy],
    ["cost", sources.cost],
    ["sauna_time", sources.sauna_time],
  ];
  for (const [col, src] of columns) {
    if (!src) continue;
    if (src.statisticId) {
      for (const r of res[src.statisticId] ?? []) {
        const start = rowStart(r);
        const v = r.change;
        if (
          start === undefined ||
          typeof v !== "number" ||
          !Number.isFinite(v)
        ) {
          continue;
        }
        if (col === "cost" && v < 0) continue;
        const row = rowFor(start);
        row.values[col] = v;
        const first = firsts[src.statisticId];
        if (first !== undefined && first > start) {
          (row.since ??= {})[col] = first;
        }
      }
    }
    // The current month follows the tile's source rule: an own month sensor,
    // once configured, is the only source for its cell. An unreadable,
    // unconvertible or negative-cost value leaves the cell empty; the total's
    // statistics are never borrowed for it. Without one, the statistic stands
    // and a directly read value overrides it.
    if (src.currentId !== undefined && currentStart !== undefined) {
      const row = rowFor(currentStart);
      delete row.values[col];
      if (row.since) delete row.since[col];
      if (src.current !== undefined && !(col === "cost" && src.current < 0)) {
        row.values[col] = src.current;
      }
    } else if (
      src.current !== undefined &&
      currentStart !== undefined &&
      !(col === "cost" && src.current < 0)
    ) {
      rowFor(currentStart).values[col] = src.current;
    }
  }
  for (const row of byStart.values()) {
    const c = row.values.cost;
    const s = row.values.sessions;
    if (c !== undefined && s !== undefined && s > 0) {
      row.values.cost_per_session = c / s;
      const from = Math.max(row.since?.cost ?? 0, row.since?.sessions ?? 0);
      if (from > 0) (row.since ??= {}).cost_per_session = from;
    }
  }
  return [...byStart.values()]
    .filter((r) => Object.keys(r.values).length > 0)
    .sort((a, b) => b.start - a.start)
    .slice(0, count);
}

/**
 * The start of the oldest period in a window of `count` (this one included),
 * in the HA zone. Calendar arithmetic in civil time first, then one conversion,
 * so a DST shift inside the window never moves a boundary off its period.
 */
export function periodWindowStart(
  now: number,
  count: number,
  period: MonthTablePeriod,
  timeZone?: string,
): number {
  const { year, month, day } = zonedParts(now, timeZone);
  if (period === "month") {
    const d = new Date(Date.UTC(year, month - 1 - (count - 1), 1));
    return zonedTimeToUtc(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      1,
      0,
      0,
      0,
      timeZone,
    );
  }
  // The Monday of this week, back `count - 1` whole weeks (the same week rule
  // as periodStart).
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * (count - 1));
  return zonedTimeToUtc(
    d.getUTCFullYear(),
    d.getUTCMonth() + 1,
    d.getUTCDate(),
    0,
    0,
    0,
    timeZone,
  );
}

/** The start of the oldest month in a window of `months`, in the HA zone. */
export function monthWindowStart(
  now: number,
  months: number,
  timeZone?: string,
): number {
  return periodWindowStart(now, months, "month", timeZone);
}

/** [year, month, day] of the first of the month after `ts`, in the HA zone. */
const nextMonthParts = (
  ts: number,
  timeZone?: string,
): [number, number, number] => {
  const { year, month } = zonedParts(ts, timeZone);
  const d = new Date(Date.UTC(year, month, 1));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, 1];
};

const unitsOf = (sources: MonthSources): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const s of Object.values(sources) as Array<MonthSource | undefined>) {
    for (const [k, v] of Object.entries(s?.units ?? {})) out[k] = v;
  }
  return out;
};

/**
 * Keeps the month table in sync with hass and the config. `sync` without
 * sources (table off) stops every request; a reconnect makes a fresh instance,
 * like the cost controller.
 */
export class MonthTableController {
  // The tracker's value is the last statistics answer, not the finished rows:
  // the rows are derived from it with the sources of the moment, so a live
  // source that moves (or turns unavailable) shows at once, without waiting
  // for a fetch, and a failed fetch never leaves its old cell behind.
  private _tracker: StatisticTracker<
    Record<string, MonthSeriesRow[] | undefined>
  >;
  private _sources?: MonthSources;
  private _count = 12;
  private _period: MonthTablePeriod = "month";
  private _hass?: Hass;
  // The hour each statistic's data begins, found once per statistic and kept:
  // it only moves for an import of older data.
  private _firsts: Record<string, number> = {};
  private _asked = new Set<string>();

  constructor(private _onUpdate: () => void) {
    this._tracker = new StatisticTracker<
      Record<string, MonthSeriesRow[] | undefined>
    >(_onUpdate, { fetch: (hass) => this._fetch(hass) });
  }

  get rows(): MonthRow[] {
    if (!this._sources) return [];
    return buildMonthRows(
      this._tracker.value("table") ?? {},
      this._sources,
      this._count,
      Date.now(),
      this._hass?.config?.time_zone,
      this._period,
      this._firsts,
    );
  }

  get disposed(): boolean {
    return this._tracker.disposed;
  }

  dispose(): void {
    this._tracker.dispose();
  }

  sync(
    hass: Hass | undefined,
    sources: MonthSources | undefined,
    count: number,
    period: MonthTablePeriod = "month",
    now = Date.now(),
  ): void {
    this._sources = sources;
    this._count = count;
    this._period = period;
    this._hass = hass;
    const ids = sources
      ? [
          ...new Set(
            (Object.values(sources) as Array<MonthSource | undefined>)
              .map((s) => s?.statisticId)
              .filter((id): id is string => !!id),
          ),
        ].sort()
      : [];
    const token = sources
      ? JSON.stringify([
          count,
          period,
          ids,
          (Object.entries(sources) as Array<[string, MonthSource | undefined]>)
            .map(([k, s]) => [
              k,
              s?.currentId ?? null,
              s?.current ?? null,
              s?.token ?? null,
            ])
            .sort(),
        ])
      : undefined;
    this._tracker.sync(
      hass,
      "table",
      sources && (ids.length || token)
        ? {
            statisticId: ids.join(",") || "direct",
            period: { calendar: period },
            token,
            units: unitsOf(sources),
          }
        : undefined,
      now,
    );
  }

  private async _fetch(
    hass: Hass | undefined,
  ): Promise<FetchOutcome<Record<string, MonthSeriesRow[] | undefined>>> {
    const sources = this._sources;
    if (!sources || !hass) return { status: "empty" };
    const count = this._count;
    const period = this._period;
    const tz = hass.config?.time_zone;
    const now = Date.now();
    const ids = [
      ...new Set(
        (Object.values(sources) as Array<MonthSource | undefined>)
          .map((s) => s?.statisticId)
          .filter((id): id is string => !!id),
      ),
    ].sort();
    let res: Record<string, MonthSeriesRow[] | undefined> = {};
    if (ids.length) {
      if (!hass.callWS) return { status: "error" };
      try {
        res =
          (await hass.callWS<Record<string, MonthSeriesRow[] | undefined>>({
            type: "recorder/statistics_during_period",
            start_time: new Date(
              periodWindowStart(now, count, period, tz),
            ).toISOString(),
            statistic_ids: ids,
            period,
            types: ["change"],
            units: unitsOf(sources),
          })) ?? {};
      } catch {
        return { status: "error" };
      }
    }
    void this._lookupFirsts(hass, res, period, tz);
    return Object.keys(res).length
      ? { status: "value", value: res }
      : { status: "empty" };
  }

  /**
   * One extra recorder call per answer, and only for statistics not yet known:
   * hourly rows from the earliest period the answer shows for them to the end
   * of the latest such period; the first row of each is where its data begins.
   * It runs beside the table, so a failed call just leaves the cells unmarked.
   */
  private async _lookupFirsts(
    hass: Hass,
    res: Record<string, MonthSeriesRow[] | undefined>,
    period: MonthTablePeriod,
    tz: string | undefined,
  ): Promise<void> {
    const firstRow = new Map<string, number>();
    for (const [id, rows] of Object.entries(res)) {
      if (id in this._firsts || this._asked.has(id)) continue;
      const starts = (rows ?? [])
        .map(rowStart)
        .filter((n): n is number => n !== undefined);
      if (starts.length) firstRow.set(id, Math.min(...starts));
    }
    if (!firstRow.size || !hass.callWS) return;
    const ids = [...firstRow.keys()];
    ids.forEach((id) => this._asked.add(id));
    const from = Math.min(...firstRow.values());
    const last = Math.max(...firstRow.values());
    // A whole period past the latest first row; the extra days of a week cover
    // a DST shift and are harmless, since only each statistic's first row counts.
    const to =
      period === "month"
        ? zonedTimeToUtc(...nextMonthParts(last, tz), 0, 0, 0, tz)
        : last + 8 * 86_400_000;
    try {
      const out = await hass.callWS<
        Record<string, MonthSeriesRow[] | undefined> | undefined
      >({
        type: "recorder/statistics_during_period",
        start_time: new Date(from).toISOString(),
        end_time: new Date(to).toISOString(),
        statistic_ids: ids,
        period: "hour",
        types: ["change"],
      });
      for (const id of ids) {
        const first = rowStart(out?.[id]?.[0] ?? {});
        if (first !== undefined) this._firsts[id] = first;
      }
    } catch {
      // Unmarked cells; asked again with the next answer.
    } finally {
      ids.forEach((id) => this._asked.delete(id));
    }
    if (!this._tracker.disposed) this._onUpdate();
  }
}

/**
 * The cost options for a table cell, matching the cost tiles. The currency is
 * the unit of the entity the amount came from: the own sensor for the current
 * period (the month or the week shown) when one is configured, else the total.
 */
export function monthCostOptions(
  hass: Hass | undefined,
  config: SaunaCardConfig,
  lang: string,
  current = false,
  period: MonthTablePeriod = "month",
): CostFormatOptions {
  const cost = config.cost_entities;
  const currentId = cost?.[period] || undefined;
  const total = cost?.total || undefined;
  return {
    number: numberDisplay(hass, lang),
    currency: config.cost_currency,
    showCurrency: config.show_cost_currency,
    decimals: config.cost_decimals,
    sensorUnit: entityUnit(hass, current ? (currentId ?? total) : total),
    hassCurrency: hass?.config?.currency,
  };
}

export interface MonthFormatOptions {
  lang: string;
  tr: TFn;
  /** How to write the numbers (the card's number format). */
  number: NumberDisplay;
  cost: CostFormatOptions;
}

/**
 * One cell as its tile would show it: the same helpers for visits, energy and
 * sauna time, and the cost formatting for cost. undefined when there is no
 * value (the cell stays empty, never 0).
 */
export function formatMonthValue(
  col: MonthColumnKey,
  v: number | undefined,
  o: MonthFormatOptions,
): string | undefined {
  if (v === undefined) return undefined;
  if (col === "sessions") return formatSessions(v, o.number);
  if (col === "energy") return `${formatEnergy(v, o.number)} kWh`;
  if (col === "sauna_time") return formatDuration(v, o.tr);
  return formatCost(v, o.cost).text;
}

/** The configured columns, in order: the default when unset or emptied. */
export function monthTableColumns(config: {
  table_columns?: readonly MonthTableColumn[];
}): readonly MonthTableColumn[] {
  return config.table_columns?.length
    ? config.table_columns
    : DEFAULT_MONTH_TABLE_COLUMNS;
}
