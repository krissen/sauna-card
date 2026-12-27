import { describe, it, expect, vi } from "vitest";
import type {
  Hass,
  HassEntityState,
  SaunaCardConfig,
  SaunaState,
} from "../src/types";
import { buildSaunaState } from "../src/adapters/build-state";
import { setActive, setTargetTemperature } from "../src/controls";
import { BADGE_ITEMS, type TFn } from "../src/status";
import { fetchHistory } from "../src/utils/history";
import { graphPhase } from "../src/graph-phase";
import { RunningLatch } from "../src/running-latch";
import { SaunaCard, pendingTargetSettled } from "../src/sauna-card";
import { SaunaCardEditor } from "../src/sauna-card-editor";
import { fromCelsius, hassTempUnit, toCelsius } from "../src/utils/temperature";

type HaUnit = "°C" | "°F";
type Source = "sensor °C" | "sensor °F" | "climate only";
const UNITS: HaUnit[] = ["°C", "°F"];
const SOURCES: Source[] = ["sensor °C", "sensor °F", "climate only"];

// The one physical sauna every cell describes: 60 °C now, 80 °C target.
const PHYS_CUR = 60;
const PHYS_TGT = 80;

const tr: TFn = (key) => key;

interface Fixture {
  hass: Hass;
  calls: Array<[string, string, Record<string, unknown>]>;
  state: SaunaState;
}

function fixture(haUnit: HaUnit, source: Source): Fixture {
  const states: Record<string, HassEntityState> = {
    "climate.bastu": {
      entity_id: "climate.bastu",
      state: "heat",
      // Real Home Assistant rounds climate attributes to whole degrees.
      attributes: {
        current_temperature: Math.round(fromCelsius(PHYS_CUR, haUnit)),
        temperature: Math.round(fromCelsius(PHYS_TGT, haUnit)),
        min_temp: Math.round(fromCelsius(40, haUnit)),
        max_temp: Math.round(fromCelsius(110, haUnit)),
      },
    },
  };
  const entities: Record<string, string> = { thermostat: "climate.bastu" };
  if (source !== "climate only") {
    const unit: HaUnit = source === "sensor °C" ? "°C" : "°F";
    states["sensor.cur"] = {
      entity_id: "sensor.cur",
      state: String(fromCelsius(PHYS_CUR, unit)),
      attributes: { unit_of_measurement: unit },
    };
    states["sensor.tgt"] = {
      entity_id: "sensor.tgt",
      state: String(fromCelsius(PHYS_TGT, unit)),
      attributes: { unit_of_measurement: unit },
    };
    entities.currentTemperature = "sensor.cur";
    entities.targetTemperature = "sensor.tgt";
  }
  const calls: Array<[string, string, Record<string, unknown>]> = [];
  const hass: Hass = {
    states,
    entities: {},
    devices: {},
    config: { unit_system: { temperature: haUnit } },
    callService: (domain, service, data) => {
      calls.push([domain, service, data ?? {}]);
      return Promise.resolve();
    },
  };
  const state = buildSaunaState(hass, "harvia_sauna", "dev", entities);
  return { hass, calls, state };
}

/** The card's private surface this matrix drives. */
interface CardPriv {
  hass?: Hass;
  _config: SaunaCardConfig;
  _pendingTarget?: number;
  _cooldownAnchor?: { baselineTemp: number };
  _cooldownTargetC(): number | undefined;
  _step(s: SaunaState, dir: 1 | -1): void;
  _advanceLatchAndGraph(): void;
  updated(changed: Map<string, unknown>): void;
}

function card(hass: Hass): CardPriv {
  const c = new SaunaCard() as unknown as CardPriv;
  c.hass = hass;
  return c;
}

const last = <T>(arr: T[]): T => arr[arr.length - 1];

/** The °C a `climate.set_temperature` payload resolves to on the device. */
function resolvedC(sent: number, haUnit: HaUnit): number {
  return haUnit === "°F" ? Math.trunc((sent - 32) / 1.8) : sent;
}

