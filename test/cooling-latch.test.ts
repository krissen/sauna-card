import { describe, expect, it } from "vitest";
import { CoolingLatch } from "../src/cooling-latch";
import type { SaunaState } from "../src/types";

const off = (deviceId: string, power = "switch.power"): SaunaState =>
  ({
    deviceId,
    status: "off",
    currentTemp: 24,
    entities: { power, currentTemperature: "sensor.temp" },
  }) as unknown as SaunaState;

describe("CoolingLatch", () => {
  it("closes a pass once an off sauna shows Off, and keeps it closed", () => {
    const latch = new CoolingLatch();
    latch.observe(off("a"), false, 1000);
    expect(latch.closed(off("a"), 1000)).toBe(true);
  });

  it("opens again for a later pass end", () => {
    const latch = new CoolingLatch();
    latch.observe(off("a"), false, 1000);
    expect(latch.closed(off("a"), 2000)).toBe(false);
  });

  it("never carries a closed pass to another sauna", () => {
    const latch = new CoolingLatch();
    latch.observe(off("a"), false, 1000);
    // The other sauna's pass ended earlier and is still cooling.
    expect(latch.closed(off("b"), 500)).toBe(false);
    expect(latch.closed(off("a", "switch.other"), 500)).toBe(false);
  });

  it("does not close while the sauna still cools", () => {
    const latch = new CoolingLatch();
    latch.observe(off("a"), true, 1000);
    expect(latch.closed(off("a"), 1000)).toBe(false);
  });
});
