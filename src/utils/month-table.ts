// Month-by-month table for the card: one recorder call for every column, with
// the same sources as the tiles for the same figure (own sensors, own totals,
// the integration's counters, the cost sensors). The rows feed a real table.
//
// The fetch runs through StatisticTracker: its identity (Home Assistant's
// month), de-duplication, retry, refresh, stale-answer and reconnect rules are
// the ones every other statistics read uses.

import type {
  CostEntities,
  Hass,
  MonthTableColumn,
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

/** One month's row: the month start (HA zone), whether it is the current,
 * partial month, and the values that exist. */
export interface MonthRow {
  start: number;
  partial: boolean;
  values: Partial<Record<MonthColumnKey, number>>;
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
 * The column sources, resolved like the tiles: an own period sensor for the
 * current month reads directly, an own total is the statistic, otherwise the
 * integration's sensor.
 */
export function monthSources(
  hass: Hass | undefined,
  state: SaunaState | null,
  config: SaunaCardConfig,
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
    const month = own?.month || undefined;
    const total = own?.total || undefined;
    const statisticId = total ?? fallbackId;
    return {
      statisticId,
      units,
      token: tokenOf(hass, statisticId),
      currentId: month,
      current: direct(month, convert),
    };
  };
  const cost: CostEntities | undefined = config.cost_entities;
  const costMonth = cost?.month || undefined;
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
      currentId: costMonth,
      current: direct(costMonth),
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
 * Merge the series of every column into month rows, newest first:
 *
 * - a missing value is an absent cell, a real 0 is kept;
 * - a column with no value anywhere simply never appears in a row;
 * - a month with no value gets no row;
 * - the current month (HA zone) is marked partial;
 * - a negative cost change is a correction and is left out, as in the cost
 *   tiles;
 * - cost per visit needs both numbers and visits above 0.
 */
export function buildMonthRows(
  res: Record<string, MonthSeriesRow[] | undefined>,
  sources: MonthSources,
  months: number,
  now: number,
  timeZone?: string,
): MonthRow[] {
  const currentStart = periodStart({ calendar: "month" }, now, timeZone);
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
        rowFor(start).values[col] = v;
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
    }
  }
  return [...byStart.values()]
    .filter((r) => Object.keys(r.values).length > 0)
    .sort((a, b) => b.start - a.start)
    .slice(0, months);
}

/** The start of the oldest month in a window of `months`, in the HA zone. */
export function monthWindowStart(
  now: number,
  months: number,
  timeZone?: string,
): number {
  const { year, month } = zonedParts(now, timeZone);
  const d = new Date(Date.UTC(year, month - 1 - (months - 1), 1));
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
  private _months = 12;
  private _hass?: Hass;

  constructor(onUpdate: () => void) {
    this._tracker = new StatisticTracker<
      Record<string, MonthSeriesRow[] | undefined>
    >(onUpdate, { fetch: (hass) => this._fetch(hass) });
  }

  get rows(): MonthRow[] {
    if (!this._sources) return [];
    return buildMonthRows(
      this._tracker.value("table") ?? {},
      this._sources,
      this._months,
      Date.now(),
      this._hass?.config?.time_zone,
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
    months: number,
    now = Date.now(),
  ): void {
    this._sources = sources;
    this._months = months;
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
          months,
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
            period: { calendar: "month" },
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
    const months = this._months;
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
              monthWindowStart(now, months, tz),
            ).toISOString(),
            statistic_ids: ids,
            period: "month",
            types: ["change"],
            units: unitsOf(sources),
          })) ?? {};
      } catch {
        return { status: "error" };
      }
    }
    return Object.keys(res).length
      ? { status: "value", value: res }
      : { status: "empty" };
  }
}

/**
 * The cost options for a table cell, matching the cost tiles. The currency is
 * the unit of the entity the amount came from: the own month sensor in the
 * current month when one is configured, else the total.
 */
export function monthCostOptions(
  hass: Hass | undefined,
  config: SaunaCardConfig,
  lang: string,
  current = false,
): CostFormatOptions {
  const cost = config.cost_entities;
  const month = cost?.month || undefined;
  const total = cost?.total || undefined;
  return {
    lang,
    number: numberDisplay(hass, lang),
    currency: config.cost_currency,
    showCurrency: config.show_cost_currency,
    decimals: config.cost_decimals,
    sensorUnit: entityUnit(hass, current ? (month ?? total) : total),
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
  month_table_columns?: readonly MonthTableColumn[];
}): readonly MonthTableColumn[] {
  return config.month_table_columns?.length
    ? config.month_table_columns
    : DEFAULT_MONTH_TABLE_COLUMNS;
}
