import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// A model of the automations in docs/examples/sauna_counters.yaml, so their
// event sequences can be played without Home Assistant. It follows the YAML's
// rules:
// - whenever the running copy BECOMES on or off, from anywhere, the state is
//   reconciled, and doing it twice is harmless;
// - whenever it LEAVES on, and at shutdown, the moment is saved as "last seen
//   on", and that is always the end time of a visit;
// - unavailable alone starts or ends nothing;
// - at startup the state is reconciled only if the copy is on or off.
type Running = "on" | "off" | "unknown" | "unavailable";

class CounterModel {
  now = 0;
  running: Running = "off";
  open = false;
  started?: number;
  lastOn?: number;
  gapDue?: number;
  visits = 0;
  minutes = 0;
  readonly gap = 5;
  readonly outage = 60;
  minVisit = 10;

  /** Move the clock, finishing the gap timer when it falls due. */
  advance(to: number): void {
    this.now = to;
    if (this.gapDue !== undefined && this.now >= this.gapDue) {
      this.gapDue = undefined;
      this.timerFires();
    }
  }

  /** The running copy's state change (the YAML's state trigger). */
  setRunning(next: Running): void {
    const prev = this.running;
    if (prev === next) return;
    this.running = next;
    if (prev === "on" && next !== "on") this.lastOn = this.now;
    if (next === "on" || next === "off") this.reconcile();
  }

  /** Home Assistant starts: reconcile only when the copy is on or off. */
  restart(): void {
    if (this.running === "on" || this.running === "off") this.reconcile();
  }

  /** Home Assistant stops. */
  shutdown(): void {
    if (this.running === "on") this.lastOn = this.now;
  }

  /** A timer.finished event, even one queued before the timer was cancelled. */
  timerFires(): void {
    // The automation: it may only count while the copy is not on.
    if (this.running === "on") return;
    this.settle();
  }

  /** script.sauna_settle_visit: count and close the open visit. */
  settle(): void {
    if (!this.open) return;
    const minutes = Math.round(
      ((this.lastOn ?? 0) - (this.started ?? 0)) / 60_000,
    );
    if (minutes >= 0 && minutes >= this.minVisit) {
      this.visits += 1;
      this.minutes += minutes;
    }
    this.open = false;
  }

  private reconcile(): void {
    if (this.running === "on") {
      if (this.open) {
        const last = this.lastOn ?? 0;
        const started = this.started ?? 0;
        // A restored visit that is older than the outage limit, or began
        // after the last sighting (a crash), is not this one.
        if (last < started || last < this.now - this.outage * 60_000) {
          this.settle();
        }
      }
      if (!this.open) {
        this.open = true;
        this.started = this.now;
      }
      this.gapDue = undefined;
    } else if (this.open) {
      this.gapDue = this.now + this.gap * 60_000;
    }
  }
}

const m = (): CounterModel => new CounterModel();

/** A restart of Home Assistant at `at`, with the source really `realState`.
 * The cloud integration is often not available yet when Home Assistant
 * starts, so the copy is unavailable unless the mode says otherwise. */
type RestartMode = "before" | "at" | "after3";
const MODES: RestartMode[] = ["before", "at", "after3"];

function restart(
  c: CounterModel,
  at: number,
  realState: "on" | "off",
  mode: RestartMode,
): void {
  c.advance(at);
  c.shutdown();
  if (mode === "before") {
    c.running = realState;
    c.restart();
    return;
  }
  c.running = "unavailable";
  c.restart();
  if (mode === "at") {
    c.setRunning(realState);
  } else {
    c.advance(at + 3 * 60_000);
    c.setRunning(realState);
  }
}

const min = (n: number): number => n * 60_000;

