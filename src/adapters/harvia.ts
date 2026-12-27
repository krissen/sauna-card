import type {
  Hass,
  SaunaAdapter,
  SaunaCardConfig,
  SaunaState,
  DetectedDevice,
} from "../types";
import {
  findDevicesForPlatform,
  resolveEntities,
  type EntityDescriptor,
} from "../utils/autodetect";
import { buildSaunaState } from "./build-state";

export const HARVIA_PLATFORM = "harvia_sauna";

/**
 * Logical entity → (domain, translation_key). Keyed by the integration's
 * language-independent translation_key, so localized entity_id slugs are
 * irrelevant. `switch.power` and `sensor.power` share the key `power`, hence the
 * (domain, key) pairing.
 */
export const HARVIA_ENTITIES = {
  thermostat: { domain: "climate", translationKey: "thermostat" },
  currentTemperature: {
    domain: "sensor",
    translationKey: "current_temperature",
  },
  targetTemperature: { domain: "sensor", translationKey: "target_temperature" },
  humidity: { domain: "sensor", translationKey: "humidity" },
  remainingTime: { domain: "sensor", translationKey: "remaining_time" },
  // Live "minutes until ready" countdown (v2.7.0); distinct from the static
  // heat_up_time estimate. Preferred over the card's local trend derivation.
  timeToReady: { domain: "sensor", translationKey: "time_to_ready" },
  // The heater's own static warm-up estimate (minutes). Not a countdown; the
  // card uses it only as an early horizon for the heat-up forecast.
  heatUpTime: { domain: "sensor", translationKey: "heat_up_time" },
  // The learned "minutes from now to target" model (v2.11): a real countdown
  // during heat-up, far more accurate than time_to_ready. Preferred when it
  // has a value; heat_up_time stays the fallback rule.
  estimatedHeatUpTime: {
    domain: "sensor",
    translationKey: "estimated_heat_up_time",
  },
  // Timestamp the sauna is expected to reach the ready threshold (v2.7.0).
  readyAt: { domain: "sensor", translationKey: "ready_at" },
  // Computed heater start for an active preheat schedule (v2.8.0); its attributes
  // carry the heating-model calibration state.
  plannedStart: { domain: "sensor", translationKey: "planned_start" },
  powerSensor: { domain: "sensor", translationKey: "power" },
  energy: { domain: "sensor", translationKey: "energy" },
  sessionsToday: { domain: "sensor", translationKey: "sessions_today" },
  // Statistics (v2.8.0): last session energy, weekly count, and lifetime records
  // (the records sensor carries hottest/longest as attributes).
  lastSessionEnergy: {
    domain: "sensor",
    translationKey: "last_session_energy",
  },
  sessionsWeek: { domain: "sensor", translationKey: "sessions_week" },
  records: { domain: "sensor", translationKey: "records" },
  tempTrend: { domain: "sensor", translationKey: "temp_trend" },
  wifi: { domain: "sensor", translationKey: "wifi_rssi" },
  lastSessionDuration: {
    domain: "sensor",
    translationKey: "last_session_duration",
  },
  lastSessionMaxTemp: {
    domain: "sensor",
    translationKey: "last_session_max_temp",
  },
  heaterPowerActual: {
    domain: "sensor",
    translationKey: "heater_power_actual",
  },
  mainSensorTemp: { domain: "sensor", translationKey: "main_sensor_temp" },
  extSensorTemp: { domain: "sensor", translationKey: "ext_sensor_temp" },
  panelTemp: { domain: "sensor", translationKey: "panel_temp" },
  statusCodes: { domain: "sensor", translationKey: "status_codes" },
  activeProfile: { domain: "sensor", translationKey: "active_profile" },
  heatOnCounter: { domain: "sensor", translationKey: "heat_on_counter" },
  steamOnCounter: { domain: "sensor", translationKey: "steam_on_counter" },
  ph1RelayCounter: { domain: "sensor", translationKey: "ph1_relay_counter" },
  ph2RelayCounter: { domain: "sensor", translationKey: "ph2_relay_counter" },
  ph3RelayCounter: { domain: "sensor", translationKey: "ph3_relay_counter" },
  totalHours: { domain: "sensor", translationKey: "total_hours" },
  totalBathingHours: {
    domain: "sensor",
    translationKey: "total_bathing_hours",
  },
  totalSessions: { domain: "sensor", translationKey: "total_sessions" },
  door: { domain: "binary_sensor", translationKey: "door" },
  heating: { domain: "binary_sensor", translationKey: "heat_on" },
  steam: { domain: "binary_sensor", translationKey: "steam_on" },
  // Latched per-session "ready" flag (v2.7.0) — authoritative for the ready status.
  ready: { domain: "binary_sensor", translationKey: "ready" },
  // Cloud / WebSocket connectivity (v2.8.0, diagnostic).
  cloudConnection: {
    domain: "binary_sensor",
    translationKey: "cloud_connection",
  },
  remoteAllowed: { domain: "binary_sensor", translationKey: "remote_allowed" },
  safetyRelay: { domain: "binary_sensor", translationKey: "safety_relay" },
  screenLock: { domain: "binary_sensor", translationKey: "screen_lock" },
  // Preheat schedule control (v2.8.0): the "ready by" datetime.
  nextSession: { domain: "datetime", translationKey: "next_session" },
  targetHumidity: { domain: "number", translationKey: "target_humidity" },
  aromaLevelSet: { domain: "number", translationKey: "aroma_level_set" },
  sessionLength: { domain: "number", translationKey: "on_time" },
  power: { domain: "switch", translationKey: "power" },
  light: { domain: "switch", translationKey: "light" },
  fan: { domain: "switch", translationKey: "fan" },
  steamer: { domain: "switch", translationKey: "steamer" },
  aroma: { domain: "switch", translationKey: "aroma" },
  dehumidifier: { domain: "switch", translationKey: "dehumidifier" },
  autoLight: { domain: "switch", translationKey: "auto_light" },
  autoFan: { domain: "switch", translationKey: "auto_fan" },
  ambilight: { domain: "switch", translationKey: "ambilight" },
} satisfies Record<string, EntityDescriptor>;

