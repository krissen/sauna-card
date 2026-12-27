import { describe, it, expect } from "vitest";
import type { Hass, HassEntityState, HassRegistryEntry } from "../../src/types";
import { harviaAdapter, HARVIA_PLATFORM } from "../../src/adapters/harvia";
import {
  findDevicesForPlatform,
  resolveEntities,
} from "../../src/utils/autodetect";
import {
  getAdapter,
  pickIntegration,
  detectAllDevices,
  getAllAdapterIds,
} from "../../src/adapter-registry";

const DEVICE = "harvia_dev_1";

// Localized (Swedish) entity_ids + translation_keys, as the live integration
// produces them. Note switch.power and sensor.power share translation_key.
const REG: Record<string, [string, string]> = {
  "climate.bastu_termostat": ["harvia_sauna", "thermostat"],
  "sensor.bastu_temperatur": ["harvia_sauna", "current_temperature"],
  "sensor.bastu_maltemperatur": ["harvia_sauna", "target_temperature"],
  "sensor.bastu_luftfuktighet": ["harvia_sauna", "humidity"],
  "sensor.bastu_temperaturtrend": ["harvia_sauna", "temp_trend"],
  "sensor.bastu_uppvarmningstid": ["harvia_sauna", "heat_up_time"],
  "sensor.bastu_effekt": ["harvia_sauna", "power"],
  "switch.bastu_strom": ["harvia_sauna", "power"],
  "switch.bastu_belysning": ["harvia_sauna", "light"],
  "switch.bastu_anggenerator": ["harvia_sauna", "steamer"],
  "binary_sensor.bastu_uppvarmning_aktiv": ["harvia_sauna", "heat_on"],
  "binary_sensor.bastu_anga_aktiv": ["harvia_sauna", "steam_on"],
  "binary_sensor.bastu_dorr": ["harvia_sauna", "door"],
  "binary_sensor.bastu_sakerhetsrela": ["harvia_sauna", "safety_relay"],
  "sensor.bastu_statuskoder": ["harvia_sauna", "status_codes"],
  "sensor.bastu_totala_timmar": ["harvia_sauna", "total_hours"],
  // v2.7/v2.8 entities (no default state → fields undefined unless a test sets one)
  "sensor.bastu_tid_till_klar": ["harvia_sauna", "time_to_ready"],
  "sensor.bastu_klar_kl": ["harvia_sauna", "ready_at"],
  "sensor.bastu_planerad_start": ["harvia_sauna", "planned_start"],
  "binary_sensor.bastu_klar": ["harvia_sauna", "ready"],
  "binary_sensor.bastu_molnanslutning": ["harvia_sauna", "cloud_connection"],
  "sensor.bastu_senaste_energi": ["harvia_sauna", "last_session_energy"],
  "sensor.bastu_pass_denna_vecka": ["harvia_sauna", "sessions_week"],
  "sensor.bastu_rekord": ["harvia_sauna", "records"],
  "switch.bastu_ambilight": ["harvia_sauna", "ambilight"],
  "datetime.bastu_nasta_pass": ["harvia_sauna", "next_session"],
  // foreign entity from another integration — must be ignored
  "sensor.vader_temp": ["met", "temperature"],
};

function makeHass(
  states: Record<string, string> = {},
  attrs: Record<string, Record<string, unknown>> = {},
): Hass {
  const entities: Record<string, HassRegistryEntry> = {};
  const st: Record<string, HassEntityState> = {};
  for (const [entity_id, [platform, translation_key]] of Object.entries(REG)) {
    entities[entity_id] = {
      entity_id,
      platform,
      translation_key,
      device_id: platform === "harvia_sauna" ? DEVICE : "other_dev",
    };
  }
  const defaults: Record<string, string> = {
    "climate.bastu_termostat": "heat",
    "sensor.bastu_temperatur": "82",
    "sensor.bastu_maltemperatur": "90",
    "sensor.bastu_luftfuktighet": "12",
    "sensor.bastu_temperaturtrend": "1",
    "sensor.bastu_effekt": "6000",
    "switch.bastu_strom": "on",
    "switch.bastu_belysning": "on",
    "switch.bastu_anggenerator": "off",
    "binary_sensor.bastu_uppvarmning_aktiv": "on",
    "binary_sensor.bastu_anga_aktiv": "off",
    "binary_sensor.bastu_dorr": "off",
    "binary_sensor.bastu_sakerhetsrela": "on",
    "sensor.bastu_statuskoder": "0",
    "sensor.bastu_totala_timmar": "1234",
    "sensor.vader_temp": "5",
  };
  for (const [id, state] of Object.entries({ ...defaults, ...states })) {
    st[id] = { entity_id: id, state, attributes: attrs[id] ?? {} };
  }
  return {
    states: st,
    entities,
    devices: {
      [DEVICE]: {
        id: DEVICE,
        name: "Bastu",
        model: "CX110 Xenio",
        identifiers: [["harvia_sauna", "cloud-uuid-1"]],
      },
    },
  };
}