describe("the counter example's rules", () => {
  it("counts an ordinary visit with its running time", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(70));
    c.setRunning("off");
    c.advance(min(76));
    expect(c.visits).toBe(1);
    expect(c.minutes).toBe(70);
  });

  it("keeps one visit through a short gap", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(20));
    c.setRunning("off");
    c.advance(min(22));
    c.setRunning("on"); // within the gap
    c.advance(min(50));
    c.setRunning("off");
    c.advance(min(56));
    expect(c.visits).toBe(1);
    expect(c.minutes).toBe(50);
  });

  it("drops a visit shorter than the limit", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(3));
    c.setRunning("off");
    c.advance(min(10));
    expect(c.visits).toBe(0);
    expect(c.minutes).toBe(0);
  });

  it("keeps a visit open across a restart in the middle of it", () => {
    for (const mode of MODES) {
      const c = m();
      c.setRunning("on");
      restart(c, min(10), "on", mode);
      expect(c.open, mode).toBe(true);
      expect(c.started, mode).toBe(0);
      c.advance(min(60));
      c.setRunning("off");
      c.advance(min(66));
      expect(c.visits, mode).toBe(1);
      expect(c.minutes, mode).toBe(60);
    }
  });

  it("settles a visit that ended just before a restart", () => {
    for (const mode of MODES) {
      const c = m();
      c.setRunning("on");
      c.advance(min(20));
      c.setRunning("off"); // gap due at 25
      restart(c, min(22), "off", mode);
      c.advance(min(28));
      expect(c.visits, mode).toBe(1);
      expect(c.minutes, mode).toBe(20);
    }
  });

  it("counts a visit that stopped during downtime up to the last sighting", () => {
    for (const mode of MODES) {
      const c = m();
      c.setRunning("on");
      restart(c, min(10), "off", mode); // it really stopped during the downtime
      c.advance(min(24));
      // Counted up to the shutdown, not guessed past it and not dropped.
      expect(c.visits, mode).toBe(1);
      expect(c.minutes, mode).toBe(10);
    }
  });

  it("ends a visit when the source goes unavailable and then off", () => {
    for (const mode of MODES) {
      const c = m();
      c.setRunning("on");
      c.advance(min(20));
      c.setRunning("unavailable");
      c.advance(min(30));
      c.setRunning("off");
      c.advance(min(36));
      expect(c.open, mode).toBe(false);
      expect(c.visits, mode).toBe(1);
      expect(c.minutes, mode).toBe(20);
    }
  });

  it("opens a visit when the source goes unavailable and then on", () => {
    for (const mode of MODES) {
      const c = m();
      c.setRunning("off");
      c.advance(min(5));
      c.setRunning("unavailable");
      c.advance(min(10));
      c.setRunning("on");
      c.advance(min(40));
      c.setRunning("off");
      c.advance(min(46));
      expect(c.visits, mode).toBe(1);
      expect(c.minutes, mode).toBe(30);
    }
  });

  it("does not restart a visit when the source is unavailable mid-visit", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(10));
    c.setRunning("unavailable");
    c.advance(min(20));
    c.setRunning("on");
    expect(c.started).toBe(0);
    c.advance(min(60));
    c.setRunning("off");
    c.advance(min(66));
    expect(c.visits).toBe(1);
    expect(c.minutes).toBe(60);
  });

  it("counts two visits on the same day", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(30));
    c.setRunning("off");
    c.advance(min(36));
    c.setRunning("on");
    c.advance(min(76));
    c.setRunning("off");
    c.advance(min(82));
    expect(c.visits).toBe(2);
    expect(c.minutes).toBe(70);
  });

  it("ignores duplicate events", () => {
    const c = m();
    c.setRunning("on");
    c.setRunning("on");
    c.advance(min(30));
    c.setRunning("off");
    c.setRunning("off");
    c.advance(min(36));
    c.advance(min(40));
    expect(c.visits).toBe(1);
    expect(c.minutes).toBe(30);
  });

  it("drops a visit after a crash, when the last sighting was not saved", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(10));
    // A crash: no shutdown event, so lastOn is not written.
    c.running = "off"; // the integration reports off after the restart
    c.advance(min(20));
    c.restart();
    c.advance(min(26));
    expect(c.visits).toBe(0);
    expect(c.minutes).toBe(0);
  });
});