describe("units invariant matrix", () => {
  for (const haUnit of UNITS) {
    for (const source of SOURCES) {
      describe(`HA ${haUnit} × ${source}`, () => {
        const { hass, calls, state } = fixture(haUnit, source);

        it("normalizes to the physical °C", () => {
          expect(state.tempUnit).toBe(haUnit);
          expect(state.currentTemp).toBeCloseTo(PHYS_CUR, 6);
          expect(state.targetTemp).toBeCloseTo(PHYS_TGT, 6);
          expect(state.status).toBe("idle");
        });

        it("displays in Home Assistant's unit", () => {
          expect(BADGE_ITEMS.current_temp.value(state, tr)).toEqual({
            text: `${Math.round(fromCelsius(PHYS_CUR, haUnit))}°`,
          });
          expect(BADGE_ITEMS.target_temp.value(state, tr)).toEqual({
            text: `${Math.round(fromCelsius(PHYS_TGT, haUnit))}°`,
          });
        });

        it("steps about five displayed degrees, keeping whole °C", () => {
          const c = card(hass);
          c._step(state, 1);
          const up = c._pendingTarget;
          expect(up).toBe(haUnit === "°F" ? 83 : 85);
          expect(resolvedC(last(calls)[2].temperature as number, haUnit)).toBe(
            up,
          );

          calls.length = 0;
          c._pendingTarget = undefined;
          c._step(state, -1);
          const down = c._pendingTarget;
          expect(down).toBe(haUnit === "°F" ? 77 : 75);
          expect(resolvedC(last(calls)[2].temperature as number, haUnit)).toBe(
            down,
          );
        });

        it("starts the session with the whole °C target", () => {
          setActive(hass, state, true);
          expect(last(calls)).toEqual([
            "harvia_sauna",
            "set_session",
            { device_id: "dev", target_temp: 80, active: true },
          ]);
        });

        it("starts a manual sauna through the same power call", () => {
          const manual = buildSaunaState(hass, "manual", "m", {
            power: "switch.power",
          });
          setActive(hass, manual, true);
          expect(last(calls)).toEqual([
            "homeassistant",
            "turn_on",
            { entity_id: "switch.power" },
          ]);
          setActive(
            hass,
            { ...manual, entities: { thermostat: "climate.bastu" } },
            true,
          );
          expect(last(calls)).toEqual([
            "climate",
            "turn_on",
            { entity_id: "climate.bastu" },
          ]);
        });

        it("takes the same hold-latch decision", () => {
          const latch = new RunningLatch();
          const near: SaunaState = {
            ...state,
            status: "heating",
            currentTemp: 78,
            targetTemp: 80,
            powerOn: true,
            switchPower: false,
          };
          latch.advance(near);
          const held = latch.apply({
            ...near,
            powerOn: undefined,
            status: "off",
          });
          expect(held?.powerOn).toBe(true);
          expect(held?.status).toBe("ready");
        });

        it("graphs history in °C", async () => {
          expect(
            graphPhase(
              "heating",
              state.currentTemp,
              state.targetTemp,
              undefined,
            ),
          ).toBe("heatup");
          if (source === "climate only") return; // no temperature sensor to backfill
          const rows = source === "sensor °C" ? ["60"] : ["140"];
          const h = {
            ...hass,
            callWS: vi.fn().mockResolvedValue({
              "sensor.cur": rows.map((s) => ({ s, lu: 10 })),
            }),
          } as unknown as Hass;
          const out = await fetchHistory(
            h,
            "sensor.cur",
            new Date(0),
            new Date(20_000),
          );
          expect(out).toHaveLength(1);
          expect(out[0].temp).toBeCloseTo(PHYS_CUR, 6);
        });

        it("reads cooldown_target_temp in Home Assistant's unit", () => {
          const c = card(hass);
          c._config = {
            type: "custom:sauna-card",
            cooldown_target_temp: fromCelsius(25, haUnit),
          };
          expect(c._cooldownTargetC()).toBeCloseTo(25, 6);
          c._config = { type: "custom:sauna-card" };
          expect(c._cooldownTargetC()).toBeUndefined();
        });
      });
    }
  }

  it("sends the same service calls whatever the source unit", () => {
    const byHaUnit = new Map<
      HaUnit,
      [string, string, Record<string, unknown>]
    >();
    for (const haUnit of UNITS) {
      for (const source of SOURCES) {
        const { hass, calls, state } = fixture(haUnit, source);
        setActive(hass, state, true);
        const payload = last(calls);
        const prev = byHaUnit.get(haUnit);
        if (prev) expect(payload).toEqual(prev);
        else byHaUnit.set(haUnit, payload);
        // The integration always receives whole °C, whichever unit HA speaks.
        expect(payload[2].target_temp).toBe(80);
      }
    }
  });
});

