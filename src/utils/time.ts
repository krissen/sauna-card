// Sauna time per period, shared by the card and the badge: the change of a
// bathing-time sensor's recorder statistics over a period (see
// utils/statistics), requested in hours so any duration unit reads correctly.
// Values are kept in hours; the items render them as "45 min" or "4 h 30 min".

import type { Hass, PeriodicEntities, SaunaState, TimeStatKey } from "../types";
import {
  STATISTIC_PERIODS,
  type PeriodStatQuery,
  type PeriodStatsSnapshot,
  type StatisticPeriod,
} from "./statistics";
import { numericEntityState } from "./costs";
import { periodFigure } from "./period-figures";
import { entityUnit, toHours } from "./units";

/** Every time figure, in catalog order. */
export const TIME_STAT_KEYS: readonly TimeStatKey[] = [
  "today",
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
];

/** The statistics period behind each figure: the shared period list, a
 * calendar day for today, and no period for the total. */
export const TIME_STAT_PERIODS: Record<TimeStatKey, StatisticPeriod> = {
  today: { calendar: "day" },
  ...STATISTIC_PERIODS,
  total: { all: true },
};

/** The display unit every time figure is requested in, keyed by unit class. */
export const TIME_UNITS: Record<string, string> = { duration: "h" };

/** Logical key in SaunaState.entities for a figure's source entity. */
export function timeEntityKey(key: TimeStatKey): string {
  return `time${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/** The time figure behind an item key ("time_month" → "month"), or undefined
 * when the item is not a time figure. */
export function timeStatKeyOfItem(
  item: string | undefined,
): TimeStatKey | undefined {
  if (!item || !item.startsWith("time_")) return undefined;
  const key = item.slice("time_".length);
  return (TIME_STAT_KEYS as readonly string[]).includes(key)
    ? (key as TimeStatKey)
    : undefined;
}

/**
 * The queries for the figures on screen: each reads the statistics of the
 * bathing-time sensor (or the user's own sensors), in hours. The total is the
 * sensor's own value unless an own sensor is chosen.
 */
export function timeFigures(
  hass: Hass | undefined,
  state: SaunaState | null,
  visible: ReadonlySet<TimeStatKey>,
  own: PeriodicEntities | undefined,
): Array<PeriodStatQuery<TimeStatKey>> {
  const bathingId = state?.entities.totalBathingHours;
  const bathingValue = numericEntityState(hass, bathingId);
  const bathingHours =
    bathingValue === undefined
      ? undefined
      : toHours(bathingValue, entityUnit(hass, bathingId));
  const figures: Array<PeriodStatQuery<TimeStatKey>> = [];
  for (const key of TIME_STAT_KEYS) {
    if (!visible.has(key)) continue;
    figures.push(
      periodFigure({
        hass,
        own,
        key,
        configKey: key,
        period: TIME_STAT_PERIODS[key],
        units: TIME_UNITS,
        convert: (v, id) => toHours(v, entityUnit(hass, id)),
        fallback:
          key === "total"
            ? { direct: bathingHours, source: bathingId }
            : {
                statisticId: bathingId,
                token:
                  bathingValue === undefined ? undefined : String(bathingValue),
                source: bathingId,
              },
      }),
    );
  }
  return figures;
}

/** The extra state the time layer folds into SaunaState before rendering. */
export function withTimeStats(
  state: SaunaState,
  snapshot: PeriodStatsSnapshot<TimeStatKey>,
): SaunaState {
  const entities: Record<string, string> = {};
  for (const [key, id] of Object.entries(snapshot.entities)) {
    entities[timeEntityKey(key as TimeStatKey)] = id;
  }
  return {
    ...state,
    timeStats: snapshot.values,
    entities: { ...state.entities, ...entities },
  };
}