describe("a restored visit after an interruption", () => {
  // Hand-written outcomes: [visits, minutes] after the world settles. The
  // visit opens at 0 and the sauna runs to 30; the interruption comes then,
  // and after it the copy is on (the sauna runs 30 more minutes) or off.
  const expected: Record<string, [number, number]> = {
    // At shutdown (and at unavailability) last_on is saved as 30.
    "shutdown short on": [1, 62],
    "shutdown middle on": [1, 90],
    "shutdown long on": [2, 60],
    "shutdown short off": [1, 30],
    "shutdown middle off": [1, 30],
    "shutdown long off": [1, 30],
    // A crash saves nothing: last_on is behind the start, so that time is
    // unknown and never counted, and the visit starts over.
    "crash short on": [1, 30],
    "crash middle on": [1, 30],
    "crash long on": [1, 30],
    "crash short off": [0, 0],
    "crash middle off": [0, 0],
    "crash long off": [0, 0],
    "unavailable short on": [1, 62],
    "unavailable middle on": [1, 90],
    "unavailable long on": [2, 60],
    "unavailable short off": [1, 30],
    "unavailable middle off": [1, 30],
    "unavailable long off": [1, 30],
  };
  const lengths = {
    short: 2, // shorter than the gap
    middle: 30, // between the gap and the outage limit
    long: 120, // longer than the outage limit
  } as const;

  for (const kind of ["shutdown", "crash", "unavailable"] as const)
    for (const length of ["short", "middle", "long"] as const)
      for (const after of ["on", "off"] as const)
        it(`${kind}, ${length} interruption, sauna ${after} afterwards`, () => {
          const c = m();
          c.lastOn = min(-20); // the last sighting of the previous round
          c.setRunning("on"); // the visit opens at 0
          c.advance(min(30));
          if (kind === "shutdown") c.shutdown();
          else if (kind === "unavailable") c.setRunning("unavailable");
          // A crash writes nothing.
          const back = min(30 + lengths[length]);
          c.advance(back);
          c.running = after;
          c.restart();
          if (after === "on") {
            c.advance(back + min(30));
            c.setRunning("off");
          }
          c.advance(back + min(35));
          expect([c.visits, c.minutes]).toEqual(
            expected[`${kind} ${length} ${after}`],
          );
        });

  it("a queued timer event does not close the visit that runs again", () => {
    const c = m();
    c.setRunning("on");
    c.advance(min(60));
    c.setRunning("off"); // the gap timer starts
    c.advance(min(63));
    c.setRunning("on"); // within the gap: the same visit continues
    c.timerFires(); // but the event was already queued
    expect(c.open).toBe(true);
    c.advance(min(70));
    c.setRunning("off");
    c.advance(min(75));
    expect(c.visits).toBe(1);
    expect(c.minutes).toBe(70);
  });

  it("a queued timer event does not close a reopened visit", () => {
    const c = m();
    c.lastOn = min(-20);
    c.setRunning("on");
    c.advance(min(30));
    c.shutdown(); // last_on = 30
    c.advance(min(120)); // beyond the outage limit
    c.running = "on";
    c.restart(); // stale: the old 30 minutes are counted, a new visit opens
    c.timerFires(); // the old event arrives late
    expect(c.open).toBe(true);
    c.advance(min(150));
    c.setRunning("off");
    c.advance(min(155));
    expect(c.visits).toBe(2);
    expect(c.minutes).toBe(60);
  });

  it("never counts a negative length, even with the shortest visit at 0", () => {
    const c = m();
    c.minVisit = 0;
    c.setRunning("on"); // starts and ends at 0
    c.setRunning("off");
    c.advance(min(5));
    // Zero is not negative: it is counted.
    expect(c.visits).toBe(1);
    expect(c.minutes).toBe(0);

    const d = m();
    d.minVisit = 0;
    d.lastOn = min(-20);
    d.setRunning("on");
    d.advance(min(10));
    d.running = "off"; // a crash: no shutdown event
    d.restart();
    d.advance(min(20));
    // last_on is behind the start: unknown, so not even zero is counted.
    expect(d.visits).toBe(0);
    expect(d.minutes).toBe(0);
  });
});

describe("the counter example's file", () => {
  // Vitest runs from the project root.
  const yaml = readFileSync("docs/examples/sauna_counters.yaml", "utf8");

  it("keeps the counting rule in the script both automations call", () => {
    expect(yaml).toContain("sauna_settle_visit:");
    expect(yaml.match(/action: script\.sauna_settle_visit/g)).toHaveLength(2);
  });

  it("keeps the guards the model follows", () => {
    // A queued timer event may not count while the sauna is on again.
    expect(yaml).toContain("not is_state('binary_sensor.sauna_running', 'on')");
    // A crash never counts a negative length.
    expect(yaml).toContain("minutes >= 0");
    // A restored visit is settled before a new one opens.
    expect(yaml).toContain(
      "< state_attr('input_datetime.sauna_visit_started', 'timestamp') | float(0)",
    );
    // as_timestamp reads a helper's naive string in the server's own time
    // zone, which may not be Home Assistant's: wrong by hours against now().
    expect(yaml).not.toContain("as_timestamp(");
  });
});
