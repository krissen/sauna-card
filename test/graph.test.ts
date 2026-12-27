import { describe, it, expect } from "vitest";
import {
  graphPhase,
  cooldownAnchorOnStop,
  isCooldownExpired,
  mergeHistory,
  lastOnClusterStart,
  COOLDOWN_MAX_MS,
  type CooldownAnchor,
  type TempSample,
} from "../src/graph-phase";

describe("graphPhase", () => {
  it("is heatup while heating below target", () => {
    expect(graphPhase("heating", 60, 90, undefined)).toBe("heatup");
  });

  it("is null once heating has reached (or passed) target", () => {
    expect(graphPhase("heating", 90, 90, undefined)).toBeNull();
    expect(graphPhase("heating", 92, 90, undefined)).toBeNull();
  });

  it("is null when off with no cooldown anchor", () => {
    expect(graphPhase("off", 40, 90, undefined)).toBeNull();
  });

  it("is cooldown when off with an anchor open and still above baseline", () => {
    const anchor: CooldownAnchor = { startedAt: 0, baselineTemp: 25 };
    expect(graphPhase("off", 70, undefined, anchor)).toBe("cooldown");
  });

  it("hides cooldown once the sauna is powered back on", () => {
    // A lingering anchor must not show a cooldown during an active session —
    // heating/ready/idle are powered states, not cooling.
    const anchor: CooldownAnchor = { startedAt: 0, baselineTemp: 25 };
    expect(graphPhase("idle", 70, 90, anchor)).toBeNull();
    expect(graphPhase("ready", 92, 90, anchor)).toBeNull();
    expect(graphPhase("heating", 92, 90, anchor)).toBeNull();
  });

  it("is null once cooled back to baseline (anchor still set)", () => {
    const anchor: CooldownAnchor = { startedAt: 0, baselineTemp: 25 };
    expect(graphPhase("off", 25, undefined, anchor)).toBeNull();
    expect(graphPhase("off", 24, undefined, anchor)).toBeNull();
  });

  it("keeps cooldown open through a brief unavailability (unknown temp)", () => {
    const anchor: CooldownAnchor = { startedAt: 0, baselineTemp: 25 };
    expect(graphPhase("off", undefined, undefined, anchor)).toBe("cooldown");
  });

  it("prefers heatup over a lingering cooldown anchor", () => {
    const anchor: CooldownAnchor = { startedAt: 0, baselineTemp: 25 };
    expect(graphPhase("heating", 60, 90, anchor)).toBe("heatup");
  });
});

describe("cooldownAnchorOnStop", () => {
  const NOW = 5_000_000;
  const DEFAULT = 25;

  it("opens on a powered → off transition, baseline = session-start temp", () => {
    const a = cooldownAnchorOnStop(
      "heating",
      "off",
      22,
      undefined,
      DEFAULT,
      NOW,
    );
    expect(a).toEqual({ startedAt: NOW, baselineTemp: 22 });
  });

  it("opens from ready and idle too (a hold or relay-off cycle counts as running)", () => {
    expect(
      cooldownAnchorOnStop("ready", "off", 22, undefined, DEFAULT, NOW),
    ).not.toBeNull();
    expect(
      cooldownAnchorOnStop("idle", "off", 22, undefined, DEFAULT, NOW),
    ).not.toBeNull();
  });

  it("prefers a configured cooldown target over the captured session-start temp", () => {
    const a = cooldownAnchorOnStop("heating", "off", 22, 30, DEFAULT, NOW);
    expect(a?.baselineTemp).toBe(30);
  });

  it("opens even when stopped below target — the live path does not gate on temp", () => {
    // The 2026-06-21 session stopped at 72 °C with target 75. As long as a
    // session-start temp was captured, the live path still opens a cooldown;
    // it is only the recorder-reconstruction fallback that requires temp > target.
    const a = cooldownAnchorOnStop(
      "heating",
      "off",
      19,
      undefined,
      DEFAULT,
      NOW,
    );
    expect(a).toEqual({ startedAt: NOW, baselineTemp: 19 });
  });

  it("opens nothing without a session-start temp (mid-session mount / reload)", () => {
    // The reload reproduction: _sessionStartTemp is in-memory and lost on a
    // mid-session reload, so the live path can't open an anchor — the recorder
    // reconstruction must rebuild the window instead.
    expect(
      cooldownAnchorOnStop(
        "heating",
        "off",
        undefined,
        undefined,
        DEFAULT,
        NOW,
      ),
    ).toBeNull();
  });

  it("opens nothing when the previous state was not powered", () => {
    expect(
      cooldownAnchorOnStop("off", "off", 22, undefined, DEFAULT, NOW),
    ).toBeNull();
    expect(
      cooldownAnchorOnStop("unknown", "off", 22, undefined, DEFAULT, NOW),
    ).toBeNull();
    expect(
      cooldownAnchorOnStop(undefined, "off", 22, undefined, DEFAULT, NOW),
    ).toBeNull();
  });

  it("opens nothing when the new state is not off", () => {
    expect(
      cooldownAnchorOnStop("heating", "ready", 22, undefined, DEFAULT, NOW),
    ).toBeNull();
    expect(
      cooldownAnchorOnStop("heating", "idle", 22, undefined, DEFAULT, NOW),
    ).toBeNull();
  });
});