describe("°F edge cases (ORDER #4)", () => {
  it("sends 185 °F as 85 °C to set_session", () => {
    const hass = {
      states: {
        "climate.bastu": {
          entity_id: "climate.bastu",
          state: "heat",
          attributes: { temperature: 185, current_temperature: 150 },
        },
      },
      config: { unit_system: { temperature: "°F" } },
      callService: vi.fn().mockResolvedValue(undefined),
    } as unknown as Hass;
    const s = buildSaunaState(hass, "harvia_sauna", "dev", {
      thermostat: "climate.bastu",
    });
    expect(s.targetTemp).toBeCloseTo(85, 6);
    setActive(hass, s, true);
    const call = (hass.callService as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe("harvia_sauna");
    expect(call[1]).toBe("set_session");
    expect(call[2]).toMatchObject({ target_temp: 85 });
  });

  it("clamps to 40–110 °C before converting to °F", () => {
    const f = fixture("°F", "climate only");
    const sentF = (t: number): number => {
      setTargetTemperature(f.hass, f.state, t);
      return last(f.calls)[2].temperature as number;
    };
    expect(sentF(39)).toBe(104.01);
    expect(sentF(40)).toBe(104.01);
    expect(sentF(110)).toBe(230);
    expect(sentF(120)).toBe(230);

    const c = fixture("°C", "climate only");
    const sentC = (t: number): number => {
      setTargetTemperature(c.hass, c.state, t);
      return last(c.calls)[2].temperature as number;
    };
    expect(sentC(39)).toBe(40);
    expect(sentC(110)).toBe(110);
    expect(sentC(120)).toBe(110);
  });

  it("releases the pending target once the °F thermostat reports it", () => {
    const { hass } = fixture("°F", "climate only");
    const c = card(hass);
    c._config = {
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: { thermostat: "climate.bastu" },
    };
    c._pendingTarget = 80;
    c.updated(new Map([["hass", true]]));
    expect(c._pendingTarget).toBeUndefined();

    // A target the device has not reached yet stays latched.
    c._pendingTarget = 85;
    c.updated(new Map([["hass", true]]));
    expect(c._pendingTarget).toBe(85);
  });

  it("assumes °C when hass.config is missing entirely", () => {
    const hass: Hass = {
      states: {
        "climate.x": {
          entity_id: "climate.x",
          state: "heat",
          attributes: { current_temperature: 60, temperature: 80 },
        },
      },
    };
    expect(hassTempUnit(hass)).toBe("°C");
    const s = buildSaunaState(hass, "harvia_sauna", "d", {
      thermostat: "climate.x",
    });
    expect(s.currentTemp).toBe(60);
    expect(s.targetTemp).toBe(80);
    expect(s.tempUnit).toBe("°C");
  });
});

describe("rendered card display", () => {
  const REG = {
    "switch.power": {
      entity_id: "switch.power",
      platform: "harvia_sauna",
      translation_key: "power",
      device_id: "d1",
    },
    "binary_sensor.heat": {
      entity_id: "binary_sensor.heat",
      platform: "harvia_sauna",
      translation_key: "heat_on",
      device_id: "d1",
    },
    "sensor.cur": {
      entity_id: "sensor.cur",
      platform: "harvia_sauna",
      translation_key: "current_temperature",
      device_id: "d1",
    },
    "sensor.tgt": {
      entity_id: "sensor.tgt",
      platform: "harvia_sauna",
      translation_key: "target_temperature",
      device_id: "d1",
    },
  };

  const renderedHass = (unit: HaUnit, curC: number, tgtC: number): Hass =>
    ({
      states: {
        "switch.power": {
          entity_id: "switch.power",
          state: "on",
          attributes: {},
        },
        "binary_sensor.heat": {
          entity_id: "binary_sensor.heat",
          state: "on",
          attributes: {},
        },
        "sensor.cur": {
          entity_id: "sensor.cur",
          state: String(curC),
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.tgt": {
          entity_id: "sensor.tgt",
          state: String(tgtC),
          attributes: { unit_of_measurement: "°C" },
        },
      },
      entities: REG,
      devices: { d1: { id: "d1", name: "Bastu" } },
      config: { unit_system: { temperature: unit } },
    }) as unknown as Hass;

  for (const unit of UNITS) {
    it(`shows hero, target and graph aria in ${unit}`, async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(1_700_000_000_000));
      try {
        const card = new SaunaCard();
        card.setConfig({
          type: "custom:sauna-card",
          layout: "thermostat-hero",
        });
        document.body.appendChild(card);

        card.hass = renderedHass(unit, 60, 80);
        await card.updateComplete;

        const hero = card.shadowRoot!.querySelector(".cur")!.textContent!;
        expect(hero).toContain(`${Math.round(fromCelsius(60, unit))}°`);
        expect(hero).toContain(unit === "°F" ? "F" : "C");
        expect(card.shadowRoot!.querySelector(".tval")!.textContent).toContain(
          `${Math.round(fromCelsius(80, unit))}`,
        );

        vi.advanceTimersByTime(60_000);
        card.hass = renderedHass(unit, 66, 80);
        await card.updateComplete;
        const fig = card.shadowRoot!.querySelector("figure.graph");
        expect(fig).toBeTruthy();
        const aria = fig!.getAttribute("aria-label")!;
        expect(aria).toContain(`${Math.round(fromCelsius(66, unit))}`);
        expect(aria).toContain(`${Math.round(fromCelsius(80, unit))}`);

        document.body.removeChild(card);
      } finally {
        vi.useRealTimers();
      }
    });
  }
});

