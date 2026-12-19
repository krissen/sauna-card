// Session counts shared by the card and the badge. Today and this week come
// from the integration's own sensors by default; every figure can also be
// pointed at the user's own sensors, and this month, this year, the rolling
// windows and the lifetime total are read from the records sensor's recorder
// statistics (see utils/statistics). The statistics cover visits since Home
// Assistant began storing them for the sensor (also before this version of the
// card) and survive the sensor starting over from zero.

import type {
  Hass,
  PeriodicEntities,
  PeriodicKey,
  SaunaState,
  SessionStatKey,
} from "../types";
import {
  STATISTIC_PERIODS,
  type PeriodStatQuery,
  type PeriodStatsSnapshot,
  type StatisticPeriod,
} from "./statistics";
import { numericEntityState } from "./costs";
import { periodFigure } from "./period-figures";

/** A session figure: the statistics-backed counts plus today and this week,
 * which the integration also provides directly. */
export type SessionFigureKey = "today" | "week" | SessionStatKey;

/** Every session figure, in catalog order. */
export const SESSION_FIGURE_KEYS: readonly SessionFigureKey[] = [
  "today",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
];

/** Figures read from statistics, in catalog order. */
export const SESSION_STAT_KEYS: readonly SessionStatKey[] = [
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
];

/** The statistics period behind each statistics-backed figure, from the shared
 * period list. The total sends no period: the recorder then sums since
 * statistics began, so a reset sensor loses nothing. */
export const SESSION_STAT_PERIODS: Record<SessionStatKey, StatisticPeriod> = {
  month: STATISTIC_PERIODS.month,
  year: STATISTIC_PERIODS.year,
  "7d": STATISTIC_PERIODS["7d"],
  "30d": STATISTIC_PERIODS["30d"],
  "365d": STATISTIC_PERIODS["365d"],
  total: { all: true },
};

/** The period behind every figure, including today (a calendar day) and this
 * week, which only need it when read from an own total. */
export const SESSION_FIGURE_PERIODS: Record<SessionFigureKey, StatisticPeriod> =
  {
    today: { calendar: "day" },
    week: STATISTIC_PERIODS.week,
    ...SESSION_STAT_PERIODS,
  };

/** The statistics figure behind an item key, or undefined when the item does
 * not read statistics. `records` is the old name for `sessions_total`. */
export function sessionStatKeyOfItem(
  item: string | undefined,
): SessionStatKey | undefined {
  switch (item) {
    case "sessions_month":
      return "month";
    case "sessions_year":
      return "year";
    case "sessions_7d":
      return "7d";
    case "sessions_30d":
      return "30d";
    case "sessions_365d":
      return "365d";
    case "sessions_total":
    case "records":
      return "total";
    default:
      return undefined;
  }
}

/** The session figure behind an item key, today and this week included, or
 * undefined when the item is not a session count. */
export function sessionFigureOfItem(
  item: string | undefined,
): SessionFigureKey | undefined {
  if (item === "sessions") return "today";
  if (item === "sessions_week") return "week";
  return sessionStatKeyOfItem(item);
}

/** Logical key in SaunaState.entities for a figure's source entity, so a
 * readout can open more-info for the sensor its count came from (filled in by
 * the controller, like the cost items). Today and this week land on the
 * adapter's own keys. */
export function sessionEntityKey(key: SessionFigureKey): string {
  return `sessions${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/**
 * The queries for the figures on screen. An own sensor (or own total) wins;
 * otherwise the integration's source: today and this week their sensors, the
 * rest the records sensor's statistics, and the total its lifetime counter.
 */
export function sessionFigures(
  hass: Hass | undefined,
  state: SaunaState | null,
  visible: ReadonlySet<SessionFigureKey>,
  own: PeriodicEntities | undefined,
): Array<PeriodStatQuery<SessionFigureKey>> {
  const recordsId = state?.entities.records;
  const recordsValue = numericEntityState(hass, recordsId);
  const token = recordsValue === undefined ? undefined : String(recordsValue);
  const figures: Array<PeriodStatQuery<SessionFigureKey>> = [];
  for (const key of SESSION_FIGURE_KEYS) {
    if (!visible.has(key)) continue;
    const fallback =
      key === "today"
        ? {
            direct: state?.sessionsToday,
            source: state?.entities.sessionsToday,
          }
        : key === "week"
          ? {
              direct: state?.sessionsWeek,
              source: state?.entities.sessionsWeek,
            }
          : { statisticId: recordsId, token, source: recordsId };
    figures.push(
      periodFigure({
        hass,
        own,
        key,
        configKey: key as PeriodicKey,
        period: SESSION_FIGURE_PERIODS[key],
        fallback,
      }),
    );
  }
  return figures;
}

/** The extra state the session layer folds into SaunaState before rendering. */
export function withSessions(
  state: SaunaState,
  snapshot: PeriodStatsSnapshot<SessionFigureKey>,
  own?: PeriodicEntities,
): SaunaState {
  const values = snapshot.values;
  // With an own total nothing from the integration is mixed in: the total is
  // exactly what the own sensors (or their statistics) say.
  const total = own?.total
    ? values.total
    : (state.totalSessions ?? values.total ?? state.recordsTotal);
  const totalSource =
    own?.total ??
    (state.totalSessions !== undefined
      ? (state.entities.totalSessions ?? state.entities.records)
      : state.entities.records);
  const entities: Record<string, string> = {};
  for (const [key, id] of Object.entries(snapshot.entities)) {
    entities[sessionEntityKey(key as SessionFigureKey)] = id;
  }
  if (totalSource) entities[sessionEntityKey("total")] = totalSource;
  return {
    ...state,
    // A chosen own sensor hides the figure when it has no value; the
    // integration's number is only ever a fallback when nothing own is chosen.
    sessionsToday:
      own?.today || own?.total
        ? values.today
        : (values.today ?? state.sessionsToday),
    sessionsWeek:
      own?.week || own?.total
        ? values.week
        : (values.week ?? state.sessionsWeek),
    sessionStats: values,
    sessionsTotal: total,
    entities: { ...state.entities, ...entities },
  };
}
