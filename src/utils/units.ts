// Unit normalization for values the card shows: a sensor may report energy in
// Wh or MWh, power in kW, or a duration in seconds or minutes. The card works
// in kWh, W and hours internally, so one conversion here keeps every readout
// consistent. Every factor follows the unit's definition (1 kWh = 3.6 MJ,
// 1 GJ = 1000 MJ). A unit that is not known here (or has no fixed length, like
// a month) converts to undefined: an unknown reading is hidden, never shown as
// if it were kWh, W or hours.

import type { Hass } from "../types";

/** Energy units, converted to kWh. */
const ENERGY_TO_KWH: Record<string, (v: number) => number> = {
  mWh: (v) => v / 1e6,
  Wh: (v) => v / 1e3,
  kWh: (v) => v,
  MWh: (v) => v * 1e3,
  GWh: (v) => v * 1e6,
  TWh: (v) => v * 1e9,
  J: (v) => v / 3.6e6,
  kJ: (v) => v / 3.6e3,
  MJ: (v) => v / 3.6,
  GJ: (v) => (v * 1e3) / 3.6,
  // 1 cal = 4.184 J (HA: util/unit_conversion.py), so 1 kcal = 4.184 kJ.
  cal: (v) => (v * 4.184) / 3.6e6,
  kcal: (v) => (v * 4.184) / 3.6e3,
  Mcal: (v) => (v * 4.184) / 3.6,
  Gcal: (v) => (v * 4.184e3) / 3.6,
};

/** Power units, converted to W. */
const POWER_TO_W: Record<string, (v: number) => number> = {
  mW: (v) => v / 1e3,
  W: (v) => v,
  kW: (v) => v * 1e3,
  MW: (v) => v * 1e6,
  GW: (v) => v * 1e9,
  TW: (v) => v * 1e12,
  // 1 BTU = 1055.05585262 J (HA: util/unit_conversion.py).
  "BTU/h": (v) => (v * 1055.05585262) / 3600,
};

/** Duration units, converted to hours. Months and years are left out: they
 * have no fixed length, so they are never shown as hours. */
const DURATION_TO_H: Record<string, (v: number) => number> = {
  // Both spellings of micro: U+00B5 and U+03BC.
  µs: (v) => v / 3.6e9,
  μs: (v) => v / 3.6e9,
  ms: (v) => v / 3.6e6,
  s: (v) => v / 3600,
  min: (v) => v / 60,
  h: (v) => v,
  d: (v) => v * 24,
  w: (v) => v * 24 * 7,
};

/** Convert an energy reading to kWh from the unit it was reported in. An
 * unreadable unit gives undefined (never a value that looks like kWh). */
export function toKWh(value: number, unit?: string): number | undefined {
  if (unit === undefined) return value;
  return ENERGY_TO_KWH[unit]?.(value);
}

/** Convert a power reading to W from the unit it was reported in. */
export function toWatt(value: number, unit?: string): number | undefined {
  if (unit === undefined) return value;
  return POWER_TO_W[unit]?.(value);
}

/** Convert a duration reading to hours from the unit it was reported in. */
export function toHours(value: number, unit?: string): number | undefined {
  if (unit === undefined) return value;
  return DURATION_TO_H[unit]?.(value);
}

/** Convert a duration reading to minutes from the unit it was reported in. */
export function toMinutes(value: number, unit?: string): number | undefined {
  // Minutes pass through untouched: going by hours would turn 31 into
  // 31.000000000000004.
  if (unit === undefined || unit === "min") return value;
  const hours = DURATION_TO_H[unit];
  return hours === undefined ? undefined : hours(value) * 60;
}

/** An entity's unit_of_measurement, when it has one. */
export function entityUnit(
  hass: Hass | undefined,
  entityId: string | undefined,
): string | undefined {
  const unit = entityId
    ? hass?.states[entityId]?.attributes?.unit_of_measurement
    : undefined;
  return typeof unit === "string" && unit ? unit : undefined;
}