describe("trend unit", () => {
  const trendHass = (unit: HaUnit): Hass =>
    ({
      states: {
        "sensor.trend": {
          entity_id: "sensor.trend",
          state: "1.8",
          attributes: { unit_of_measurement: "°F/min" },
        },
      },
      config: { unit_system: { temperature: unit } },
    }) as unknown as Hass;

  it("normalizes a °F/min trend sensor to °C/min (adapter)", () => {
    const s = buildSaunaState(trendHass("°F"), "manual", "m", {
      tempTrend: "sensor.trend",
    });
    expect(s.tempTrend).toBeCloseTo(1, 6);
  });

  it("shows the trend in HA's unit in the badge", () => {
    const inF = buildSaunaState(trendHass("°F"), "manual", "m", {
      tempTrend: "sensor.trend",
    });
    expect(
      BADGE_ITEMS.temp_trend.value(
        { ...inF, numberDisplay: { locale: "en" } },
        tr,
      ),
    ).toEqual({
      text: "+1.8",
      unit: "°/min",
    });
    const inC = buildSaunaState(trendHass("°C"), "manual", "m", {
      tempTrend: "sensor.trend",
    });
    expect(
      BADGE_ITEMS.temp_trend.value(
        { ...inC, numberDisplay: { locale: "en" } },
        tr,
      ),
    ).toEqual({
      text: "+1.0",
      unit: "°/min",
    });
  });
});