export type HarviaEntityKey = keyof typeof HARVIA_ENTITIES;

/**
 * The Harvia cloud device id, taken from the device-registry identifiers. The
 * `harvia_sauna.*` services key their devices by this id, NOT by the HA
 * device-registry id — passing the registry id makes them silently no-op. Falls
 * back to the registry id when no Harvia identifier is present.
 */
export function harviaServiceDeviceId(hass: Hass, deviceId: string): string {
  const ids = hass.devices?.[deviceId]?.identifiers;
  const match = ids?.find((pair) => pair?.[0] === HARVIA_PLATFORM);
  return match?.[1] ?? deviceId;
}

/** Best-effort device model: "xenio" | "fenix" | undefined. */
export function detectModel(hass: Hass, deviceId: string): string | undefined {
  const model = `${hass.devices?.[deviceId]?.model ?? ""}`.toLowerCase();
  if (model.includes("xenio") || model.startsWith("cx")) return "xenio";
  if (model.includes("fenix") || model.startsWith("fx")) return "fenix";
  return undefined;
}

/**
 * Harvia devices, those with a heater to control first. Since v2.11.0b18 a
 * MyHarvia sauna sensor is a device of its own; it can be chosen, but must not
 * become the default ahead of the heater.
 */
export function findHarviaDevices(hass: Hass): DetectedDevice[] {
  const isHeater = (d: DetectedDevice): boolean => {
    const { thermostat, power } = HARVIA_ENTITIES;
    const found = resolveEntities(hass, d.deviceId, HARVIA_PLATFORM, {
      thermostat,
      power,
    });
    return Object.keys(found).length > 0;
  };
  const devices = findDevicesForPlatform(hass, HARVIA_PLATFORM);
  return [...devices.filter(isHeater), ...devices.filter((d) => !isHeater(d))];
}

function pickDevice(
  hass: Hass,
  config: SaunaCardConfig,
): DetectedDevice | undefined {
  const devices = findHarviaDevices(hass);
  if (config.device_id) {
    return devices.find((d) => d.deviceId === config.device_id) ?? undefined;
  }
  return devices[0];
}

export const harviaAdapter: SaunaAdapter = {
  id: HARVIA_PLATFORM,

  stubConfig: {
    integration: HARVIA_PLATFORM,
    layout: "status-dashboard",
  },

  detect(hass: Hass): DetectedDevice[] {
    return findHarviaDevices(hass);
  },

  resolveEntityIds(
    hass: Hass,
    config: SaunaCardConfig,
  ): Record<string, string> {
    const device = pickDevice(hass, config);
    if (!device) return {};
    return resolveEntities(
      hass,
      device.deviceId,
      HARVIA_PLATFORM,
      HARVIA_ENTITIES,
    );
  },

  readState(hass: Hass, config: SaunaCardConfig): SaunaState | null {
    const device = pickDevice(hass, config);
    if (!device) return null;
    const e = resolveEntities(
      hass,
      device.deviceId,
      HARVIA_PLATFORM,
      HARVIA_ENTITIES,
    );
    return {
      ...buildSaunaState(
        hass,
        HARVIA_PLATFORM,
        device.deviceId,
        e,
        detectModel(hass, device.deviceId),
      ),
      serviceDeviceId: harviaServiceDeviceId(hass, device.deviceId),
    };
  },
};