describe("autodetect", () => {
  it("finds the harvia device and ignores other platforms", () => {
    const devices = findDevicesForPlatform(makeHass(), HARVIA_PLATFORM);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ deviceId: DEVICE, name: "Bastu" });
  });

  it("resolves entities by (domain, translation_key), not by slug", () => {
    const e = resolveEntities(makeHass(), DEVICE, HARVIA_PLATFORM, {
      power: { domain: "switch", translationKey: "power" },
      powerSensor: { domain: "sensor", translationKey: "power" },
    });
    // shared translation_key 'power' must split by domain
    expect(e.power).toBe("switch.bastu_strom");
    expect(e.powerSensor).toBe("sensor.bastu_effekt");
  });
});

describe("a sauna sensor next to the heater", () => {
  // The sensor device of v2.11.0b18, listed before the heater.
  function withSensor(): Hass {
    const hass = makeHass();
    const sensor = (entity_id: string, translation_key: string) => ({
      [entity_id]: {
        entity_id,
        platform: HARVIA_PLATFORM,
        translation_key,
        device_id: "sensor_dev",
      },
    });
    hass.entities = {
      ...sensor("sensor.givare_temperatur", "current_temperature"),
      ...sensor("sensor.givare_maltemperatur", "target_temperature"),
      ...sensor("binary_sensor.givare_klar", "ready"),
      ...hass.entities,
    };
    return hass;
  }

  it("defaults to the heater", () => {
    const ids = harviaAdapter.resolveEntityIds(withSensor(), {} as never);
    expect(ids.thermostat).toBe("climate.bastu_termostat");
    expect(harviaAdapter.detect(withSensor()).map((d) => d.deviceId)).toEqual([
      DEVICE,
      "sensor_dev",
    ]);
  });

  it("still uses the sensor when it is chosen", () => {
    const ids = harviaAdapter.resolveEntityIds(withSensor(), {
      device_id: "sensor_dev",
    } as never);
    expect(ids.currentTemperature).toBe("sensor.givare_temperatur");
    expect(ids.thermostat).toBeUndefined();
  });
});

describe("adapter registry", () => {
  it("is keyed by integration and resolves the harvia adapter", () => {
    expect(getAllAdapterIds()).toContain(HARVIA_PLATFORM);
    expect(getAdapter(HARVIA_PLATFORM)).toBe(harviaAdapter);
  });

  it("auto-picks the harvia integration when a device is present", () => {
    expect(pickIntegration(makeHass())?.id).toBe(HARVIA_PLATFORM);
    expect(detectAllDevices(makeHass())).toHaveLength(1);
  });

  it("returns no integration when nothing is installed", () => {
    const empty: Hass = { states: {}, entities: {}, devices: {} };
    expect(pickIntegration(empty)).toBeUndefined();
  });
});