describe("auxiliary temperatures", () => {
  it("converts lastSession/main/ext/panel from °F sensors", () => {
    const hass = {
      states: {
        "sensor.last": {
          entity_id: "sensor.last",
          state: "140",
          attributes: { unit_of_measurement: "°F" },
        },
        "sensor.main": {
          entity_id: "sensor.main",
          state: "176",
          attributes: { unit_of_measurement: "°F" },
        },
        "sensor.ext": {
          entity_id: "sensor.ext",
          state: "158",
          attributes: { unit_of_measurement: "°F" },
        },
        "sensor.panel": {
          entity_id: "sensor.panel",
          state: "122",
          attributes: { unit_of_measurement: "°F" },
        },
      },
      config: { unit_system: { temperature: "°C" } },
    } as unknown as Hass;
    const s = buildSaunaState(hass, "harvia_sauna", "d", {
      lastSessionMaxTemp: "sensor.last",
      mainSensorTemp: "sensor.main",
      extSensorTemp: "sensor.ext",
      panelTemp: "sensor.panel",
    });
    expect(s.lastSessionMaxTemp).toBeCloseTo(60, 6);
    expect(s.mainSensorTemp).toBeCloseTo(80, 6);
    expect(s.extSensorTemp).toBeCloseTo(70, 6);
    expect(s.panelTemp).toBeCloseTo(50, 6);
  });
});

describe("pending target release", () => {
  it("releases for every whole °C 40–110 from HA's rounded °F attribute", () => {
    for (let c = 40; c <= 110; c++) {
      // Real HA rounds climate attributes to whole °F.
      const reportedF = Math.round(fromCelsius(c, "°F"));
      const reportedC = toCelsius(reportedF, "°F");
      expect(pendingTargetSettled(c, reportedC)).toBe(true);
      expect(pendingTargetSettled(c, reportedC + 1)).toBe(false);
    }
  });

  it("releases the card's optimistic target from a rounded °F attribute", () => {
    // 41 °C is 105.8 °F, which HA reports as 106 °F.
    const hass = {
      states: {
        "climate.bastu": {
          entity_id: "climate.bastu",
          state: "heat",
          attributes: { temperature: 106 },
        },
      },
      config: { unit_system: { temperature: "°F" } },
    } as unknown as Hass;
    const c = card(hass);
    c._config = {
      type: "custom:sauna-card",
      integration: "manual",
      entity_map: { thermostat: "climate.bastu" },
    };
    c._pendingTarget = 41;
    c.updated(new Map([["hass", true]]));
    expect(c._pendingTarget).toBeUndefined();

    c._pendingTarget = 42;
    c.updated(new Map([["hass", true]]));
    expect(c._pendingTarget).toBe(42);
  });
});

describe("cooldown target through the card", () => {
  const config = (extra: Partial<SaunaCardConfig> = {}): SaunaCardConfig => ({
    type: "custom:sauna-card",
    integration: "manual",
    cooldown_target_temp: 77,
    entity_map: { thermostat: "climate.bastu", power: "switch.power" },
    ...extra,
  });

  it("reconstructs the baseline in °C after a reload (°F house)", async () => {
    const { hass } = fixture("°F", "climate only");
    hass.states["switch.power"] = {
      entity_id: "switch.power",
      state: "off",
      attributes: {},
    };
    // Recent rows: the reconstructed anchor is dropped when it is older than
    // the 24 h cap, and the driver now checks that in the same update.
    const nowSec = Math.round(Date.now() / 1000);
    const callWS = vi.fn().mockResolvedValue({
      "switch.power": [
        { s: "on", lu: nowSec - 3600 },
        { s: "off", lu: nowSec - 60 },
      ],
    });
    hass.callWS = callWS as unknown as Hass["callWS"];
    const c = card(hass);
    c._config = config();
    c._advanceLatchAndGraph();
    await new Promise((r) => setTimeout(r, 0));
    expect(callWS).toHaveBeenCalled();
    expect(c._cooldownAnchor?.baselineTemp).toBeCloseTo(25, 6);
  });

  it("anchors the cooldown in °C when the sauna is switched off (°F house)", () => {
    const { hass } = fixture("°F", "climate only");
    hass.states["switch.power"] = {
      entity_id: "switch.power",
      state: "off",
      attributes: {},
    };
    const c = card(hass);
    c._config = config();
    c._advanceLatchAndGraph(); // off
    hass.states["switch.power"].state = "on";
    c._advanceLatchAndGraph(); // running: captures the session start
    hass.states["switch.power"].state = "off";
    c._advanceLatchAndGraph(); // stop: opens the anchor
    expect(c._cooldownAnchor?.baselineTemp).toBeCloseTo(25, 6);
  });
});

