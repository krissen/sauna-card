// Energy used per period, shared by the card and the badge: the change of the
// selected energy sensor's recorder statistics over a period (see
// utils/statistics), requested in kWh so a sensor that reports Wh or MWh still
// reads correctly. Every figure can be pointed at the user's own sensors.

import type {
  EnergyStatKey,
  Hass,
  PeriodicEntities,
  SaunaState,
} from "../types";
import {
  STATISTIC_PERIODS,
  type PeriodStatQuery,
  type PeriodStatsSnapshot,
  type StatisticPeriod,
} from "./statistics";
import { numericEntityState } from "./costs";
import { periodFigure } from "./period-figures";
import { entityUnit, toKWh } from "./units";

/** Figures read from statistics, in catalog order. */
export const ENERGY_STAT_KEYS: readonly EnergyStatKey[] = [
  "week",
  "month",
  "year",
  "7d",
  "30d",
  "365d",
  "total",
];

/** The statistics period behind each figure: the shared period list, and the
 * total with no period (the recorder then sums the whole range). */
export const ENERGY_STAT_PERIODS: Record<EnergyStatKey, StatisticPeriod> = {
  ...STATISTIC_PERIODS,
  total: { all: true },
};

/** The display unit every energy figure is requested in, keyed by unit class
 * as the recorder's `units` schema expects. */
export const ENERGY_UNITS: Record<string, string> = { energy: "kWh" };

/** Logical key in SaunaState.entities for a figure's source entity, so a
 * readout can open more-info for the sensor its value came from. */
export function energyEntityKey(key: EnergyStatKey): string {
  return `energy${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/** The energy figure behind an item key ("energy_month" → "month"), or
 * undefined when the item is not a statistics-backed energy item. */
export function energyStatKeyOfItem(
  item: string | undefined,
): EnergyStatKey | undefined {
  if (!item || !item.startsWith("energy_")) return undefined;
  const key = item.slice("energy_".length);
  return (ENERGY_STAT_KEYS as readonly string[]).includes(key)
    ? (key as EnergyStatKey)
    : undefined;
}

/**
 * The queries for the figures on screen: each reads the statistics of the
 * energy sensor the `energy` item shows (or the user's own sensors), in kWh.
 * The total falls back to the sensor's own value, the other periods never do.
 */
export function energyFigures(
  hass: Hass | undefined,
  state: SaunaState | null,
  visible: ReadonlySet<EnergyStatKey>,
  own: PeriodicEntities | undefined,
): Array<PeriodStatQuery<EnergyStatKey>> {
  const entityId = state?.entities.energy;
  const value = numericEntityState(hass, entityId);
  const figures: Array<PeriodStatQuery<EnergyStatKey>> = [];
  for (const key of ENERGY_STAT_KEYS) {
    if (!visible.has(key)) continue;
    figures.push(
      periodFigure({
        hass,
        own,
        key,
        configKey: key,
        period: ENERGY_STAT_PERIODS[key],
        units: ENERGY_UNITS,
        convert: (v, id) => toKWh(v, entityUnit(hass, id)),
        fallback: {
          statisticId: entityId,
          token: value === undefined ? undefined : String(value),
          direct: key === "total" ? state?.energy : undefined,
          source: entityId,
        },
      }),
    );
  }
  return figures;
}

/** The extra state the energy layer folds into SaunaState before rendering. */
export function withEnergyStats(
  state: SaunaState,
  snapshot: PeriodStatsSnapshot<EnergyStatKey>,
  own?: PeriodicEntities,
): SaunaState {
  const total = own?.total
    ? snapshot.values.total
    : (snapshot.values.total ?? state.energy);
  const entities: Record<string, string> = {};
  for (const [key, id] of Object.entries(snapshot.entities)) {
    entities[energyEntityKey(key as EnergyStatKey)] = id;
  }
  return {
    ...state,
    energyStats: { ...snapshot.values, total },
    entities: { ...state.entities, ...entities },
  };
}