describe("isCooldownExpired", () => {
  const anchor: CooldownAnchor = { startedAt: 1_000_000, baselineTemp: 25 };

  it("expires once back at or below baseline", () => {
    expect(isCooldownExpired(anchor, 25, anchor.startedAt + 60_000)).toBe(true);
    expect(isCooldownExpired(anchor, 24, anchor.startedAt + 60_000)).toBe(true);
  });

  it("stays open while still warm", () => {
    expect(isCooldownExpired(anchor, 40, anchor.startedAt + 60_000)).toBe(
      false,
    );
  });

  it("expires after the 24h cap regardless of temperature", () => {
    const t = anchor.startedAt + COOLDOWN_MAX_MS + 1;
    expect(isCooldownExpired(anchor, 80, t)).toBe(true);
  });

  it("stays open on unknown temp before the cap", () => {
    expect(
      isCooldownExpired(anchor, undefined, anchor.startedAt + 60_000),
    ).toBe(false);
  });
});

describe("mergeHistory", () => {
  it("merges and sorts ascending by time", () => {
    const live: TempSample[] = [
      { t: 30, temp: 70 },
      { t: 10, temp: 50 },
    ];
    const remote: TempSample[] = [{ t: 20, temp: 60 }];
    expect(mergeHistory(live, remote)).toEqual([
      { t: 10, temp: 50 },
      { t: 20, temp: 60 },
      { t: 30, temp: 70 },
    ]);
  });

  it("lets the remote value win a timestamp tie", () => {
    const live: TempSample[] = [{ t: 10, temp: 50 }];
    const remote: TempSample[] = [{ t: 10, temp: 55 }];
    expect(mergeHistory(live, remote)).toEqual([{ t: 10, temp: 55 }]);
  });

  it("returns the live samples unchanged when remote is empty", () => {
    const live: TempSample[] = [
      { t: 10, temp: 50 },
      { t: 20, temp: 60 },
    ];
    expect(mergeHistory(live, [])).toEqual(live);
  });
});

describe("lastOnClusterStart", () => {
  const MIN = 60000;
  const rows = (states: Array<[number, string]>) =>
    states.map(([min, state]) => ({ t: min * MIN, state }));

  it("keeps one cluster across a short off period after a long on period", () => {
    // on 0, off 45, on 47: only two minutes off.
    expect(
      lastOnClusterStart(
        rows([
          [0, "on"],
          [45, "off"],
          [47, "on"],
        ]),
        30 * MIN,
      ),
    ).toBe(0);
  });

  it("starts a new cluster after a long off period", () => {
    expect(
      lastOnClusterStart(
        rows([
          [0, "on"],
          [45, "off"],
          [80, "on"],
        ]),
        30 * MIN,
      ),
    ).toBe(80 * MIN);
  });

  it("keeps one cluster across several short off periods", () => {
    expect(
      lastOnClusterStart(
        rows([
          [0, "on"],
          [20, "off"],
          [22, "on"],
          [40, "off"],
          [42, "on"],
        ]),
        30 * MIN,
      ),
    ).toBe(0);
  });

  it("uses the first on flank when there is no off flank", () => {
    expect(
      lastOnClusterStart(
        rows([
          [0, "on"],
          [10, "on"],
          [20, "on"],
        ]),
        30 * MIN,
      ),
    ).toBe(0);
  });

  it("ignores unavailable rows instead of treating them as off", () => {
    expect(
      lastOnClusterStart(
        rows([
          [0, "on"],
          [10, "unavailable"],
          [20, "on"],
        ]),
        30 * MIN,
      ),
    ).toBe(0);
  });
});

describe("lastOnClusterStart against a reference", () => {
  const MIN = 60000;
  const GAP = 30 * MIN;
  // Each symbol is a row at the current time, then time advances by `after`.
  // Climate modes (heat, auto) count as running like a binary sensor's on.
  const SYMBOLS = [
    { state: "on", after: 5 * MIN },
    { state: "heat", after: 5 * MIN },
    { state: "auto", after: 5 * MIN },
    { state: "off", after: 10 * MIN }, // short off
    { state: "off", after: 40 * MIN }, // long off
    { state: "unavailable", after: 10 * MIN },
  ] as const;
  const isOn = (state: string): boolean =>
    !["off", "none", "unavailable", "unknown", ""].includes(state);

  /** Every sequence of the symbols up to `maxLen` long. */
  function sequences(maxLen: number): Array<Array<(typeof SYMBOLS)[number]>> {
    const out: Array<Array<(typeof SYMBOLS)[number]>> = [[]];
    for (let len = 1; len <= maxLen; len++) {
      for (const prev of sequences(len - 1)) {
        for (const sym of SYMBOLS) out.push([...prev, sym]);
      }
    }
    return out;
  }

  /**
   * Obvious reference: take the last on row, then walk back over the earlier on
   * rows while the off period between them is at most the gap.
   */
  function reference(
    rows: ReadonlyArray<{ t: number; state: string }>,
    gapMs: number,
  ): number | undefined {
    const onIdx = rows
      .map((r, i) => (isOn(r.state) ? i : -1))
      .filter((i) => i >= 0);
    if (!onIdx.length) return undefined;
    let start = rows[onIdx[onIdx.length - 1]].t;
    for (let k = onIdx.length - 2; k >= 0; k--) {
      const a = rows[onIdx[k]];
      const b = rows[onIdx[k + 1]];
      const off = rows.find(
        (r) => r.t >= a.t && r.t < b.t && r.state === "off",
      );
      // Only a long off separates the two on rows into different sessions;
      // no off at all (or an unavailable blip) is the same session.
      if (off && b.t - off.t > gapMs) break;
      start = a.t;
    }
    return start;
  }

  it("matches the reference for every sequence up to length 5", () => {
    for (const seq of sequences(5)) {
      let t = 0;
      const rows = seq.map((sym) => {
        const row = { t, state: sym.state };
        t += sym.after;
        return row;
      });
      const name = seq
        .map((sym) => `${sym.state}/${sym.after / MIN}`)
        .join(",");
      expect(lastOnClusterStart(rows, GAP), name).toBe(reference(rows, GAP));
    }
  });
});
