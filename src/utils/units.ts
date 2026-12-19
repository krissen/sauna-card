// Unit normalization for values the card shows: a sensor may report energy in
// Wh or MWh, power in kW, or a duration in seconds or minutes. The card works
// in kWh, W and hours internally, so one conversion here keeps every readout
// consistent. Unknown units pass the value through unchanged.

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
  GJ: (v) => v / 3.6e3,
};

/** Power units, converted to W. */
const POWER_TO_W: Record<string, (v: number) => number> = {
  mW: (v) => v / 1e3,
  W: (v) => v,
  kW: (v) => v * 1e3,
  MW: (v) => v * 1e6,
  GW: (v) => v * 1e9,
};

/** Duration units, converted to hours. */
const DURATION_TO_H: Record<string, (v: number) => number> = {
  ms: (v) => v / 3.6e6,
  s: (v) => v / 3600,
  min: (v) => v / 60,
  h: (v) => v,
  d: (v) => v * 24,
  w: (v) => v * 24 * 7,
};

/** Convert an energy reading to kWh from the unit it was reported in. */
export function toKWh(value: number, unit?: string): number {
  const convert = unit ? ENERGY_TO_KWH[unit] : undefined;
  return convert ? convert(value) : value;
}

/** Convert a power reading to W from the unit it was reported in. */
export function toWatt(value: number, unit?: string): number {
  const convert = unit ? POWER_TO_W[unit] : undefined;
  return convert ? convert(value) : value;
}

/** Convert a duration reading to hours from the unit it was reported in. */
export function toHours(value: number, unit?: string): number {
  const convert = unit ? DURATION_TO_H[unit] : undefined;
  return convert ? convert(value) : value;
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
