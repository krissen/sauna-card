// Temperature units. Everything inside SaunaState is °C; this module is the
// single place that reads Home Assistant's display unit and converts between
// it and °C, so no threshold, comparison or stored value ever sees another
// unit.
import type { Hass, TempUnit } from "../types";

/** True for a Fahrenheit temperature unit string ("°F", "°F/min", …). */
function isFahrenheit(unit: string | undefined): boolean {
  return typeof unit === "string" && unit.includes("F");
}

/** Home Assistant's configured temperature unit for display; °C when absent. */
export function hassTempUnit(hass: Hass | undefined): TempUnit {
  return isFahrenheit(hass?.config?.unit_system?.temperature) ? "°F" : "°C";
}

/**
 * The unit one entity's temperature readings are in: its own
 * `unit_of_measurement` when it has one (a sensor may stay °C in a °F house),
 * otherwise Home Assistant's unit (climate attributes follow it).
 */
export function entityTempUnit(
  hass: Hass | undefined,
  entityId: string | undefined,
): TempUnit {
  const unit = entityId
    ? hass?.states[entityId]?.attributes?.unit_of_measurement
    : undefined;
  if (typeof unit === "string" && unit) return isFahrenheit(unit) ? "°F" : "°C";
  return hassTempUnit(hass);
}

/** Convert a temperature in `unit` to °C, the internal unit. */
export function toCelsius(
  value: number,
  unit: TempUnit | string | undefined,
): number {
  return isFahrenheit(unit) ? ((value - 32) * 5) / 9 : value;
}

/** Convert an internal °C value to `unit` for display. */
export function fromCelsius(
  value: number,
  unit: TempUnit | string | undefined,
): number {
  return isFahrenheit(unit) ? value * 1.8 + 32 : value;
}

/**
 * The value `climate.set_temperature` receives for an internal °C target.
 * Home Assistant converts °F back with (f - 32) / 1.8 and the integration then
 * truncates with int(), so the exact conversion lands one degree low at some
 * targets (42 °C → 107.6 °F → 41.99… → 41); the 0.01 nudge clears the
 * truncation for every whole °C in 40–110. 230 is the thermostat's max_temp.
 */
export function toServiceTemperature(celsius: number, unit: TempUnit): number {
  if (unit !== "°F") return Math.round(celsius);
  return Math.min(230, Math.round((celsius * 1.8 + 32 + 0.01) * 100) / 100);
}