describe("harvia adapter readState", () => {
  it("normalizes a heating state", () => {
    const s = harviaAdapter.readState(makeHass(), {
      type: "custom:sauna-card",
    });
    expect(s).not.toBeNull();
    expect(s).toMatchObject({
      integration: HARVIA_PLATFORM,
      deviceId: DEVICE,
      model: "xenio",
      status: "heating",
      currentTemp: 82,
      targetTemp: 90,
      humidity: 12,
      power: 6000,
      doorOpen: false,
      heatingActive: true,
      steamActive: false,
    });
    expect(s!.entities.thermostat).toBe("climate.bastu_termostat");
  });

  it("ignores the static heat_up_time sensor for the ready ETA", () => {
    // heat_up_time is not a live countdown (it reads the same value even while
    // off), so it must not drive the ETA — the trend-derived 8 min stands.
    const s = harviaAdapter.readState(
      makeHass({ "sensor.bastu_uppvarmningstid": "12" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.readyEtaMinutes).toBe(8);
  });

  it("normalizes diagnostic string, numeric and binary sensors", () => {
    const s = harviaAdapter.readState(makeHass(), {
      type: "custom:sauna-card",
    });
    expect(s!.statusCodes).toBe("0");
    expect(s!.totalHours).toBe(1234);
    expect(s!.safetyRelay).toBe(true);
    // An unmapped diagnostic stays undefined so its item hides.
    expect(s!.panelTemp).toBeUndefined();
  });

  it("normalizes auxiliary switch states by logical key", () => {
    const s = harviaAdapter.readState(makeHass(), {
      type: "custom:sauna-card",
    });
    // power=on, light=on, steamer=off are in the fixture; the rest are absent.
    expect(s!.switches).toEqual({ power: true, light: true, steamer: false });
    // Fields with no entity in the fixture stay undefined (item then hides).
    expect(s!.targetHumidity).toBeUndefined();
    expect(s!.lastSessionMaxTemp).toBeUndefined();
  });

  it("derives 'ready' when at target and not heating", () => {
    const s = harviaAdapter.readState(
      makeHass({
        "binary_sensor.bastu_uppvarmning_aktiv": "off",
        "sensor.bastu_temperatur": "90",
      }),
      { type: "custom:sauna-card" },
    );
    expect(s!.status).toBe("ready");
  });

  it("derives 'idle' when on, not heating, below target", () => {
    const s = harviaAdapter.readState(
      makeHass({
        "binary_sensor.bastu_uppvarmning_aktiv": "off",
        "sensor.bastu_temperatur": "40",
      }),
      { type: "custom:sauna-card" },
    );
    expect(s!.status).toBe("idle");
  });

  it("derives 'off' only when genuinely off (no heating, draw or ready)", () => {
    // switch.power is authoritative when present: heat_on, draw and ready are all
    // off here, so the off switch wins (the climate fixture default is irrelevant).
    const s = harviaAdapter.readState(
      makeHass({
        "switch.bastu_strom": "off",
        "binary_sensor.bastu_uppvarmning_aktiv": "off",
        "sensor.bastu_effekt": "0",
      }),
      {
        type: "custom:sauna-card",
      },
    );
    expect(s!.status).toBe("off");
    expect(s!.powerOn).toBe(false);
  });

  it("treats an app-started session (heating without power switch) as on", () => {
    // Harvia app start leaves switch.power off, but heat_on + draw are live —
    // those alone must read as a running, heating session.
    const s = harviaAdapter.readState(
      makeHass({ "switch.bastu_strom": "off" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.status).toBe("heating");
    expect(s!.powerOn).toBe(true);
  });

  // After a stop heat_on can stay on until the heater's next report (recorded
  // 2026-12-26: switch off 18:50:39, draw 0 a second later, heat_on still on
  // minutes after). T is when heat_on came on; the switch time is relative.
  describe("heat_on left over after a stop", () => {
    const T = Date.parse("2026-12-26T17:50:25.960Z");
    const read = (o: {
      switchAt: number;
      draw?: string;
      unit?: string;
      ready?: string;
      power?: string;
    }) => {
      const hass = makeHass({
        "switch.bastu_strom": o.power ?? "off",
        "binary_sensor.bastu_uppvarmning_aktiv": "on",
        "sensor.bastu_effekt": o.draw ?? "0",
        "binary_sensor.bastu_klar": o.ready ?? "off",
        "sensor.bastu_temperatur": "17",
      });
      const at = (ms: number) => new Date(T + ms).toISOString();
      hass.states["binary_sensor.bastu_uppvarmning_aktiv"].last_changed = at(0);
      hass.states["switch.bastu_strom"].last_changed = at(o.switchAt);
      if (o.unit)
        hass.states["sensor.bastu_effekt"].attributes = {
          unit_of_measurement: o.unit,
        };
      return harviaAdapter.readState(hass, { type: "custom:sauna-card" })!;
    };

    it("reads off, dated when the switch went off", () => {
      const s = read({ switchAt: 13_180 });
      expect(s.status).toBe("off");
      expect(s.powerOn).toBe(false);
      expect(s.heatingActive).toBe(false);
      expect(s.powerChangedAt).toBe(T + 13_180);
    });

    it.each([
      ["the heater still draws power", { switchAt: 13_180, draw: "6800" }],
      [
        "a sensor in kW still draws power",
        { switchAt: 13_180, draw: "6.8", unit: "kW" },
      ],
      ["the draw is unknown", { switchAt: 13_180, draw: "unavailable" }],
      ["the session is still ready", { switchAt: 13_180, ready: "on" }],
      ["the switch is on", { switchAt: 13_180, power: "on" }],
      ["the heating came on after the switch (app)", { switchAt: -60_000 }],
      ["both changed at once (a restart)", { switchAt: 1_000 }],
    ])("still reads on when %s", (_name, o) => {
      expect(read(o).powerOn).toBe(true);
    });
  });

  it("treats the per-session ready latch as on even without a switch signal", () => {
    // Holding at temperature: heat_on + draw have cycled off and the switch is
    // off, but the integration's ready latch is set — still a running session.
    const s = harviaAdapter.readState(
      makeHass({
        "switch.bastu_strom": "off",
        "binary_sensor.bastu_uppvarmning_aktiv": "off",
        "sensor.bastu_effekt": "0",
        "binary_sensor.bastu_klar": "on",
        "sensor.bastu_temperatur": "90",
      }),
      { type: "custom:sauna-card" },
    );
    expect(s!.powerOn).toBe(true);
    expect(s!.status).toBe("ready");
  });

  it("treats real power draw as on even when heat_on is off", () => {
    // Isolate the draw signal: switch and heat_on off, only draw is live.
    const s = harviaAdapter.readState(
      makeHass({
        "switch.bastu_strom": "off",
        "binary_sensor.bastu_uppvarmning_aktiv": "off",
        "sensor.bastu_effekt": "3000",
        "sensor.bastu_temperatur": "40",
      }),
      { type: "custom:sauna-card" },
    );
    expect(s!.status).toBe("idle");
  });

  it("stays off when power draw is below the threshold", () => {
    const s = harviaAdapter.readState(
      makeHass({
        "switch.bastu_strom": "off",
        "binary_sensor.bastu_uppvarmning_aktiv": "off",
        "sensor.bastu_effekt": "10",
      }),
      { type: "custom:sauna-card" },
    );
    expect(s!.status).toBe("off");
  });

  it("returns null when no harvia device is present", () => {
    const empty: Hass = { states: {}, entities: {}, devices: {} };
    expect(
      harviaAdapter.readState(empty, { type: "custom:sauna-card" }),
    ).toBeNull();
  });

  it("derives ready ETA from the temperature trend while heating", () => {
    // current 82, target 90, trend 1 °C/min → ceil(8/1) = 8
    const s = harviaAdapter.readState(makeHass(), {
      type: "custom:sauna-card",
    });
    expect(s!.readyEtaMinutes).toBe(8);
  });

  it("has no ready ETA when not heating or trend is non-positive", () => {
    const notHeating = harviaAdapter.readState(
      makeHass({ "binary_sensor.bastu_uppvarmning_aktiv": "off" }),
      { type: "custom:sauna-card" },
    );
    expect(notHeating!.readyEtaMinutes).toBeUndefined();

    const flatTrend = harviaAdapter.readState(
      makeHass({ "sensor.bastu_temperaturtrend": "0" }),
      { type: "custom:sauna-card" },
    );
    expect(flatTrend!.readyEtaMinutes).toBeUndefined();
  });

  it("ignores unavailable numeric states", () => {
    const s = harviaAdapter.readState(
      makeHass({ "sensor.bastu_luftfuktighet": "unavailable" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.humidity).toBeUndefined();
  });

  it("prefers the live time_to_ready sensor over the local trend estimate", () => {
    // trend would give 8 min; the integration's live sensor (15) wins.
    const s = harviaAdapter.readState(
      makeHass({ "sensor.bastu_tid_till_klar": "15" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.readyEtaMinutes).toBe(15);
  });

  it("treats a present time_to_ready of 0 as ready (no ETA), not a fallback", () => {
    // A present sensor is trusted: 0 means the ready threshold is reached, so the
    // ETA clears. Falling back to the trend here would resurrect a stale "ready in".
    const s = harviaAdapter.readState(
      makeHass({ "sensor.bastu_tid_till_klar": "0" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.readyEtaMinutes).toBeUndefined();
  });

  it("falls back to the trend estimate when time_to_ready is unavailable", () => {
    // Disabled/absent sensor → undefined → the local trend estimate (8) stands.
    const s = harviaAdapter.readState(
      makeHass({ "sensor.bastu_tid_till_klar": "unknown" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.readyEtaMinutes).toBe(8);
  });

  it("treats the latched ready binary sensor as authoritative for status", () => {
    // Still heating and below target, but the integration latched ready.
    const s = harviaAdapter.readState(
      makeHass({ "binary_sensor.bastu_klar": "on" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.ready).toBe(true);
    expect(s!.status).toBe("ready");
  });

  it("reads the statistics sensors and record attributes", () => {
    const s = harviaAdapter.readState(
      makeHass(
        {
          "sensor.bastu_senaste_energi": "7.5",
          "sensor.bastu_pass_denna_vecka": "3",
          "sensor.bastu_rekord": "42",
          "binary_sensor.bastu_molnanslutning": "on",
          "sensor.bastu_klar_kl": "2026-06-14T18:30:00+00:00",
        },
        {
          "sensor.bastu_rekord": {
            hottest_session_c: 95,
            longest_session_min: 120,
          },
        },
      ),
      { type: "custom:sauna-card" },
    );
    expect(s!.lastSessionEnergy).toBe(7.5);
    expect(s!.sessionsWeek).toBe(3);
    expect(s!.recordsTotal).toBe(42);
    expect(s!.recordMaxTemp).toBe(95);
    expect(s!.recordDurationMin).toBe(120);
    expect(s!.cloudConnected).toBe(true);
    expect(s!.readyAtIso).toBe("2026-06-14T18:30:00+00:00");
  });

  it("reads climate presets from the thermostat attributes, dropping 'none'", () => {
    const s = harviaAdapter.readState(
      makeHass(
        {},
        {
          "climate.bastu_termostat": {
            preset_modes: ["none", "Sauna", "Löyly"],
            preset_mode: "Sauna",
          },
        },
      ),
      { type: "custom:sauna-card" },
    );
    expect(s!.presetModes).toEqual(["Sauna", "Löyly"]);
    expect(s!.activePreset).toBe("Sauna");
  });

  it("leaves activePreset undefined when 'none' is selected", () => {
    const s = harviaAdapter.readState(
      makeHass(
        {},
        {
          "climate.bastu_termostat": {
            preset_modes: ["none", "Sauna"],
            preset_mode: "none",
          },
        },
      ),
      { type: "custom:sauna-card" },
    );
    expect(s!.activePreset).toBeUndefined();
  });

  it("reads the preheat schedule and calibration state", () => {
    const s = harviaAdapter.readState(
      makeHass(
        {
          "datetime.bastu_nasta_pass": "2026-06-14T20:00:00+00:00",
          "sensor.bastu_planerad_start": "2026-06-14T18:45:00+00:00",
        },
        {
          "sensor.bastu_planerad_start": { model_calibrated: false },
        },
      ),
      { type: "custom:sauna-card" },
    );
    expect(s!.nextSessionIso).toBe("2026-06-14T20:00:00+00:00");
    expect(s!.plannedStartIso).toBe("2026-06-14T18:45:00+00:00");
    expect(s!.preheatCalibrated).toBe(false);
  });

  it.each([
    ["is not planned", { ready_at: null }, undefined],
    [
      "is planned",
      { ready_at: "2026-06-14T22:00:00+00:00" },
      "2026-06-14T22:00:00+00:00",
    ],
    ["has no plan to compare with", {}, "2026-06-14T22:00:00+00:00"],
  ])("reads a next-session time that %s", (_name, attributes, expected) => {
    const s = harviaAdapter.readState(
      makeHass(
        {
          "datetime.bastu_nasta_pass": "2026-06-14T22:00:00+00:00",
          "sensor.bastu_planerad_start": "unknown",
        },
        { "sensor.bastu_planerad_start": attributes },
      ),
      { type: "custom:sauna-card" },
    );
    expect(s!.nextSessionIso).toBe(expected);
    expect(s!.nextSessionKnown).toBe(true);
  });

  it("normalizes the ambilight switch by logical key", () => {
    const s = harviaAdapter.readState(
      makeHass({ "switch.bastu_ambilight": "on" }),
      { type: "custom:sauna-card" },
    );
    expect(s!.switches?.ambilight).toBe(true);
  });

  it("resolves serviceDeviceId from the Harvia cloud identifier", () => {
    // deviceId is the HA registry id; serviceDeviceId is the cloud id the
    // harvia_sauna.* services key on.
    const s = harviaAdapter.readState(makeHass(), {
      type: "custom:sauna-card",
    });
    expect(s!.deviceId).toBe(DEVICE);
    expect(s!.serviceDeviceId).toBe("cloud-uuid-1");
  });

  it("falls back serviceDeviceId to the registry id without a Harvia identifier", () => {
    const hass = makeHass();
    hass.devices![DEVICE].identifiers = [];
    const s = harviaAdapter.readState(hass, { type: "custom:sauna-card" });
    expect(s!.serviceDeviceId).toBe(DEVICE);
  });
});