describe("ETA fallback trend unit", () => {
  const hassFor = (unit: HaUnit, trendUnit: string, trend: string): Hass =>
    ({
      states: {
        "binary_sensor.heat": {
          entity_id: "binary_sensor.heat",
          state: "on",
          attributes: {},
        },
        "sensor.cur": {
          entity_id: "sensor.cur",
          state: "60",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.tgt": {
          entity_id: "sensor.tgt",
          state: "80",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.trend": {
          entity_id: "sensor.trend",
          state: trend,
          attributes: { unit_of_measurement: trendUnit },
        },
      },
      config: { unit_system: { temperature: unit } },
    }) as unknown as Hass;

  const eta = (hass: Hass): number | undefined =>
    buildSaunaState(hass, "manual", "m", {
      currentTemperature: "sensor.cur",
      targetTemperature: "sensor.tgt",
      heating: "binary_sensor.heat",
      tempTrend: "sensor.trend",
    }).readyEtaMinutes;

  it("gives the same ETA from °F/min as from °C/min", () => {
    const fromF = eta(hassFor("°F", "°F/min", "1.8"));
    const fromC = eta(hassFor("°C", "°C/min", "1.0"));
    expect(fromF).toBe(20);
    expect(fromF).toBe(fromC);
  });
});

describe("record max temperature display", () => {
  const hass = (unit: HaUnit): Hass =>
    ({
      states: {
        "sensor.records": {
          entity_id: "sensor.records",
          state: "4",
          attributes: { hottest_session_c: 80 },
        },
      },
      config: { unit_system: { temperature: unit } },
    }) as unknown as Hass;

  it("shows hottest_session_c (always °C) in HA's unit", () => {
    const inF = buildSaunaState(hass("°F"), "harvia_sauna", "d", {
      records: "sensor.records",
    });
    expect(inF.recordMaxTemp).toBe(80);
    expect(BADGE_ITEMS.record_max_temp.value(inF, tr)).toEqual({
      text: "176°",
    });
    const inC = buildSaunaState(hass("°C"), "harvia_sauna", "d", {
      records: "sensor.records",
    });
    expect(BADGE_ITEMS.record_max_temp.value(inC, tr)).toEqual({ text: "80°" });
  });
});

describe("editor temperature unit", () => {
  const schemaUnit = (unit: HaUnit): unknown => {
    const editor = new SaunaCardEditor();
    editor.setConfig({ type: "custom:sauna-card" });
    editor.hass = {
      states: {},
      config: { unit_system: { temperature: unit } },
    } as unknown as Hass;
    const schema = (
      editor as unknown as {
        _schema(): Array<{ name: string; selector: Record<string, unknown> }>;
      }
    )._schema();
    const field = schema.find((f) => f.name === "cooldown_target_temp");
    return (
      field?.selector.number as { unit_of_measurement?: string } | undefined
    )?.unit_of_measurement;
  };

  it("follows Home Assistant's unit", () => {
    expect(schemaUnit("°F")).toBe("°F");
    expect(schemaUnit("°C")).toBe("°C");
  });
});
