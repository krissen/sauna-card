import { describe, it, expect } from "vitest";
import {
  ENERGY_STAT_PERIODS,
  energyFigures,
  energyStatKeyOfItem,
  withEnergyStats,
} from "../../src/utils/energy";
import { STATISTIC_PERIODS } from "../../src/utils/statistics";
import type { Hass, SaunaState } from "../../src/types";

const ENERGY = "sensor.energy";

const hassWith = (unit = "kWh", value = "1234.5"): Hass =>
  ({
    states: {
      [ENERGY]: {
        entity_id: ENERGY,
        state: value,
        attributes: { unit_of_measurement: unit },
      },
    },
  }) as unknown as Hass;

const stateWith = (extra: Partial<SaunaState> = {}): SaunaState => ({
  integration: "manual",
  deviceId: "m",
  serviceDeviceId: "m",
  available: true,
  status: "off",
  entities: { energy: ENERGY },
  ...extra,
});

describe("energyStatKeyOfItem", () => {
  it("maps the period items and leaves energy itself alone", () => {
    expect(energyStatKeyOfItem("energy_week")).toBe("week");
    expect(energyStatKeyOfItem("energy_month")).toBe("month");
    expect(energyStatKeyOfItem("energy_year")).toBe("year");
    expect(energyStatKeyOfItem("energy_7d")).toBe("7d");
    expect(energyStatKeyOfItem("energy_30d")).toBe("30d");
    expect(energyStatKeyOfItem("energy_365d")).toBe("365d");
    expect(energyStatKeyOfItem("energy_total")).toBe("total");
    expect(energyStatKeyOfItem("energy")).toBeUndefined();
    expect(energyStatKeyOfItem("energy_bogus")).toBeUndefined();
    expect(energyStatKeyOfItem(undefined)).toBeUndefined();
  });
});

describe("ENERGY_STAT_PERIODS", () => {
  it("uses the shared period list, and no period for the total", () => {
    for (const k of ["week", "month", "year", "7d", "30d", "365d"] as const) {
      expect(ENERGY_STAT_PERIODS[k]).toBe(STATISTIC_PERIODS[k]);
    }
    expect(ENERGY_STAT_PERIODS.total).toEqual({ all: true });
  });
});

describe("energyFigures", () => {
  it("reads the energy sensor in kWh for the visible figures only", () => {
    expect(
      energyFigures(hassWith("Wh"), stateWith(), new Set(["month"]), undefined),
    ).toEqual([
      {
        key: "month",
        statisticId: ENERGY,
        period: { calendar: "month" },
        token: "1234.5",
        units: { energy: "kWh" },
        source: ENERGY,
      },
    ]);
  });

  it("requests kWh whatever unit the sensor reports", () => {
    // The recorder converts the change to the requested unit of its unit class,
    // so a Wh or MWh sensor reads correctly without any maths here.
    for (const unit of ["kWh", "Wh", "MWh"]) {
      const queries = energyFigures(
        hassWith(unit),
        stateWith(),
        new Set(["week"]),
        undefined,
      );
      expect(queries[0].units).toEqual({ energy: "kWh" });
    }
  });

  it("asks for the total without a period", () => {
    const queries = energyFigures(
      hassWith(),
      stateWith(),
      new Set(["total"]),
      undefined,
    );
    expect(queries[0]).toMatchObject({
      key: "total",
      period: { all: true },
      statisticId: ENERGY,
      source: ENERGY,
    });
  });

  it("asks for nothing without a readable energy sensor", () => {
    const unavailable = hassWith("kWh", "unavailable");
    const queries = energyFigures(
      unavailable,
      stateWith(),
      new Set(["month"]),
      undefined,
    );
    // The entity exists, so its statistics can still answer; only the token is
    // missing. Without the entity there is nothing to ask at all.
    expect(queries[0]).toMatchObject({
      statisticId: ENERGY,
      token: undefined,
    });
    const noEntity = energyFigures(
      unavailable,
      stateWith({ entities: {} }),
      new Set(["month"]),
      undefined,
    );
    expect(noEntity[0].statisticId).toBeUndefined();
  });

  it("asks for nothing when the figures are hidden", () => {
    expect(
      energyFigures(hassWith(), stateWith(), new Set(), undefined),
    ).toEqual([]);
  });
});

describe("withEnergyStats", () => {
  it("folds the figures onto the state", () => {
    const s = stateWith({ energy: 12.5 });
    expect(
      withEnergyStats(s, { values: { month: 3 }, entities: {} }),
    ).toMatchObject({ energy: 12.5, energyStats: { month: 3 } });
  });
});
