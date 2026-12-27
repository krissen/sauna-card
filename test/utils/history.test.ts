import { describe, it, expect, vi } from "vitest";
import { fetchHistory, fetchLastSession } from "../../src/utils/history";
import type { Hass } from "../../src/types";
import { NUMERIC_CASES } from "../numeric-cases";

describe("fetchHistory", () => {
  it("returns [] when hass has no callWS", async () => {
    const hass = { states: {} } as unknown as Hass;
    expect(
      await fetchHistory(hass, "sensor.t", new Date(0), new Date(1000)),
    ).toEqual([]);
  });

  it("builds a UTC history_during_period request for the entity", async () => {
    const callWS = vi.fn().mockResolvedValue({ "sensor.t": [] });
    const hass = { states: {}, callWS } as unknown as Hass;
    const start = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    const end = new Date(Date.UTC(2026, 0, 2, 4, 0, 0));
    await fetchHistory(hass, "sensor.t", start, end);
    expect(callWS).toHaveBeenCalledTimes(1);
    const msg = callWS.mock.calls[0][0];
    expect(msg).toMatchObject({
      type: "history/history_during_period",
      start_time: "2026-01-02T03:04:05.000Z",
      end_time: "2026-01-02T04:00:00.000Z",
      entity_ids: ["sensor.t"],
      no_attributes: true,
      significant_changes_only: false,
    });
  });

  it("parses rows into (ms, temp) and prefers last_changed", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "sensor.t": [
        { s: "40.5", lu: 1000, lc: 1000 },
        { s: "55", lu: 1200, lc: 1180 },
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    const out = await fetchHistory(
      hass,
      "sensor.t",
      new Date(0),
      new Date(5_000_000),
    );
    expect(out).toEqual([
      { t: 1_000_000, temp: 40.5 },
      { t: 1_180_000, temp: 55 },
    ]);
  });

  it("skips unavailable / non-numeric rows", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "sensor.t": [
        { s: "unavailable", lu: 1000 },
        { s: "unknown", lu: 1100 },
        { s: "60", lu: 1200 },
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    const out = await fetchHistory(
      hass,
      "sensor.t",
      new Date(0),
      new Date(5_000_000),
    );
    expect(out).toEqual([{ t: 1_200_000, temp: 60 }]);
  });

  it("clamps a pre-window start-state row to start and drops post-end rows", async () => {
    const start = new Date(1_000_000);
    const end = new Date(2_000_000);
    const callWS = vi.fn().mockResolvedValue({
      "sensor.t": [
        { s: "20", lu: 100 }, // 100_000 ms — well before start → clamp to start
        { s: "50", lu: 1500 }, // 1_500_000 ms — inside the window
        { s: "99", lu: 3000 }, // 3_000_000 ms — after end → dropped
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    const out = await fetchHistory(hass, "sensor.t", start, end);
    expect(out).toEqual([
      { t: 1_000_000, temp: 20 },
      { t: 1_500_000, temp: 50 },
    ]);
  });

  it("returns [] when the entity is absent from the response", async () => {
    const callWS = vi.fn().mockResolvedValue({});
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(
      await fetchHistory(hass, "sensor.t", new Date(0), new Date(1)),
    ).toEqual([]);
  });

  it("rejects when the websocket call rejects (an error is not empty)", async () => {
    const callWS = vi.fn().mockRejectedValue(new Error("boom"));
    const hass = { states: {}, callWS } as unknown as Hass;
    await expect(
      fetchHistory(hass, "sensor.t", new Date(0), new Date(1)),
    ).rejects.toThrow("boom");
  });

  it.each(NUMERIC_CASES)(
    "reads the history row $input as $expected",
    async ({ input, expected }) => {
      const callWS = vi.fn().mockResolvedValue({
        "sensor.t": [{ s: input, lu: 1000 }],
      });
      const hass = { states: {}, callWS } as unknown as Hass;
      const out = await fetchHistory(
        hass,
        "sensor.t",
        new Date(0),
        new Date(5_000_000),
      );
      expect(out.map((x) => x.temp)).toEqual(
        expected === undefined ? [] : [expected],
      );
    },
  );
});

describe("fetchLastSession", () => {
  const start = new Date(1_000_000);
  const end = new Date(10_000_000);

  it("returns null without callWS", async () => {
    const hass = { states: {} } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toBeNull();
  });

  it("returns the on and off times of the last session (ms)", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "switch.p": [
        { s: "off", lu: 1000 },
        { s: "on", lu: 2000 }, // session start
        { s: "off", lu: 4000 }, // shutoff
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toEqual({
      onTime: 2_000_000,
      offTime: 4_000_000,
    });
  });

  it("returns the most recent completed session when there are several", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "switch.p": [
        { s: "on", lu: 1500 },
        { s: "off", lu: 2000 },
        { s: "on", lu: 5000 }, // last session start
        { s: "off", lu: 6000 }, // last shutoff
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toEqual({
      onTime: 5_000_000,
      offTime: 6_000_000,
    });
  });

  it("returns null when the switch was never on in the window", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "switch.p": [{ s: "off", lu: 2000 }],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toBeNull();
  });

  it("returns null when the switch is still on at the end", async () => {
    const callWS = vi.fn().mockResolvedValue({
      "switch.p": [
        { s: "off", lu: 1500 },
        { s: "on", lu: 3000 },
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toBeNull();
  });

  it("returns null when the switch is on again at the end (still running)", async () => {
    // [on, off, on] — an earlier off then on again means it's running, not in a
    // completed cooldown, so there's no completed session to anchor.
    const callWS = vi.fn().mockResolvedValue({
      "switch.p": [
        { s: "on", lu: 1500 },
        { s: "off", lu: 2000 },
        { s: "on", lu: 5000 },
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toBeNull();
  });

  it("treats a start-state 'on' row as the session start", async () => {
    // include_start_time_state can inject the value active at start (here "on")
    // stamped at the window start; a following "off" completes the session.
    const callWS = vi.fn().mockResolvedValue({
      "switch.p": [
        { s: "on", lu: 1000 }, // start-state: already on at window start
        { s: "off", lu: 3000 }, // shutoff
      ],
    });
    const hass = { states: {}, callWS } as unknown as Hass;
    expect(await fetchLastSession(hass, "switch.p", start, end)).toEqual({
      onTime: 1_000_000,
      offTime: 3_000_000,
    });
  });

  it("rejects on a websocket failure so the caller can retry", async () => {
    const callWS = vi.fn().mockRejectedValue(new Error("boom"));
    const hass = { states: {}, callWS } as unknown as Hass;
    await expect(
      fetchLastSession(hass, "switch.p", start, end),
    ).rejects.toThrow("boom");
  });
});
