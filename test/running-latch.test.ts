import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { SaunaState } from "../src/types";
import { RunningLatch, sessionKey } from "../src/running-latch";

const T0 = 1_700_000_000_000;

// Minimal SaunaState — only the fields the latch reads (deviceId, targetTemp,
// currentTemp, powerOn, switchPower, status). switchPower defaults to false (the
// app-started case these tests model: switch known-off); switch-controlled cases
// override it to true. The rest is filler to satisfy the type.
function makeState(p: Partial<SaunaState>): SaunaState {
  return {
    integration: "harvia",
    deviceId: "dev1",
    serviceDeviceId: "dev1",
    available: true,
    status: "off",
    switchPower: false,
    entities: {},
    switches: {},
    ...p,
  } as SaunaState;
}

describe("RunningLatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds 'on' through a brief quiet gap once armed near target", () => {
    const latch = new RunningLatch();
    // Hold phase: running and at target.
    const running = makeState({
      powerOn: true,
      status: "ready",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(running);

    // A PID gap a minute later: every raw signal quiet → powerOn false.
    vi.advanceTimersByTime(60_000);
    const gap = makeState({
      powerOn: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(gap);
    const out = latch.apply(gap);
    expect(out!.powerOn).toBe(true);
    expect(out!.status).toBe("ready");
  });

  it("releases after the grace window elapses (sustained off)", () => {
    const latch = new RunningLatch();
    latch.advance(
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // Quiet, still warm, but well past the 10-min grace.
    vi.advanceTimersByTime(11 * 60_000);
    const late = makeState({
      powerOn: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(late);
    const out = latch.apply(late);
    expect(out!.powerOn).toBe(false);
    expect(out!.status).toBe("off");
  });

  it("releases immediately on a real cool-down even within grace", () => {
    const latch = new RunningLatch();
    latch.advance(
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // A minute later (within grace) but temp has dropped > 5 °C below target.
    vi.advanceTimersByTime(60_000);
    const cooling = makeState({
      powerOn: false,
      status: "off",
      currentTemp: 84,
      targetTemp: 90,
    });
    latch.advance(cooling);
    const out = latch.apply(cooling);
    expect(out!.powerOn).toBe(false);
  });

  it("never arms during heat-up (running but below the near-target band)", () => {
    const latch = new RunningLatch();
    // Running, but still climbing — 10 °C below target.
    latch.advance(
      makeState({
        powerOn: true,
        status: "heating",
        currentTemp: 80,
        targetTemp: 90,
      }),
    );

    vi.advanceTimersByTime(60_000);
    const gap = makeState({
      powerOn: false,
      status: "off",
      currentTemp: 80,
      targetTemp: 90,
    });
    latch.advance(gap);
    expect(latch.apply(gap)!.powerOn).toBe(false);
  });

  it("does not arm a switch-controlled session (explicit off stays immediate)", () => {
    const latch = new RunningLatch();
    // Card/switch-started: the switch holds it on, so switchPower is true at
    // target. No PID gap to bridge — the latch must not arm.
    latch.advance(
      makeState({
        powerOn: true,
        switchPower: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // User turns it off while still warm: switch off, powerOn false, temp near
    // target. Without the gate this would be masked for 10 min; it must read off.
    vi.advanceTimersByTime(60_000);
    const off = makeState({
      powerOn: false,
      switchPower: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(off);
    expect(latch.apply(off)!.powerOn).toBe(false);
  });

  it("releases on an explicit stop and suppresses a stale re-arming pulse", () => {
    const latch = new RunningLatch();
    const armed = () =>
      makeState({
        powerOn: true,
        switchPower: false,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      });
    latch.advance(armed()); // app-started hold, latched

    // User stops. The post-stop gap (still warm, every signal quiet) must read
    // off, not be bridged.
    latch.notifyStopped();
    const gap = makeState({
      powerOn: false,
      switchPower: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(gap);
    expect(latch.apply(gap)!.powerOn).toBe(false);

    // A stale pulse a few seconds later must NOT re-latch the ended session.
    vi.advanceTimersByTime(10_000);
    latch.advance(armed());
    const gap2 = makeState({
      powerOn: false,
      switchPower: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(gap2);
    expect(latch.apply(gap2)!.powerOn).toBe(false);

    // Once the suppression window passes, a genuine new hold can arm again.
    vi.advanceTimersByTime(6 * 60_000);
    latch.advance(armed());
    vi.advanceTimersByTime(60_000);
    const gap3 = makeState({
      powerOn: false,
      switchPower: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(gap3);
    expect(latch.apply(gap3)!.powerOn).toBe(true);
  });

  it("does not arm when the control state is unavailable (switchPower undefined)", () => {
    const latch = new RunningLatch();
    // Control entity unknown: a running pulse near target, but switchPower is
    // undefined (not a known-off app-started session).
    latch.advance(
      makeState({
        powerOn: true,
        switchPower: undefined,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // A following quiet/unknown sample must not be masked as on/ready — that
    // would hide an outage or a real switch-controlled off.
    vi.advanceTimersByTime(60_000);
    const quiet = makeState({
      powerOn: undefined,
      switchPower: undefined,
      status: "unknown",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(quiet);
    expect(latch.apply(quiet)!.powerOn).not.toBe(true);
  });

  it("drops an app-started latch once an explicit switch takes over", () => {
    const latch = new RunningLatch();
    // App-started hold arms the latch (switch off, running near target).
    latch.advance(
      makeState({
        powerOn: true,
        switchPower: false,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // The explicit switch is turned on mid-session: it now controls the session.
    vi.advanceTimersByTime(60_000);
    latch.advance(
      makeState({
        powerOn: true,
        switchPower: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // Turning that switch off while still warm must read off at once — the stale
    // app-started latch must not bridge a switch-controlled off.
    vi.advanceTimersByTime(60_000);
    const off = makeState({
      powerOn: false,
      switchPower: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(off);
    expect(latch.apply(off)!.powerOn).toBe(false);
  });

  it("resets when the target changes", () => {
    const latch = new RunningLatch();
    latch.advance(
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    // New target → fresh context; the prior arm must not carry over.
    vi.advanceTimersByTime(60_000);
    const newTarget = makeState({
      powerOn: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 100,
    });
    latch.advance(newTarget);
    expect(latch.apply(newTarget)!.powerOn).toBe(false);
  });

  it("resets when the controlled entity changes (manual entity_map swap)", () => {
    const latch = new RunningLatch();
    // Manual sauna A: shared "manual" device id, armed at target.
    latch.advance(
      makeState({
        serviceDeviceId: "manual",
        deviceId: "manual",
        entities: { power: "switch.sauna_a" },
        powerOn: true,
        switchPower: false,
        currentTemp: 90,
        targetTemp: 90,
        status: "ready",
      }),
    );

    // The card is re-pointed to sauna B (same "manual" id, same target, off).
    vi.advanceTimersByTime(60_000);
    const b = makeState({
      serviceDeviceId: "manual",
      deviceId: "manual",
      entities: { power: "switch.sauna_b" },
      powerOn: false,
      switchPower: false,
      currentTemp: 90,
      targetTemp: 90,
      status: "off",
    });
    latch.advance(b);
    expect(latch.apply(b)!.powerOn).toBe(false);
  });

  it("does not latch a stale pulse right after an external switch-off", () => {
    const latch = new RunningLatch();
    // Switch-controlled and running at target.
    latch.advance(
      makeState({
        powerOn: true,
        switchPower: true,
        currentTemp: 90,
        targetTemp: 90,
        status: "ready",
      }),
    );

    // Switch turned off elsewhere; a stale heat pulse still reads running.
    vi.advanceTimersByTime(60_000);
    latch.advance(
      makeState({
        powerOn: true,
        switchPower: false,
        currentTemp: 90,
        targetTemp: 90,
        status: "ready",
      }),
    );

    // The next genuinely quiet sample must not be masked as on.
    vi.advanceTimersByTime(60_000);
    const off = makeState({
      powerOn: false,
      switchPower: false,
      currentTemp: 90,
      targetTemp: 90,
      status: "off",
    });
    latch.advance(off);
    expect(latch.apply(off)!.powerOn).toBe(false);
  });

  it("resets when the device changes", () => {
    const latch = new RunningLatch();
    latch.advance(
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );

    vi.advanceTimersByTime(60_000);
    const otherDevice = makeState({
      deviceId: "dev2",
      powerOn: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    latch.advance(otherDevice);
    expect(latch.apply(otherDevice)!.powerOn).toBe(false);
  });

  it("keeps refreshing across repeated hold pulses (long session)", () => {
    const latch = new RunningLatch();
    const target = 90;
    // Pulse, 3-min gap, pulse, 3-min gap... over 20 minutes. Each pulse refreshes
    // the grace, so a gap after the last pulse still reads on.
    for (let i = 0; i < 6; i++) {
      latch.advance(
        makeState({
          powerOn: true,
          status: "ready",
          currentTemp: target,
          targetTemp: target,
        }),
      );
      vi.advanceTimersByTime(3 * 60_000);
      const gap = makeState({
        powerOn: false,
        status: "off",
        currentTemp: target,
        targetTemp: target,
      });
      latch.advance(gap);
      expect(latch.apply(gap)!.powerOn).toBe(true);
    }
  });

  it("passes a genuinely running state through unchanged", () => {
    const latch = new RunningLatch();
    const running = makeState({
      powerOn: true,
      status: "heating",
      currentTemp: 70,
      targetTemp: 90,
    });
    latch.advance(running);
    expect(latch.apply(running)).toBe(running);
  });

  it("passes null through unchanged", () => {
    const latch = new RunningLatch();
    latch.advance(null);
    expect(latch.apply(null)).toBe(null);
  });

  it("sessionKey distinguishes manual saunas sharing serviceDeviceId", () => {
    // The manual adapter defaults every card's serviceDeviceId to "manual"; the
    // controlled entity must keep their stop keys distinct.
    const a = makeState({
      serviceDeviceId: "manual",
      entities: { power: "switch.sauna_a" },
    });
    const b = makeState({
      serviceDeviceId: "manual",
      entities: { power: "switch.sauna_b" },
    });
    expect(sessionKey(a)).not.toBe(sessionKey(b));
    // The same session keys equal itself.
    expect(sessionKey(a)).toBe(sessionKey(makeState({ ...a })));
  });

  it("fires onExpire at the grace window so a quiet hold still releases", () => {
    const onExpire = vi.fn();
    const latch = new RunningLatch(onExpire);
    latch.advance(
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );
    // No further advance() (no hass update); the timer must still fire at grace.
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10 * 60_000);
    expect(onExpire).toHaveBeenCalledTimes(1);

    // And by then apply() reports off, so the re-render the callback triggers
    // would show the released state.
    const quiet = makeState({
      powerOn: false,
      status: "off",
      currentTemp: 90,
      targetTemp: 90,
    });
    expect(latch.apply(quiet)!.powerOn).toBe(false);
  });

  it("reschedules a single wake across refreshes (no pile-up)", () => {
    const onExpire = vi.fn();
    const latch = new RunningLatch(onExpire);
    const pulse = () =>
      latch.advance(
        makeState({
          powerOn: true,
          status: "ready",
          currentTemp: 90,
          targetTemp: 90,
        }),
      );
    pulse();
    vi.advanceTimersByTime(5 * 60_000);
    pulse(); // refresh: old timer cleared, new one at now+grace
    vi.advanceTimersByTime(5 * 60_000); // 5 min after the refresh — not yet expired
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5 * 60_000); // now grace from the refresh has elapsed
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("dispose cancels a pending wake", () => {
    const onExpire = vi.fn();
    const latch = new RunningLatch(onExpire);
    latch.advance(
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 90,
        targetTemp: 90,
      }),
    );
    latch.dispose();
    vi.advanceTimersByTime(20 * 60_000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  describe("after a stop, while a signal still says running", () => {
    const at = (p: Partial<SaunaState>) =>
      makeState({
        powerOn: true,
        status: "ready",
        currentTemp: 71,
        targetTemp: 72,
        ...p,
      });
    const on = at({ switchPower: true });
    const lagging = at({ switchPower: false });
    const quiet = at({ switchPower: false, powerOn: false, status: "off" });

    it("reads stopping, still on and without a ready time, until all is quiet", () => {
      const latch = new RunningLatch();
      latch.advance(on);
      expect(latch.apply(on)).toBe(on);
      const heating = { ...lagging, status: "heating", readyEtaMinutes: 90 };
      latch.advance(heating as SaunaState);
      const out = latch.apply(heating as SaunaState)!;
      expect(out.stopping).toBe(true);
      expect(out.powerOn).toBe(true);
      expect(out.status).toBe("idle");
      expect(out.readyEtaMinutes).toBeUndefined();

      vi.advanceTimersByTime(44_000);
      latch.advance(quiet);
      expect(latch.apply(quiet)).toBe(quiet);
    });

    // Measured: off at 0 s, the target restored at 1 s, heat_on off at 212 s.
    it("does not hold on after a long lag with a target change", () => {
      const latch = new RunningLatch();
      latch.advance(on);
      latch.advance(lagging);
      for (let s = 1; s < 212; s += 30) {
        vi.setSystemTime(T0 + s * 1000);
        const cur = { ...lagging, targetTemp: 70 };
        latch.advance(cur);
        expect(latch.apply(cur)!.stopping, `${s} s`).toBe(true);
      }
      const off = { ...quiet, targetTemp: 70 };
      latch.advance(off);
      expect(latch.apply(off)!.powerOn).toBe(false);
    });

    it("believes a signal that lasts longer, without a hass update", () => {
      const onExpire = vi.fn();
      const latch = new RunningLatch(onExpire);
      latch.advance(on);
      latch.advance(lagging);
      vi.advanceTimersByTime(6 * 60_000 - 1);
      expect(latch.apply(lagging)!.stopping).toBe(true);
      expect(onExpire).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onExpire).toHaveBeenCalledTimes(1);
      expect(latch.apply(lagging)).toBe(lagging);
    });

    it("ends at once when the sauna is switched on again", () => {
      const latch = new RunningLatch();
      latch.advance(on);
      latch.advance(lagging);
      latch.advance(on);
      expect(latch.apply(on)).toBe(on);
    });

    it("leaves an app-started session alone until it is stopped", () => {
      const latch = new RunningLatch();
      latch.advance(lagging);
      expect(latch.apply(lagging)).toBe(lagging);
      latch.notifyStopped();
      expect(latch.apply(lagging)!.stopping).toBe(true);
    });

    it("does not carry over to another device", () => {
      const latch = new RunningLatch();
      latch.advance(on);
      latch.advance(lagging);
      const other = { ...lagging, deviceId: "dev2" };
      latch.advance(other);
      expect(latch.apply(other)).toBe(other);
    });
  });
});
