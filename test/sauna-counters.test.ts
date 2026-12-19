import { describe, it, expect } from "vitest";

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
  readonly minVisit = 10;

  /** Move the clock, finishing the gap timer when it falls due. */
  advance(to: number): void {
    this.now = to;
    if (this.gapDue !== undefined && this.now >= this.gapDue) this.settle();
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

  private reconcile(): void {
    if (this.running === "on") {
      if (!this.open) {
        this.open = true;
        this.started = this.now;
      }
      this.gapDue = undefined;
    } else if (this.open) {
      this.gapDue = this.now + this.gap * 60_000;
    }
  }

  private settle(): void {
    this.gapDue = undefined;
    if (!this.open) return;
    const minutes = Math.round(
      ((this.lastOn ?? 0) - (this.started ?? 0)) / 60_000,
    );
    if (minutes >= this.minVisit) {
      this.visits += 1;
      this.minutes += minutes;
    }
    this.open = false;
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
